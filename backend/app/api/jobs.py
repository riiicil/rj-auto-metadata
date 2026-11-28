"""Job lifecycle, metadata item editing, stop/retry controls, and global assets endpoints."""

from __future__ import annotations

import json
from copy import deepcopy
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import ValidationError
from sqlmodel import Session, func, or_, select

from app.api.settings import load_merged_settings
from app.core.ai_client import is_allowed_local_llm_url
from app.core.errors import AiClientError
from app.core.logger import emit_job_event
from app.core.provider_presets import resolve_provider_base_url
from app.core.sanitizer import sanitize_description, sanitize_keywords, sanitize_title
from app.core.security import unmask_preserved_secrets, validate_ai_base_url
from app.db.database import get_session
from app.db.models import ItemStatus, Job, JobItem, JobStatus, compute_job_rollup, utc_now
from app.schemas.schemas import (
    AppSettingsSchema,
    AssetListResponse,
    CreateJobRequest,
    JobCountsOut,
    JobDetailResponse,
    JobItemOut,
    JobItemPatchRequest,
    JobListResponse,
    JobOut,
    RetryJobRequest,
    StopJobRequest,
    format_utc_iso,
)
from app.services.category_service import (
    normalize_adobe_stock_ai_category,
    normalize_shutterstock_ai_category,
)
from app.services.pipeline_service import build_pipeline_config
from app.services.queue_service import (
    JobConflictError,
    JobNotFoundError,
    JobValidationError,
    get_queue_service,
)

router = APIRouter(prefix="/api/jobs", tags=["jobs"])
assets_router = APIRouter(prefix="/api/assets", tags=["assets"])


def _decode_keywords(raw_json: str) -> list[str]:
    try:
        parsed = json.loads(raw_json or "[]")
        if isinstance(parsed, list):
            return [str(k) for k in parsed if str(k).strip()]
    except (ValueError, TypeError):
        pass
    return []


def _item_to_out(item: JobItem) -> JobItemOut:
    assert item.id is not None
    return JobItemOut(
        id=item.id,
        job_id=item.job_id,
        source_path=item.source_path,
        output_path=item.output_path,
        filename=item.filename,
        extension=item.extension,
        media_type=item.media_type,
        status=item.status.value if isinstance(item.status, ItemStatus) else str(item.status),
        title=item.title,
        description=item.description,
        keywords=_decode_keywords(item.keywords_json),
        adobe_category_id=item.adobe_category_id,
        shutterstock_category=item.shutterstock_category,
        exif_status=item.exif_status,
        retry_count=item.retry_count,
        error_code=item.error_code,
        error_message=item.error_message,
        started_at=item.started_at,
        finished_at=item.finished_at,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def _job_to_out(session: Session, job: Job) -> JobOut:
    assert job.id is not None
    statuses = list(
        session.exec(select(JobItem.status).where(JobItem.job_id == job.id)).all()
    )
    _, counts_dict = compute_job_rollup(statuses) if statuses else (
        job.status,
        {
            "total_items": job.total_items,
            "pending_items": max(
                0,
                job.total_items
                - job.completed_items
                - job.failed_items
                - job.skipped_items
                - job.cancelled_items,
            ),
            "running_items": 0,
            "completed_items": job.completed_items,
            "failed_items": job.failed_items,
            "skipped_items": job.skipped_items,
            "cancelled_items": job.cancelled_items,
        },
    )
    return JobOut(
        id=job.id,
        job_uid=job.job_uid,
        label=job.label,
        input_dir=job.input_dir,
        output_dir=job.output_dir,
        provider=job.provider,
        model=job.model,
        status=job.status.value if isinstance(job.status, JobStatus) else str(job.status),
        total_items=job.total_items,
        completed_items=job.completed_items,
        failed_items=job.failed_items,
        skipped_items=job.skipped_items,
        cancelled_items=job.cancelled_items,
        counts=JobCountsOut(**counts_dict),
        error_message=job.error_message,
        started_at=job.started_at,
        finished_at=job.finished_at,
        created_at=job.created_at,
        updated_at=job.updated_at,
    )


def _apply_item_patch(
    db: Session,
    item: JobItem,
    payload: JobItemPatchRequest,
) -> JobItem:
    parent_job = db.get(Job, item.job_id)
    if parent_job is not None and parent_job.status in (JobStatus.RUNNING, JobStatus.STOPPING):
        raise HTTPException(
            status_code=409,
            detail="Cannot edit asset metadata while its job is running or stopping.",
        )

    if payload.title is not None:
        item.title = sanitize_title(
            payload.title,
            max_chars=200,
            keep_colon=True,
            ensure_trailing_period=False,
        )
    if payload.description is not None:
        item.description = sanitize_description(
            payload.description,
            max_chars=250,
            ensure_trailing_period=False,
        )
    if payload.keywords is not None:
        cleaned_kws = sanitize_keywords(payload.keywords, target_count=50, platform="default")
        item.keywords_json = json.dumps(cleaned_kws)
    if payload.adobe_category_id is not None:
        raw_as = payload.adobe_category_id.strip()
        item.adobe_category_id = normalize_adobe_stock_ai_category(raw_as) or raw_as if raw_as else ""
    if payload.shutterstock_category is not None:
        raw_ss = payload.shutterstock_category.strip()
        is_video = item.media_type == "video"
        item.shutterstock_category = (
            (normalize_shutterstock_ai_category(raw_ss, is_video=is_video) or raw_ss)
            if raw_ss
            else ""
        )

    item.updated_at = utc_now()
    db.add(item)
    db.commit()
    db.refresh(item)

    if parent_job is not None:
        emit_job_event(
            "jobs",
            {
                "type": "item_update",
                "job_id": item.job_id,
                "job_uid": parent_job.job_uid,
                "item_id": item.id,
                "filename": item.filename,
                "output_path": item.output_path,
                "media_type": item.media_type,
                "status": item.status.value,
                "exif_status": item.exif_status,
                "retry_count": item.retry_count,
                "title": item.title,
                "adobe_category_id": item.adobe_category_id,
                "shutterstock_category": item.shutterstock_category,
                "timestamp": format_utc_iso(utc_now()),
            },
        )
    return item


def _merge_runtime_override(
    db: Session,
    overrides: dict[str, Any] | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    stored = load_merged_settings(db, decrypt=True)
    merged = deepcopy(stored)
    clean_override: dict[str, Any] = {}
    if overrides:
        for key, val in overrides.items():
            if val is None or key not in AppSettingsSchema.model_fields:
                continue
            if key == "api_keys_by_provider" and isinstance(val, dict):
                resolved_val = unmask_preserved_secrets(
                    val,
                    stored.get("api_keys_by_provider") or {},
                )
            else:
                resolved_val = val
            merged[key] = resolved_val
            clean_override[key] = resolved_val

    try:
        validated = AppSettingsSchema.model_validate(merged).model_dump()
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=json.loads(exc.json())) from exc
    return validated, clean_override


@router.post("", status_code=201, response_model=JobDetailResponse)
async def create_job_endpoint(
    payload: CreateJobRequest,
    db: Annotated[Session, Depends(get_session)],
) -> JobDetailResponse:
    """Validate folders/provider readiness, materialize Job + JobItems, and optionally start."""
    queue = get_queue_service()
    try:
        queue._assert_no_active_job()
    except JobConflictError as exc:
        raise HTTPException(
            status_code=409,
            detail=str(exc),
            headers={"X-Error-Code": exc.code},
        ) from exc

    validated_settings, clean_override = _merge_runtime_override(db, payload.settings_override)
    in_dir = (payload.input_dir or validated_settings.get("input_dir") or "").strip()
    out_dir = (payload.output_dir or validated_settings.get("output_dir") or "").strip()

    cfg = build_pipeline_config(validated_settings, input_dir=in_dir, output_dir=out_dir)

    if payload.auto_start:
        try:
            resolved_base = resolve_provider_base_url(cfg.provider, cfg.custom_base_url)
            validate_ai_base_url(resolved_base, resolve_dns=False)
        except AiClientError as exc:
            raise HTTPException(
                status_code=400,
                detail=str(exc),
                headers={"X-Error-Code": exc.code},
            ) from exc
        except ValueError as exc:
            raise HTTPException(
                status_code=400,
                detail=str(exc),
                headers={"X-Error-Code": "SSRF_BLOCKED"},
            ) from exc

        if not cfg.model:
            raise HTTPException(
                status_code=400,
                detail="Model selection is required. Fetch and select a model in Settings.",
                headers={"X-Error-Code": "MODEL_SELECTION_REQUIRED"},
            )

        if not cfg.api_keys and not is_allowed_local_llm_url(resolved_base):
            raise HTTPException(
                status_code=400,
                detail=f"API key is required for provider: {cfg.provider}",
                headers={"X-Error-Code": "API_KEY_MISSING"},
            )

    try:
        job = queue.create_job(
            in_dir,
            out_dir,
            settings_override=clean_override or None,
            label=payload.label,
            recursive=payload.recursive,
        )
    except JobValidationError as exc:
        raise HTTPException(
            status_code=400,
            detail=str(exc),
            headers={"X-Error-Code": exc.code},
        ) from exc

    assert job.id is not None
    if payload.auto_start:
        try:
            queue.start_job(job.id, settings_override=clean_override or None)
        except JobConflictError as exc:
            raise HTTPException(
                status_code=409,
                detail=str(exc),
                headers={"X-Error-Code": exc.code},
            ) from exc

    db.expire_all()
    fresh_job = db.get(Job, job.id) or job
    items = db.exec(
        select(JobItem).where(JobItem.job_id == job.id).order_by(JobItem.id)
    ).all()
    return JobDetailResponse(
        job=_job_to_out(db, fresh_job),
        items=[_item_to_out(it) for it in items],
        total_items=len(items),
    )


@router.get("", response_model=JobListResponse)
def list_jobs_endpoint(
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    status: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> JobListResponse:
    """List persisted jobs newest-first with ``X-Total-Count`` pagination header."""
    stmt = select(Job)
    count_stmt = select(func.count()).select_from(Job)
    if status:
        stmt = stmt.where(Job.status == status.strip().lower())
        count_stmt = count_stmt.where(Job.status == status.strip().lower())

    total = int(db.exec(count_stmt).one() or 0)
    rows = db.exec(stmt.order_by(Job.id.desc()).offset(offset).limit(limit)).all()
    response.headers["X-Total-Count"] = str(total)
    return JobListResponse(
        jobs=[_job_to_out(db, row) for row in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{job_id}", response_model=JobOut)
def get_job_endpoint(
    job_id: int,
    db: Annotated[Session, Depends(get_session)],
) -> JobOut:
    """Return status and rollup counts for a single job."""
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found.")
    return _job_to_out(db, job)


@router.get("/{job_id}/items", response_model=AssetListResponse)
def list_job_items_endpoint(
    job_id: int,
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    status: str | None = Query(default=None),
    media_type: str | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
) -> AssetListResponse:
    """Return paginated ``JobItem`` rows for ``job_id`` with optional filters."""
    if db.get(Job, job_id) is None:
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found.")

    stmt = select(JobItem).where(JobItem.job_id == job_id)
    count_stmt = select(func.count()).select_from(JobItem).where(JobItem.job_id == job_id)

    if status:
        clean_st = status.strip().lower()
        stmt = stmt.where(JobItem.status == clean_st)
        count_stmt = count_stmt.where(JobItem.status == clean_st)
    if media_type:
        clean_mt = media_type.strip().lower()
        stmt = stmt.where(JobItem.media_type == clean_mt)
        count_stmt = count_stmt.where(JobItem.media_type == clean_mt)
    if search and search.strip():
        pat = f"%{search.strip()}%"
        cond = or_(JobItem.filename.ilike(pat), JobItem.title.ilike(pat))
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = int(db.exec(count_stmt).one() or 0)
    rows = db.exec(stmt.order_by(JobItem.id.asc()).offset(offset).limit(limit)).all()
    response.headers["X-Total-Count"] = str(total)
    return AssetListResponse(
        items=[_item_to_out(row) for row in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{job_id}/items/{item_id}", response_model=JobItemOut)
def get_job_item_endpoint(
    job_id: int,
    item_id: int,
    db: Annotated[Session, Depends(get_session)],
) -> JobItemOut:
    """Return a single ``JobItem`` belonging to ``job_id``."""
    item = db.get(JobItem, item_id)
    if item is None or item.job_id != job_id:
        raise HTTPException(status_code=404, detail=f"Item {item_id} not found for job {job_id}.")
    return _item_to_out(item)


@router.patch("/{job_id}/items/{item_id}", response_model=JobItemOut)
def update_job_item_endpoint(
    job_id: int,
    item_id: int,
    payload: JobItemPatchRequest,
    db: Annotated[Session, Depends(get_session)],
) -> JobItemOut:
    """Persist manual metadata edits for a ``JobItem`` inside SQLite."""
    item = db.get(JobItem, item_id)
    if item is None or item.job_id != job_id:
        raise HTTPException(status_code=404, detail=f"Item {item_id} not found for job {job_id}.")
    updated = _apply_item_patch(db, item, payload)
    return _item_to_out(updated)


@router.post("/{job_id}/stop", response_model=JobOut)
async def stop_job_endpoint(
    job_id: int,
    db: Annotated[Session, Depends(get_session)],
    payload: StopJobRequest | None = None,
) -> JobOut:
    """Trigger Graceful Stop or Force Stop on ``job_id``."""
    req = payload or StopJobRequest()
    try:
        job = await get_queue_service().stop_job(job_id, mode=req.mode)
    except JobNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _job_to_out(db, job)


@router.post("/{job_id}/retry-failed", response_model=JobOut)
async def retry_failed_job_endpoint(
    job_id: int,
    db: Annotated[Session, Depends(get_session)],
    payload: RetryJobRequest | None = None,
) -> JobOut:
    """Retry failed (and optionally cancelled) items for ``job_id`` without re-running completed items."""
    req = payload or RetryJobRequest()
    queue = get_queue_service()
    clean_override: dict[str, Any] | None = None
    if req.settings_override:
        _, clean_override = _merge_runtime_override(db, req.settings_override)

    try:
        if req.auto_start:
            job = await queue.retry_failed_items(
                job_id,
                include_cancelled=req.include_cancelled,
                settings_override=clean_override,
                wait=False,
            )
        else:
            job, _count = queue.prepare_retry_failed_items(
                job_id,
                include_cancelled=req.include_cancelled,
            )
    except JobNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except JobConflictError as exc:
        raise HTTPException(
            status_code=409,
            detail=str(exc),
            headers={"X-Error-Code": exc.code},
        ) from exc
    except JobValidationError as exc:
        raise HTTPException(
            status_code=400,
            detail=str(exc),
            headers={"X-Error-Code": exc.code},
        ) from exc

    db.expire_all()
    fresh = db.get(Job, job_id) or job
    return _job_to_out(db, fresh)


@router.delete("/{job_id}")
def delete_job_endpoint(
    job_id: int,
    db: Annotated[Session, Depends(get_session)],
) -> dict[str, Any]:
    """Delete a non-running job and its cascaded ``JobItem`` rows from SQLite."""
    queue = get_queue_service()
    if queue.active_job_id == job_id:
        raise HTTPException(status_code=409, detail=f"Job {job_id} is currently active.")
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found.")
    if job.status in (JobStatus.RUNNING, JobStatus.STOPPING):
        raise HTTPException(status_code=409, detail=f"Job {job_id} is currently {job.status}.")
    db.delete(job)
    db.commit()
    return {"deleted": True, "job_id": job_id}


@assets_router.get("", response_model=AssetListResponse)
def list_assets_endpoint(
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    job_id: int | None = Query(default=None),
    status: str | None = Query(default=None),
    media_type: str | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> AssetListResponse:
    """List persisted ``JobItem`` assets across jobs for the Results inspector."""
    stmt = select(JobItem)
    count_stmt = select(func.count()).select_from(JobItem)

    if job_id is not None:
        stmt = stmt.where(JobItem.job_id == job_id)
        count_stmt = count_stmt.where(JobItem.job_id == job_id)
    if status:
        clean_st = status.strip().lower()
        stmt = stmt.where(JobItem.status == clean_st)
        count_stmt = count_stmt.where(JobItem.status == clean_st)
    if media_type:
        clean_mt = media_type.strip().lower()
        stmt = stmt.where(JobItem.media_type == clean_mt)
        count_stmt = count_stmt.where(JobItem.media_type == clean_mt)
    if search and search.strip():
        pat = f"%{search.strip()}%"
        cond = or_(
            JobItem.filename.ilike(pat),
            JobItem.title.ilike(pat),
            JobItem.description.ilike(pat),
        )
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = int(db.exec(count_stmt).one() or 0)
    rows = db.exec(stmt.order_by(JobItem.id.desc()).offset(offset).limit(limit)).all()
    response.headers["X-Total-Count"] = str(total)
    return AssetListResponse(
        items=[_item_to_out(row) for row in rows],
        total=total,
        limit=limit,
        offset=offset,
    )


@assets_router.get("/{item_id}", response_model=JobItemOut)
def get_asset_endpoint(
    item_id: int,
    db: Annotated[Session, Depends(get_session)],
) -> JobItemOut:
    """Return a single persisted ``JobItem`` by ID."""
    item = db.get(JobItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail=f"Asset {item_id} not found.")
    return _item_to_out(item)


@assets_router.patch("/{item_id}", response_model=JobItemOut)
def update_asset_endpoint(
    item_id: int,
    payload: JobItemPatchRequest,
    db: Annotated[Session, Depends(get_session)],
) -> JobItemOut:
    """Edit metadata on a persisted ``JobItem`` directly by asset ID."""
    item = db.get(JobItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail=f"Asset {item_id} not found.")
    updated = _apply_item_patch(db, item, payload)
    return _item_to_out(updated)

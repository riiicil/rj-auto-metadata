"""Job lifecycle, metadata item editing, stop/retry controls, and global assets endpoints."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse
from pydantic import ValidationError
from sqlmodel import Session, func, or_, select

from app.api.settings import load_merged_settings
from app.core.ai_client import is_allowed_local_llm_url
from app.core.ai_prompt import (
    CUSTOM_BOUNDS_FIELD_PAIRS,
    normalize_priority,
    sync_custom_bounds_override,
)
from app.core.errors import AiClientError
from app.core.logger import emit_job_event, emit_log
from app.core.provider_presets import resolve_provider_base_url
from app.core.sanitizer import sanitize_description, sanitize_keywords, sanitize_title
from app.core.security import unmask_preserved_secrets, validate_ai_base_url
from app.db.database import get_session
from app.db.models import ItemStatus, Job, JobItem, JobStatus, compute_job_rollup, utc_now
from app.schemas.schemas import (
    AppSettingsSchema,
    AssetListResponse,
    BulkDeleteAssetsRequest,
    BulkDeleteAssetsResponse,
    CreateJobRequest,
    DeleteAssetResponse,
    JobCountsOut,
    JobDetailResponse,
    JobItemOut,
    JobItemPatchRequest,
    JobListResponse,
    JobOut,
    ReEmbedExifResponse,
    RetryJobRequest,
    StopJobRequest,
    format_utc_iso,
)
from app.services.category_service import (
    normalize_adobe_stock_ai_category,
    normalize_shutterstock_ai_category,
)
from app.services.csv_service import mark_job_csvs_dirty
from app.services.exif_service import ExifMetadata, embed_metadata
from app.services.pipeline_service import build_pipeline_config
from app.services.queue_service import (
    JobConflictError,
    JobNotFoundError,
    JobValidationError,
    get_queue_service,
    recompute_job_rollup,
)
from app.services.thumbnail_service import ThumbnailError, get_or_create_thumbnail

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


def _decode_platform_meta(raw_json: str | None) -> dict[str, str]:
    try:
        parsed = json.loads(raw_json or "{}")
        if isinstance(parsed, dict):
            cleaned: dict[str, str] = {}
            for key, val in parsed.items():
                clean_key = str(key or "").strip()
                if clean_key and val is not None:
                    cleaned[clean_key] = str(val).strip()
            return cleaned
    except (ValueError, TypeError):
        pass
    return {}


def _compute_item_size_bytes(item: JobItem) -> int:
    for raw in (item.output_path, item.source_path):
        raw_str = str(raw or "").strip()
        if not raw_str:
            continue
        try:
            candidate = Path(raw_str)
            if candidate.is_file():
                return int(candidate.stat().st_size)
        except OSError:
            continue
    return 0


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
        size_bytes=_compute_item_size_bytes(item),
        status=item.status.value if isinstance(item.status, ItemStatus) else str(item.status),
        title=item.title,
        description=item.description,
        keywords=_decode_keywords(item.keywords_json),
        adobe_category_id=item.adobe_category_id,
        shutterstock_category=item.shutterstock_category,
        platform_meta=_decode_platform_meta(getattr(item, "platform_meta_json", "{}")),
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
    try:
        parsed_sources = json.loads(getattr(job, "source_paths_json", "[]") or "[]")
        if not isinstance(parsed_sources, list):
            parsed_sources = []
    except (ValueError, TypeError):
        parsed_sources = []
    source_paths = [str(s) for s in parsed_sources if str(s or "").strip()]
    if not source_paths and job.input_dir:
        source_paths = [job.input_dir]

    return JobOut(
        id=job.id,
        job_uid=job.job_uid,
        label=job.label,
        input_dir=job.input_dir,
        source_paths=source_paths,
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

    metadata_changed = False
    if payload.title is not None:
        item.title = sanitize_title(
            payload.title,
            max_chars=200,
            keep_colon=True,
            ensure_trailing_period=False,
        )
        metadata_changed = True
    if payload.description is not None:
        item.description = sanitize_description(
            payload.description,
            max_chars=250,
            ensure_trailing_period=False,
        )
        metadata_changed = True
    if payload.keywords is not None:
        cleaned_kws = sanitize_keywords(payload.keywords, target_count=50, platform="default")
        item.keywords_json = json.dumps(cleaned_kws)
        metadata_changed = True
    if payload.adobe_category_id is not None:
        raw_as = payload.adobe_category_id.strip()
        item.adobe_category_id = normalize_adobe_stock_ai_category(raw_as) or raw_as if raw_as else ""
        metadata_changed = True
    if payload.shutterstock_category is not None:
        raw_ss = payload.shutterstock_category.strip()
        is_video = item.media_type == "video"
        item.shutterstock_category = (
            (normalize_shutterstock_ai_category(raw_ss, is_video=is_video) or raw_ss)
            if raw_ss
            else ""
        )
        metadata_changed = True
    if payload.platform_meta is not None:
        current_meta = _decode_platform_meta(getattr(item, "platform_meta_json", "{}"))
        for meta_key, meta_val in payload.platform_meta.items():
            clean_key = str(meta_key or "").strip()
            if not clean_key:
                continue
            if meta_val is None:
                current_meta.pop(clean_key, None)
            else:
                current_meta[clean_key] = str(meta_val).strip()
        item.platform_meta_json = json.dumps(current_meta)
        metadata_changed = True

    item.updated_at = utc_now()
    db.add(item)
    if parent_job is not None and metadata_changed and mark_job_csvs_dirty(parent_job):
        parent_job.updated_at = utc_now()
        db.add(parent_job)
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
                "size_bytes": _compute_item_size_bytes(item),
                "status": item.status.value,
                "exif_status": item.exif_status,
                "retry_count": item.retry_count,
                "title": item.title,
                "description": item.description,
                "keywords": _decode_keywords(item.keywords_json),
                "adobe_category_id": item.adobe_category_id,
                "shutterstock_category": item.shutterstock_category,
                "platform_meta": _decode_platform_meta(getattr(item, "platform_meta_json", "{}")),
                "timestamp": format_utc_iso(utc_now()),
            },
        )
    return item


async def _re_embed_item_exif(
    db: Session,
    item: JobItem,
) -> tuple[JobItem, bool, str, str | None]:
    parent_job = db.get(Job, item.job_id)
    if parent_job is not None and parent_job.status in (JobStatus.RUNNING, JobStatus.STOPPING):
        raise HTTPException(
            status_code=409,
            detail="Cannot re-embed EXIF metadata while the parent job is running or stopping.",
        )

    out_path_str = str(item.output_path or "").strip()
    if not out_path_str or not Path(out_path_str).is_file():
        raise HTTPException(
            status_code=400,
            detail="Output asset file does not exist on disk for EXIF re-embedding.",
            headers={"X-Error-Code": "OUTPUT_FILE_MISSING"},
        )

    settings = load_merged_settings(db, decrypt=False)
    embed_png_xmp = bool(settings.get("embed_png_xmp", False))
    keyword_count = int(settings.get("keyword_count") or 49)
    inject_keywords = str(settings.get("inject_keywords") or "")

    exif_res = await embed_metadata(
        Path(out_path_str),
        ExifMetadata(
            title=item.title,
            description=item.description,
            keywords=_decode_keywords(item.keywords_json),
            keyword_count=keyword_count,
            inject_keywords=inject_keywords,
        ),
        embedding_enabled=True,
        embed_png_xmp=embed_png_xmp,
    )
    item.exif_status = exif_res.status.value
    if exif_res.ok:
        if item.error_code in ("exif_failed", "exif_timeout", "exiftool_not_found"):
            item.error_code = None
            item.error_message = None
    else:
        item.error_code = exif_res.status.value
        item.error_message = exif_res.error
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
                "size_bytes": _compute_item_size_bytes(item),
                "status": item.status.value,
                "exif_status": item.exif_status,
                "retry_count": item.retry_count,
                "error_code": item.error_code,
                "error_message": item.error_message,
                "title": item.title,
                "description": item.description,
                "keywords": _decode_keywords(item.keywords_json),
                "adobe_category_id": item.adobe_category_id,
                "shutterstock_category": item.shutterstock_category,
                "platform_meta": _decode_platform_meta(getattr(item, "platform_meta_json", "{}")),
                "timestamp": format_utc_iso(utc_now()),
            },
        )
        log_msg = f"Re-embedded EXIF for '{item.filename}' (status={item.exif_status})"
        if not exif_res.ok and exif_res.error:
            log_msg = f"{log_msg}: {exif_res.error}"
        emit_log(
            parent_job.job_uid,
            log_msg,
            level="INFO" if exif_res.ok else "WARNING",
            label=parent_job.label,
        )

    return item, exif_res.ok, exif_res.status.value, exif_res.error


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
        before_sync = {
            k: merged.get(k)
            for pair in CUSTOM_BOUNDS_FIELD_PAIRS
            for k in pair
        }
        sync_custom_bounds_override(merged, clean_override)
        if normalize_priority(str(merged.get("priority") or "Detailed")) == "Custom":
            for base_key, custom_key in CUSTOM_BOUNDS_FIELD_PAIRS:
                for key in (base_key, custom_key):
                    if merged.get(key) != before_sync.get(key) and key not in clean_override:
                        clean_override[key] = merged.get(key)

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
    explicit_sources = [str(p).strip() for p in (payload.source_paths or []) if str(p).strip()]
    if explicit_sources:
        in_dir = (payload.input_dir or "").strip()
    else:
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
            source_paths=explicit_sources or None,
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
async def update_job_item_endpoint(
    job_id: int,
    item_id: int,
    payload: JobItemPatchRequest,
    db: Annotated[Session, Depends(get_session)],
) -> JobItemOut:
    """Persist manual metadata edits for a ``JobItem`` inside SQLite, optionally re-embedding EXIF."""
    item = db.get(JobItem, item_id)
    if item is None or item.job_id != job_id:
        raise HTTPException(status_code=404, detail=f"Item {item_id} not found for job {job_id}.")
    updated = _apply_item_patch(db, item, payload)
    if payload.re_embed_exif:
        updated, _ok, _st, _err = await _re_embed_item_exif(db, updated)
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


def _assert_job_not_active_for_asset_delete(
    queue: Any,
    job_id: int,
    parent_job: Job | None,
) -> None:
    if queue.active_job_id == job_id:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot delete asset while job {job_id} is currently active.",
            headers={"X-Error-Code": "JOB_ACTIVE"},
        )
    if parent_job is not None and parent_job.status in (JobStatus.RUNNING, JobStatus.STOPPING):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot delete asset while job {job_id} is currently {parent_job.status}.",
            headers={"X-Error-Code": "JOB_ACTIVE"},
        )


@assets_router.post("/bulk-delete", response_model=BulkDeleteAssetsResponse)
def bulk_delete_assets_endpoint(
    payload: BulkDeleteAssetsRequest,
    db: Annotated[Session, Depends(get_session)],
) -> BulkDeleteAssetsResponse:
    """Delete multiple persisted ``JobItem`` rows from SQLite while preserving files on disk."""
    dedup_ids: list[int] = []
    seen_ids: set[int] = set()
    for raw_id in payload.item_ids:
        if raw_id not in seen_ids:
            seen_ids.add(raw_id)
            dedup_ids.append(raw_id)
    if not dedup_ids:
        raise HTTPException(
            status_code=400,
            detail="At least one asset item_id is required for bulk deletion.",
            headers={"X-Error-Code": "EMPTY_ITEM_IDS"},
        )

    items = db.exec(select(JobItem).where(JobItem.id.in_(dedup_ids))).all()
    items_by_id = {item.id: item for item in items if item.id is not None}
    missing_ids = [iid for iid in dedup_ids if iid not in items_by_id]

    queue = get_queue_service()
    touched_job_ids: list[int] = []
    touched_seen: set[int] = set()
    for iid in dedup_ids:
        item = items_by_id.get(iid)
        if item is not None and item.job_id not in touched_seen:
            touched_seen.add(item.job_id)
            touched_job_ids.append(item.job_id)

    parent_jobs: dict[int, Job | None] = {}
    for jid in touched_job_ids:
        parent_job = db.get(Job, jid)
        _assert_job_not_active_for_asset_delete(queue, jid, parent_job)
        parent_jobs[jid] = parent_job

    deleted_ids: list[int] = []
    for iid in dedup_ids:
        item = items_by_id.get(iid)
        if item is not None:
            db.delete(item)
            deleted_ids.append(iid)

    updated_jobs: list[JobOut] = []
    if deleted_ids:
        db.flush()
        for jid in touched_job_ids:
            prev_job = parent_jobs.get(jid)
            if prev_job is None:
                continue
            recomputed = recompute_job_rollup(
                db,
                jid,
                stopped=(prev_job.status == JobStatus.STOPPED),
                interrupted=(prev_job.status == JobStatus.INTERRUPTED),
            )
            if recomputed is not None:
                mark_job_csvs_dirty(recomputed)
                db.add(recomputed)
        db.commit()
        for jid in touched_job_ids:
            refreshed_job = db.get(Job, jid)
            if refreshed_job is not None:
                updated_jobs.append(_job_to_out(db, refreshed_job))

    return BulkDeleteAssetsResponse(
        deleted_ids=deleted_ids,
        missing_ids=missing_ids,
        deleted_count=len(deleted_ids),
        updated_jobs=updated_jobs,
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


@assets_router.delete("/{item_id}", response_model=DeleteAssetResponse)
def delete_asset_endpoint(
    item_id: int,
    db: Annotated[Session, Depends(get_session)],
) -> DeleteAssetResponse:
    """Delete a single persisted ``JobItem`` row from SQLite while preserving files on disk."""
    item = db.get(JobItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail=f"Asset {item_id} not found.")

    job_id = item.job_id
    parent_job = db.get(Job, job_id)
    _assert_job_not_active_for_asset_delete(get_queue_service(), job_id, parent_job)

    db.delete(item)
    db.flush()

    updated_job_out: JobOut | None = None
    if parent_job is not None:
        recomputed = recompute_job_rollup(
            db,
            job_id,
            stopped=(parent_job.status == JobStatus.STOPPED),
            interrupted=(parent_job.status == JobStatus.INTERRUPTED),
        )
        if recomputed is not None:
            mark_job_csvs_dirty(recomputed)
            db.add(recomputed)
    db.commit()

    if parent_job is not None:
        refreshed_job = db.get(Job, job_id)
        if refreshed_job is not None:
            updated_job_out = _job_to_out(db, refreshed_job)

    return DeleteAssetResponse(
        deleted=True,
        item_id=item_id,
        job_id=job_id,
        job=updated_job_out,
    )


@assets_router.patch("/{item_id}", response_model=JobItemOut)
async def update_asset_endpoint(
    item_id: int,
    payload: JobItemPatchRequest,
    db: Annotated[Session, Depends(get_session)],
) -> JobItemOut:
    """Edit metadata on a persisted ``JobItem`` directly by asset ID, optionally re-embedding EXIF."""
    item = db.get(JobItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail=f"Asset {item_id} not found.")
    updated = _apply_item_patch(db, item, payload)
    if payload.re_embed_exif:
        updated, _ok, _st, _err = await _re_embed_item_exif(db, updated)
    return _item_to_out(updated)


@assets_router.post("/{item_id}/re-embed", response_model=ReEmbedExifResponse)
async def re_embed_asset_endpoint(
    item_id: int,
    db: Annotated[Session, Depends(get_session)],
) -> ReEmbedExifResponse:
    """Re-embed persisted SQLite metadata into the output asset file on disk."""
    item = db.get(JobItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail=f"Asset {item_id} not found.")
    updated, ok, status_val, err = await _re_embed_item_exif(db, item)
    return ReEmbedExifResponse(
        item=_item_to_out(updated),
        exif_ok=ok,
        exif_status=status_val,
        error=err,
    )


@assets_router.get("/{item_id}/thumbnail")
async def get_asset_thumbnail_endpoint(
    item_id: int,
    db: Annotated[Session, Depends(get_session)],
    size: int = Query(default=320, ge=96, le=640),
) -> FileResponse:
    """Serve a cached JPEG thumbnail for a persisted ``JobItem``."""
    item = db.get(JobItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail=f"Asset {item_id} not found.")
    out_candidate = Path(item.output_path) if item.output_path else None
    target = (
        out_candidate
        if out_candidate is not None and out_candidate.is_file()
        else Path(item.source_path)
    )
    try:
        thumb_path = await get_or_create_thumbnail(target, max_size=size)
    except ThumbnailError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=str(exc),
            headers={"X-Error-Code": exc.code},
        ) from exc
    return FileResponse(
        str(thumb_path),
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=300"},
    )

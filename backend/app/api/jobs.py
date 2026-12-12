"""Job lifecycle, metadata item editing, stop/retry controls, and global assets endpoints."""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from copy import deepcopy
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse
from pydantic import ValidationError
from sqlmodel import Session, func, or_, select

from app.api.logs import query_job_logs
from app.api.settings import load_merged_settings
from app.core.ai_client import is_allowed_local_llm_url
from app.core.ai_prompt import (
    CUSTOM_BOUNDS_FIELD_PAIRS,
    normalize_priority,
    sync_custom_bounds_override,
)
from app.core.errors import AiClientError
from app.core.logger import emit_job_event, emit_log, flush_db_log_queue
from app.core.provider_presets import resolve_provider_base_url
from app.core.sanitizer import sanitize_description, sanitize_manual_keywords, sanitize_title
from app.core.security import (
    MaskedSecretInputError,
    assert_no_bullet_mask_secrets,
    normalize_provider_key_map,
    unmask_preserved_secrets,
    validate_ai_base_url,
)
from app.db.database import get_session
from app.db.models import (
    ItemStatus,
    Job,
    JobItem,
    JobStatus,
    compute_job_rollup_from_counts,
    utc_now,
)
from app.schemas.schemas import (
    AppSettingsSchema,
    AssetListResponse,
    BulkDeleteAssetsRequest,
    BulkDeleteAssetsResponse,
    BulkPatchAssetsRequest,
    BulkPatchAssetsResponse,
    BulkPatchPayload,
    BulkReEmbedExifRequest,
    BulkReEmbedExifResponse,
    CreateJobRequest,
    DeleteAssetResponse,
    JobCountsOut,
    JobDetailResponse,
    JobItemOut,
    JobItemPatchRequest,
    JobListResponse,
    JobLogsResponse,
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
from app.services.csv_service import (
    SUPPORTED_PLATFORMS,
    is_extension_supported_for_platform,
    mark_job_csvs_dirty,
    resolve_platform_meta_owner_and_value,
)
from app.services.dependency_service import get_tool_path
from app.services.exif_service import ExifMetadata, ExifStatus, ExifToolWorker, embed_metadata
from app.services.media_prep_service import VECTOR_EXTENSIONS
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
    persisted = int(getattr(item, "size_bytes", 0) or 0)
    if persisted > 0:
        return persisted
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


def _fetch_status_counts_by_job_ids(
    session: Session,
    job_ids: Sequence[int],
) -> dict[int, dict[ItemStatus | str, int]]:
    clean_ids = [int(jid) for jid in job_ids if jid is not None]
    if not clean_ids:
        return {}
    grouped = session.exec(
        select(JobItem.job_id, JobItem.status, func.count())
        .where(JobItem.job_id.in_(clean_ids))
        .group_by(JobItem.job_id, JobItem.status)
    ).all()
    counts_by_job: dict[int, dict[ItemStatus | str, int]] = {jid: {} for jid in clean_ids}
    for jid, st, cnt in grouped:
        if jid is not None:
            counts_by_job.setdefault(int(jid), {})[st] = int(cnt or 0)
    return counts_by_job


def _job_to_out(
    session: Session,
    job: Job,
    *,
    status_counts: Mapping[ItemStatus | str, int] | None = None,
) -> JobOut:
    assert job.id is not None
    if status_counts is None:
        grouped = session.exec(
            select(JobItem.status, func.count())
            .where(JobItem.job_id == job.id)
            .group_by(JobItem.status)
        ).all()
        resolved_counts: dict[ItemStatus | str, int] = {st: int(cnt or 0) for st, cnt in grouped}
    else:
        resolved_counts = dict(status_counts)

    _, counts_dict = (
        compute_job_rollup_from_counts(resolved_counts)
        if resolved_counts
        else (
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


def _emit_item_update_event(item: JobItem, parent_job: Job | None) -> None:
    if parent_job is None:
        return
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


def _split_keyword_tokens(raw_value: list[str] | str) -> list[str]:
    tokens: list[str] = []
    if isinstance(raw_value, str):
        parts = raw_value.replace(";", ",").replace("\n", ",").replace("\r", ",").split(",")
        tokens.extend(part.strip() for part in parts if part.strip())
    elif isinstance(raw_value, list):
        for entry in raw_value:
            if entry is None:
                continue
            parts = str(entry).replace(";", ",").replace("\n", ",").replace("\r", ",").split(",")
            tokens.extend(part.strip() for part in parts if part.strip())
    return tokens


def _get_item_extension_for_csv(item: JobItem) -> str:
    target_name = Path(item.output_path).name if item.output_path else item.filename
    ext = Path(str(target_name or "")).suffix.lower()
    if ext:
        return ext
    raw_ext = str(item.extension or "").strip().lower()
    if not raw_ext:
        return ""
    return raw_ext if raw_ext.startswith(".") else f".{raw_ext}"


def _platforms_supporting_item(item: JobItem, candidates: Iterable[str]) -> set[str]:
    ext = _get_item_extension_for_csv(item)
    return {plat for plat in candidates if is_extension_supported_for_platform(plat, ext)}


def _mutate_item_fields(
    item: JobItem,
    payload: JobItemPatchRequest | BulkPatchPayload,
    *,
    default_country_123rf: str = "ID",
) -> tuple[bool, set[str]]:
    """Apply partial metadata fields onto ``item`` and return ``(changed, affected_platforms)``."""
    metadata_changed = False
    raw_affected_platforms: set[str] = set()

    if payload.title is not None:
        prev_title_norm = sanitize_title(
            item.title or "",
            max_chars=200,
            keep_colon=True,
            ensure_trailing_period=False,
        )
        next_title = sanitize_title(
            payload.title,
            max_chars=200,
            keep_colon=True,
            ensure_trailing_period=False,
        )
        if next_title != prev_title_norm:
            item.title = next_title
            metadata_changed = True
            raw_affected_platforms.update({"adobe_stock", "vecteezy", "miricanvas"})

    if payload.description is not None:
        prev_desc_norm = sanitize_description(
            item.description or "",
            max_chars=250,
            ensure_trailing_period=False,
        )
        next_desc = sanitize_description(
            payload.description,
            max_chars=250,
            ensure_trailing_period=False,
        )
        if next_desc != prev_desc_norm:
            item.description = next_desc
            metadata_changed = True
            raw_affected_platforms.update({"shutterstock", "123rf", "vecteezy", "depositphotos"})

    replace_kws = getattr(payload, "replace_keywords", None)
    direct_kws = getattr(payload, "keywords", None)
    remove_kws = getattr(payload, "remove_keywords", None)
    add_kws = getattr(payload, "add_keywords", None)

    if (
        replace_kws is not None
        or direct_kws is not None
        or remove_kws is not None
        or add_kws is not None
    ):
        prev_kws = _decode_keywords(item.keywords_json)
        kws_changed = False
        if replace_kws is not None:
            current_kws = sanitize_manual_keywords(replace_kws, target_count=50, platform="default")
            kws_changed = current_kws != prev_kws
        elif direct_kws is not None:
            current_kws = sanitize_manual_keywords(direct_kws, target_count=50, platform="default")
            kws_changed = current_kws != prev_kws
        else:
            current_kws = list(prev_kws)

        if remove_kws is not None:
            remove_set = {
                tok.casefold()
                for tok in (
                    *_split_keyword_tokens(remove_kws),
                    *sanitize_manual_keywords(remove_kws, target_count=500, platform="default"),
                )
            }
            if remove_set:
                filtered = [kw for kw in current_kws if kw.strip().casefold() not in remove_set]
                if filtered != current_kws:
                    current_kws = filtered
                    kws_changed = current_kws != prev_kws

        if add_kws is not None:
            add_tokens = _split_keyword_tokens(add_kws)
            if add_tokens:
                next_kws = sanitize_manual_keywords(
                    [*current_kws, *add_tokens],
                    target_count=50,
                    platform="default",
                )
                if next_kws != current_kws:
                    current_kws = next_kws
                    kws_changed = current_kws != prev_kws

        if kws_changed and current_kws != prev_kws:
            item.keywords_json = json.dumps(current_kws)
            metadata_changed = True
            raw_affected_platforms.update(SUPPORTED_PLATFORMS)

    if payload.adobe_category_id is not None:
        raw_as = payload.adobe_category_id.strip()
        next_as = normalize_adobe_stock_ai_category(raw_as) or raw_as if raw_as else ""
        prev_as_raw = str(item.adobe_category_id or "").strip()
        prev_as_norm = (
            normalize_adobe_stock_ai_category(prev_as_raw) or prev_as_raw if prev_as_raw else ""
        )
        if next_as != prev_as_raw:
            item.adobe_category_id = next_as
            metadata_changed = True
        if next_as != prev_as_norm:
            raw_affected_platforms.add("adobe_stock")

    if payload.shutterstock_category is not None:
        raw_ss = payload.shutterstock_category.strip()
        is_video = item.media_type == "video"
        next_ss = (
            (normalize_shutterstock_ai_category(raw_ss, is_video=is_video) or raw_ss)
            if raw_ss
            else ""
        )
        prev_ss_raw = str(item.shutterstock_category or "").strip()
        prev_ss_norm = (
            (normalize_shutterstock_ai_category(prev_ss_raw, is_video=is_video) or prev_ss_raw)
            if prev_ss_raw
            else ""
        )
        if next_ss != prev_ss_raw:
            item.shutterstock_category = next_ss
            metadata_changed = True
        if next_ss != prev_ss_norm:
            raw_affected_platforms.add("shutterstock")

    if payload.platform_meta is not None:
        prev_meta = _decode_platform_meta(getattr(item, "platform_meta_json", "{}"))
        current_meta = dict(prev_meta)
        touched_keys: list[str] = []
        for meta_key, meta_val in payload.platform_meta.items():
            clean_key = str(meta_key or "").strip()
            if not clean_key:
                continue
            touched_keys.append(clean_key)
            if meta_val is None:
                current_meta.pop(clean_key, None)
            else:
                current_meta[clean_key] = str(meta_val).strip()

        ext = _get_item_extension_for_csv(item)
        is_vector = item.media_type == "vector" or ext in VECTOR_EXTENSIONS
        for clean_key in touched_keys:
            owners, prev_eff = resolve_platform_meta_owner_and_value(
                prev_meta,
                clean_key,
                extension=ext,
                is_vector=is_vector,
                default_country_123rf=default_country_123rf,
            )
            _, next_eff = resolve_platform_meta_owner_and_value(
                current_meta,
                clean_key,
                extension=ext,
                is_vector=is_vector,
                default_country_123rf=default_country_123rf,
            )
            if next_eff != prev_eff:
                raw_affected_platforms.update(owners)

        if current_meta != prev_meta:
            item.platform_meta_json = json.dumps(current_meta)
            metadata_changed = True

    affected_platforms = _platforms_supporting_item(item, raw_affected_platforms)
    return metadata_changed, affected_platforms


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

    settings = load_merged_settings(db, decrypt=False)
    default_country = str(settings.get("country_123rf") or "ID").strip().upper() or "ID"
    _metadata_changed, affected_platforms = _mutate_item_fields(
        item,
        payload,
        default_country_123rf=default_country,
    )
    item.updated_at = utc_now()
    db.add(item)
    if (
        parent_job is not None
        and affected_platforms
        and mark_job_csvs_dirty(parent_job, platforms=affected_platforms)
    ):
        parent_job.updated_at = utc_now()
        db.add(parent_job)
    db.commit()
    db.refresh(item)

    _emit_item_update_event(item, parent_job)
    return item


def _apply_exif_result_to_item(item: JobItem, exif_res: Any) -> str:
    """Update ``item`` EXIF fields from ``ExifWriteResult`` and return outcome bucket."""
    item.exif_status = exif_res.status.value
    if exif_res.ok:
        if item.error_code in ("exif_failed", "exif_timeout", "exiftool_not_found"):
            item.error_code = None
            item.error_message = None
    else:
        item.error_code = exif_res.status.value
        item.error_message = exif_res.error
    item.updated_at = utc_now()

    if not exif_res.ok:
        return "failed"
    if exif_res.status in (
        ExifStatus.SKIPPED_DISABLED,
        ExifStatus.SKIPPED_CSV_ONLY,
        ExifStatus.SKIPPED_UNSUPPORTED,
        ExifStatus.NO_METADATA,
    ):
        return "skipped"
    return "embedded"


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

    exif_res = await embed_metadata(
        Path(out_path_str),
        ExifMetadata(
            title=item.title,
            description=item.description,
            keywords=_decode_keywords(item.keywords_json),
            keyword_count=50,
            inject_keywords="",
            preserve_manual_keywords=True,
        ),
        embedding_enabled=True,
        embed_png_xmp=embed_png_xmp,
    )
    _apply_exif_result_to_item(item, exif_res)
    if exif_res.ok:
        try:
            out_path = Path(out_path_str)
            if out_path.is_file():
                item.size_bytes = int(out_path.stat().st_size)
        except OSError:
            pass
    db.add(item)
    db.commit()
    db.refresh(item)

    if parent_job is not None:
        _emit_item_update_event(item, parent_job)
        log_msg = f"Re-embedded EXIF for '{item.filename}' (status={item.exif_status})"
        if not exif_res.ok and exif_res.error:
            log_msg = f"{log_msg}: {exif_res.error}"
        emit_log(
            parent_job.job_uid,
            log_msg,
            level="INFO" if exif_res.ok else "WARNING",
            label=parent_job.label,
            db_job_id=parent_job.id,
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
                try:
                    assert_no_bullet_mask_secrets(val)
                    normalized_val = normalize_provider_key_map(val)
                    resolved_val = unmask_preserved_secrets(
                        normalized_val,
                        stored.get("api_keys_by_provider") or {},
                    )
                except MaskedSecretInputError as exc:
                    raise HTTPException(
                        status_code=400,
                        detail=str(exc),
                        headers={"X-Error-Code": "API_KEY_INVALID"},
                    ) from exc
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

    try:
        cfg = build_pipeline_config(validated_settings, input_dir=in_dir, output_dir=out_dir)
    except AiClientError as exc:
        raise HTTPException(
            status_code=exc.status or 400,
            detail=str(exc),
            headers={"X-Error-Code": exc.code},
        ) from exc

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
                detail="Model selection is required. Fetch and select a model in Workspace -> AI Engine.",
                headers={"X-Error-Code": "MODEL_SELECTION_REQUIRED"},
            )

        if not cfg.api_keys and not is_allowed_local_llm_url(resolved_base):
            raise HTTPException(
                status_code=400,
                detail=f"API key is required for provider: {cfg.provider}",
                headers={"X-Error-Code": "API_KEY_MISSING"},
            )

        if cfg.editorial_content and (
            not cfg.editorial_location.strip() or not cfg.editorial_date.strip()
        ):
            raise HTTPException(
                status_code=400,
                detail="Editorial Content requires both City, State / Country and Editorial Date.",
                headers={"X-Error-Code": "EDITORIAL_METADATA_REQUIRED"},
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
    counts_by_job = _fetch_status_counts_by_job_ids(
        db,
        [row.id for row in rows if row.id is not None],
    )
    response.headers["X-Total-Count"] = str(total)
    return JobListResponse(
        jobs=[
            _job_to_out(db, row, status_counts=counts_by_job.get(row.id, {}))
            for row in rows
        ],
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


@router.get("/{job_id}/logs", response_model=JobLogsResponse)
def get_job_logs_endpoint(
    job_id: int,
    db: Annotated[Session, Depends(get_session)],
    limit: int = Query(default=500, ge=1, le=5000),
) -> JobLogsResponse:
    """Return chronological persisted logs for ``job_id`` with legacy disk fallback."""
    return query_job_logs(db, job_id=job_id, limit=limit)


@router.get("/{job_id}/items", response_model=AssetListResponse)
def list_job_items_endpoint(
    job_id: int,
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    status: str | None = Query(default=None),
    media_type: str | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=1000, ge=1, le=5000),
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
    flush_db_log_queue()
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
    limit: int = Query(default=100, ge=1, le=5000),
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


def _assert_job_not_active_for_asset_edit(
    queue: Any,
    job_id: int,
    parent_job: Job | None,
    *,
    action: str = "delete asset",
) -> None:
    if queue.active_job_id == job_id:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot {action} while job {job_id} is currently active.",
            headers={"X-Error-Code": "JOB_ACTIVE"},
        )
    if parent_job is not None and parent_job.status in (JobStatus.RUNNING, JobStatus.STOPPING):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot {action} while job {job_id} is currently {parent_job.status}.",
            headers={"X-Error-Code": "JOB_ACTIVE"},
        )


def _prepare_bulk_items_and_jobs(
    db: Session,
    raw_item_ids: list[int],
    *,
    action: str,
    empty_detail: str,
) -> tuple[list[int], dict[int, JobItem], list[int], list[int], dict[int, Job | None]]:
    dedup_ids: list[int] = []
    seen_ids: set[int] = set()
    for raw_id in raw_item_ids:
        if raw_id not in seen_ids:
            seen_ids.add(raw_id)
            dedup_ids.append(raw_id)
    if not dedup_ids:
        raise HTTPException(
            status_code=400,
            detail=empty_detail,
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
        _assert_job_not_active_for_asset_edit(queue, jid, parent_job, action=action)
        parent_jobs[jid] = parent_job

    return dedup_ids, items_by_id, missing_ids, touched_job_ids, parent_jobs


@assets_router.post("/bulk-delete", response_model=BulkDeleteAssetsResponse)
def bulk_delete_assets_endpoint(
    payload: BulkDeleteAssetsRequest,
    db: Annotated[Session, Depends(get_session)],
) -> BulkDeleteAssetsResponse:
    """Delete multiple persisted ``JobItem`` rows from SQLite while preserving files on disk."""
    dedup_ids, items_by_id, missing_ids, touched_job_ids, parent_jobs = _prepare_bulk_items_and_jobs(
        db,
        payload.item_ids,
        action="delete asset",
        empty_detail="At least one asset item_id is required for bulk deletion.",
    )

    deleted_ids: list[int] = []
    affected_by_job: dict[int, set[str]] = {}
    for iid in dedup_ids:
        item = items_by_id.get(iid)
        if item is not None:
            affected_by_job.setdefault(item.job_id, set()).update(
                _platforms_supporting_item(item, SUPPORTED_PLATFORMS)
            )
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
                affected_plats = affected_by_job.get(jid)
                if affected_plats:
                    mark_job_csvs_dirty(recomputed, platforms=affected_plats)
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


@assets_router.post("/bulk-patch", response_model=BulkPatchAssetsResponse)
def bulk_patch_assets_endpoint(
    payload: BulkPatchAssetsRequest,
    db: Annotated[Session, Depends(get_session)],
) -> BulkPatchAssetsResponse:
    """Atomically patch selected metadata fields across multiple ``JobItem`` rows."""
    dedup_ids, items_by_id, missing_ids, touched_job_ids, parent_jobs = _prepare_bulk_items_and_jobs(
        db,
        payload.item_ids,
        action="bulk edit asset metadata",
        empty_detail="At least one asset item_id is required for bulk metadata editing.",
    )

    settings = load_merged_settings(db, decrypt=False)
    default_country = str(settings.get("country_123rf") or "ID").strip().upper() or "ID"
    now = utc_now()
    updated_items: list[JobItem] = []
    dirty_platforms_by_job: dict[int, set[str]] = {}
    for iid in dedup_ids:
        item = items_by_id.get(iid)
        if item is None:
            continue
        _changed, affected_plats = _mutate_item_fields(
            item,
            payload.patch,
            default_country_123rf=default_country,
        )
        item.updated_at = now
        db.add(item)
        updated_items.append(item)
        if affected_plats:
            dirty_platforms_by_job.setdefault(item.job_id, set()).update(affected_plats)

    for jid in touched_job_ids:
        affected_plats = dirty_platforms_by_job.get(jid)
        if not affected_plats:
            continue
        parent_job = parent_jobs.get(jid)
        if parent_job is not None and mark_job_csvs_dirty(parent_job, platforms=affected_plats):
            parent_job.updated_at = now
            db.add(parent_job)

    if updated_items:
        db.commit()
        for item in updated_items:
            db.refresh(item)
            _emit_item_update_event(item, parent_jobs.get(item.job_id))

    return BulkPatchAssetsResponse(
        updated_ids=[item.id for item in updated_items if item.id is not None],
        missing_ids=missing_ids,
        updated_count=len(updated_items),
        items=[_item_to_out(item) for item in updated_items],
    )


@assets_router.post("/bulk-reembed-exif", response_model=BulkReEmbedExifResponse)
async def bulk_reembed_exif_endpoint(
    payload: BulkReEmbedExifRequest,
    db: Annotated[Session, Depends(get_session)],
) -> BulkReEmbedExifResponse:
    """Re-embed persisted SQLite metadata across multiple assets using one shared ExifTool worker."""
    dedup_ids, items_by_id, missing_ids, touched_job_ids, parent_jobs = _prepare_bulk_items_and_jobs(
        db,
        payload.item_ids,
        action="bulk re-embed EXIF metadata",
        empty_detail="At least one asset item_id is required for bulk EXIF re-embedding.",
    )

    settings = load_merged_settings(db, decrypt=False)
    embed_png_xmp = bool(settings.get("embed_png_xmp", False))
    exiftool_exe = (get_tool_path("exiftool") or "").strip()
    exif_worker = ExifToolWorker(exiftool_path=exiftool_exe) if exiftool_exe else None

    embedded = 0
    skipped = 0
    failed = 0
    processed_items: list[JobItem] = []
    per_job_counts: dict[int, dict[str, int]] = {
        jid: {"embedded": 0, "skipped": 0, "failed": 0} for jid in touched_job_ids
    }

    try:
        for iid in dedup_ids:
            item = items_by_id.get(iid)
            if item is None:
                continue
            out_path_str = str(item.output_path or "").strip()
            if not out_path_str or not Path(out_path_str).is_file():
                item.exif_status = ExifStatus.FAILED.value
                item.error_code = ExifStatus.FAILED.value
                item.error_message = "Output asset file does not exist on disk for EXIF re-embedding."
                item.updated_at = utc_now()
                db.add(item)
                processed_items.append(item)
                failed += 1
                per_job_counts[item.job_id]["failed"] += 1
                continue

            exif_res = await embed_metadata(
                Path(out_path_str),
                ExifMetadata(
                    title=item.title,
                    description=item.description,
                    keywords=_decode_keywords(item.keywords_json),
                    keyword_count=50,
                    inject_keywords="",
                    preserve_manual_keywords=True,
                ),
                embedding_enabled=True,
                embed_png_xmp=embed_png_xmp,
                exiftool_path=exiftool_exe or None,
                worker=exif_worker,
            )
            bucket = _apply_exif_result_to_item(item, exif_res)
            if exif_res.ok:
                try:
                    out_path = Path(out_path_str)
                    if out_path.is_file():
                        item.size_bytes = int(out_path.stat().st_size)
                except OSError:
                    pass
            db.add(item)
            processed_items.append(item)
            if bucket == "embedded":
                embedded += 1
                per_job_counts[item.job_id]["embedded"] += 1
            elif bucket == "skipped":
                skipped += 1
                per_job_counts[item.job_id]["skipped"] += 1
            else:
                failed += 1
                per_job_counts[item.job_id]["failed"] += 1

        if processed_items:
            db.commit()
            for item in processed_items:
                db.refresh(item)
                _emit_item_update_event(item, parent_jobs.get(item.job_id))
            for jid in touched_job_ids:
                parent_job = parent_jobs.get(jid)
                if parent_job is None:
                    continue
                counts = per_job_counts[jid]
                total_job = counts["embedded"] + counts["skipped"] + counts["failed"]
                if total_job <= 0:
                    continue
                level = (
                    "WARNING"
                    if counts["failed"] > 0
                    else ("SUCCESS" if counts["embedded"] > 0 else "INFO")
                )
                emit_log(
                    parent_job.job_uid,
                    (
                        f"Bulk EXIF re-embed finished for {total_job} asset(s): "
                        f"{counts['embedded']} embedded, {counts['skipped']} skipped, {counts['failed']} failed."
                    ),
                    level=level,
                    label=parent_job.label,
                    db_job_id=parent_job.id,
                )
    finally:
        if exif_worker is not None:
            await exif_worker.close()

    return BulkReEmbedExifResponse(
        total=len(processed_items),
        embedded=embedded,
        skipped=skipped,
        failed=failed,
        missing_ids=missing_ids,
        items=[_item_to_out(item) for item in processed_items],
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
    _assert_job_not_active_for_asset_edit(get_queue_service(), job_id, parent_job, action="delete asset")
    affected_platforms = _platforms_supporting_item(item, SUPPORTED_PLATFORMS)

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
            if affected_platforms:
                mark_job_csvs_dirty(recomputed, platforms=affected_platforms)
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
    size: int = Query(default=560, ge=96, le=640),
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

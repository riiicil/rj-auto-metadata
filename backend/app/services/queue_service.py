"""Curator-style supervised job queue with circuit breaker, two-stage stop, and partial retry."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import tempfile
import threading
import uuid
from collections.abc import Callable, Sequence
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import httpx
from sqlalchemy import func
from sqlmodel import Session, select

from app.api.settings import load_merged_settings
from app.core.ai_client import AsyncAiClient, is_allowed_local_llm_url
from app.core.ai_prompt import sync_custom_bounds_override
from app.core.errors import AiClientError
from app.core.logger import emit_job_event, emit_log, emit_raw_debug_log, emit_system_log
from app.core.provider_presets import resolve_provider_base_url
from app.core.runtime_locks import LIFECYCLE_LOCK
from app.core.security import (
    is_encrypted_secret_token,
    mask_settings_secrets,
    redact_secrets,
    validate_ai_base_url,
)
from app.db.database import get_engine
from app.db.models import (
    ItemStatus,
    Job,
    JobItem,
    JobStatus,
    compute_job_rollup_from_counts,
    utc_now,
)
from app.schemas.schemas import AppSettingsSchema, format_utc_iso
from app.services.csv_service import (
    CsvExportResult,
    export_job_csvs,
    mark_job_csvs_exported,
    resolve_csv_output_dir,
)
from app.services.dependency_service import get_tool_path
from app.services.exif_service import ExifToolWorker
from app.services.media_prep_service import (
    SUPPORTED_MEDIA_EXTENSIONS,
    classify_media_type,
    job_temp_dir,
)
from app.services.pipeline_service import (
    PipelineConfig,
    PipelineItemResult,
    build_pipeline_config,
    is_exif_verified_for_source_cleanup,
    process_single_asset,
)

_EXIF_STATUS_LABELS: dict[str, str] = {
    "skipped_unsupported": "EXIF skipped (unsupported format)",
    "skipped_disabled": "EXIF skipped (disabled)",
    "skipped_csv_only": "EXIF skipped (CSV-only format)",
    "no_metadata": "EXIF skipped (empty metadata)",
    "exif_failed": "EXIF write failed",
    "exif_timeout": "EXIF timeout",
    "exiftool_not_found": "ExifTool not found",
}

_EXIF_ERROR_CATEGORY_LABELS: dict[str, str] = {
    "format_mismatch": "format mismatch",
    "read_only_or_locked": "file read-only or locked",
    "corrupted_container": "corrupted file container",
    "worker_error": "ExifTool worker error",
}


def _humanize_exif_status(
    exif_status: str | None,
    error_category: str | None = None,
) -> str:
    raw_cat = str(error_category or "").strip().lower()
    cat_label = _EXIF_ERROR_CATEGORY_LABELS.get(raw_cat)
    raw = str(exif_status or "").strip()
    if not raw:
        return f"EXIF write failed: {cat_label}" if cat_label else "EXIF status unknown"
    base = _EXIF_STATUS_LABELS.get(raw.lower()) or f"EXIF {raw.replace('_', ' ')}"
    if cat_label:
        return f"{base}: {cat_label}"
    return base


def _decode_platform_meta_json(raw_json: str | None) -> dict[str, str]:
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


class QueueError(RuntimeError):
    """Base error raised by QueueService operations."""

    def __init__(self, message: str, *, code: str = "QUEUE_ERROR") -> None:
        super().__init__(message)
        self.code = code


class JobNotFoundError(QueueError):
    """Raised when a requested job ID does not exist."""

    def __init__(self, job_id: int) -> None:
        super().__init__(f"Job {job_id} not found.", code="JOB_NOT_FOUND")


class JobConflictError(QueueError):
    """Raised when starting or modifying a job violates the exclusive active-batch lock."""


class JobValidationError(QueueError):
    """Raised when pre-flight job creation or retry validation fails."""


def discover_media_files(
    input_dir: Path | str,
    *,
    recursive: bool = False,
) -> tuple[list[Path], dict[str, Any]]:
    """Scan ``input_dir`` deterministically and summarize supported media counts."""
    root = Path(input_dir)
    if not root.is_dir():
        raise JobValidationError(
            f"Input directory does not exist or is not a folder: {input_dir}",
            code="INPUT_DIR_NOT_FOUND",
        )

    iterator = root.rglob("*") if recursive else root.iterdir()
    candidates = sorted(
        (p for p in iterator if p.is_file()),
        key=lambda p: str(p).casefold(),
    )

    supported: list[Path] = []
    images = 0
    vectors = 0
    videos = 0
    unsupported = 0
    by_extension: dict[str, int] = {}
    requires_ghostscript = False
    requires_ffmpeg = False

    for path in candidates:
        ext = path.suffix.lower()
        media_type = classify_media_type(path)
        if media_type == "unsupported":
            unsupported += 1
            continue
        supported.append(path)
        by_extension[ext] = by_extension.get(ext, 0) + 1
        if media_type == "image":
            images += 1
        elif media_type == "vector":
            vectors += 1
            if ext in (".eps", ".ai"):
                requires_ghostscript = True
        elif media_type == "video":
            videos += 1
            if ext != ".gif":
                requires_ffmpeg = True

    inventory = {
        "total_files": len(candidates),
        "supported_files": len(supported),
        "images": images,
        "vectors": vectors,
        "videos": videos,
        "unsupported": unsupported,
        "by_extension": by_extension,
        "requires_ghostscript": requires_ghostscript,
        "requires_ffmpeg": requires_ffmpeg,
    }
    return supported, inventory


def _summarize_discovered_media(
    supported: list[Path],
    *,
    unsupported_count: int = 0,
) -> dict[str, Any]:
    images = 0
    vectors = 0
    videos = 0
    by_extension: dict[str, int] = {}
    requires_ghostscript = False
    requires_ffmpeg = False

    for path in supported:
        ext = path.suffix.lower()
        media_type = classify_media_type(path)
        by_extension[ext] = by_extension.get(ext, 0) + 1
        if media_type == "image":
            images += 1
        elif media_type == "vector":
            vectors += 1
            if ext in (".eps", ".ai"):
                requires_ghostscript = True
        elif media_type == "video":
            videos += 1
            if ext != ".gif":
                requires_ffmpeg = True

    return {
        "total_files": len(supported) + unsupported_count,
        "supported_files": len(supported),
        "images": images,
        "vectors": vectors,
        "videos": videos,
        "unsupported": unsupported_count,
        "by_extension": by_extension,
        "requires_ghostscript": requires_ghostscript,
        "requires_ffmpeg": requires_ffmpeg,
    }


def discover_media_from_sources(
    source_paths: Sequence[Path | str],
    *,
    recursive: bool = False,
) -> tuple[list[Path], dict[str, Any], list[str], list[str]]:
    """Discover and deduplicate media files from mixed files and/or multiple directories."""
    cleaned_sources = [str(p or "").strip() for p in (source_paths or []) if str(p or "").strip()]
    if not cleaned_sources:
        return [], _summarize_discovered_media([]), [], ["At least one file or folder is required."]

    seen_keys: set[str] = set()
    supported: list[Path] = []
    unsupported_count = 0
    warnings: list[str] = []
    errors: list[str] = []

    def _add_file(candidate: Path, *, explicit_file: bool) -> None:
        nonlocal unsupported_count
        try:
            resolved = candidate.resolve()
        except OSError:
            resolved = candidate
        dedup_key = str(resolved).casefold()
        if dedup_key in seen_keys:
            return
        media_type = classify_media_type(candidate)
        if media_type == "unsupported":
            seen_keys.add(dedup_key)
            unsupported_count += 1
            if explicit_file:
                warnings.append(f"Skipped unsupported file format: {candidate.name}")
            return
        seen_keys.add(dedup_key)
        supported.append(candidate)

    for raw in cleaned_sources:
        src = Path(raw)
        if not src.exists():
            errors.append(f"Source path does not exist: {raw}")
            continue
        if src.is_file():
            _add_file(src, explicit_file=True)
            continue
        if src.is_dir():
            try:
                iterator = src.rglob("*") if recursive else src.iterdir()
                dir_files = sorted(
                    (p for p in iterator if p.is_file()),
                    key=lambda p: str(p).casefold(),
                )
            except OSError as exc:
                errors.append(f"Unable to read source directory '{raw}': {exc}")
                continue
            for entry in dir_files:
                _add_file(entry, explicit_file=False)
            continue
        errors.append(f"Unsupported source path: {raw}")

    inventory = _summarize_discovered_media(supported, unsupported_count=unsupported_count)
    if inventory["supported_files"] == 0 and not errors:
        errors.append("No supported media files found in the selected sources.")
    return supported, inventory, warnings, errors


def probe_dir_writable(output_dir: Path | str) -> tuple[bool, str | None]:
    """Verify ``output_dir`` (or nearest existing ancestor) is actually writable."""
    raw = str(output_dir or "").strip()
    if not raw:
        return False, "Output directory cannot be empty."

    target = Path(raw)
    if target.exists() and not target.is_dir():
        return False, f"Output path is an existing file, not a directory: {raw}"

    probe_dir = target
    while not probe_dir.exists():
        parent = probe_dir.parent
        if parent == probe_dir:
            return False, f"Output directory parent does not exist: {raw}"
        probe_dir = parent

    if not probe_dir.is_dir():
        return False, f"Output ancestor is not a directory: {probe_dir}"

    tmp_path: Path | None = None
    try:
        fd, tmp_name = tempfile.mkstemp(prefix=".rjam_write_probe_", dir=str(probe_dir))
        tmp_path = Path(tmp_name)
        try:
            os.write(fd, b"1")
        finally:
            os.close(fd)
        return True, None
    except OSError as exc:
        return False, f"Output directory is not writable ({raw}): {exc}"
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


@dataclass
class _ActiveJobRuntime:
    job_id: int
    job_uid: str
    label: str
    graceful_stop_event: asyncio.Event = field(default_factory=asyncio.Event)
    force_cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    stop_mode: str | None = None
    runner_task: asyncio.Task[Any] | None = None
    exif_worker: ExifToolWorker | None = None
    settings_override: dict[str, Any] | None = None
    breaker_tripped: bool = False
    breaker_reason: str = ""
    consecutive_failures: int = 0


def recompute_job_rollup(
    session: Session,
    job_id: int,
    *,
    active: bool = False,
    stopping: bool = False,
    stopped: bool = False,
    interrupted: bool = False,
    breaker_tripped: bool = False,
) -> Job | None:
    """Recompute and persist ``Job`` counters + status from authoritative ``JobItem`` rows."""
    job = session.get(Job, job_id)
    if job is None:
        return None
    grouped = session.exec(
        select(JobItem.status, func.count())
        .where(JobItem.job_id == job_id)
        .group_by(JobItem.status)
    ).all()
    status_counts = {st: int(cnt or 0) for st, cnt in grouped}
    rollup_status, counts = compute_job_rollup_from_counts(
        status_counts,
        active=active,
        stopping=stopping,
        stopped=stopped,
        interrupted=interrupted,
        breaker_tripped=breaker_tripped,
    )
    job.total_items = counts["total_items"]
    job.completed_items = counts["completed_items"]
    job.failed_items = counts["failed_items"]
    job.skipped_items = counts["skipped_items"]
    job.cancelled_items = counts["cancelled_items"]
    job.status = rollup_status
    job.updated_at = utc_now()
    session.add(job)
    return job


class QueueService:
    """Supervised SQLite-backed batch queue with circuit breaker and two-stage stop."""

    def __init__(
        self,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        ai_client_factory: Callable[[PipelineConfig], AsyncAiClient] | None = None,
        exiftool_worker_factory: Callable[[str | None], ExifToolWorker] | None = None,
        consecutive_failure_threshold: int = 3,
        max_auto_retries: int = 1,
        sleep_fn: Callable[[float, asyncio.Event | None], Any] | None = None,
    ) -> None:
        self._transport = transport
        self._ai_client_factory = ai_client_factory
        self._exiftool_worker_factory = exiftool_worker_factory
        self._consecutive_failure_threshold = max(1, int(consecutive_failure_threshold))
        self._max_auto_retries = max(0, int(max_auto_retries))
        self._sleep_fn = sleep_fn
        self._active_runtime: _ActiveJobRuntime | None = None
        self._state_lock = threading.Lock()

    @property
    def active_job_id(self) -> int | None:
        with self._state_lock:
            if self._active_runtime is None:
                return None
            task = self._active_runtime.runner_task
            if task is not None and task.done():
                return None
            return self._active_runtime.job_id

    @property
    def is_running(self) -> bool:
        return self.active_job_id is not None

    def _build_ai_client(self, config: PipelineConfig) -> AsyncAiClient:
        if self._ai_client_factory is not None:
            return self._ai_client_factory(config)
        return AsyncAiClient(
            provider=config.provider,
            model=config.model,
            base_url=config.custom_base_url,
            api_keys=config.api_keys,
            timeout=config.ai_timeout_seconds,
            transport=self._transport,
            sleep_fn=self._sleep_fn,
        )

    def _assert_no_active_job(self) -> None:
        active_id = self.active_job_id
        if active_id is not None:
            raise JobConflictError(
                f"Another batch job (#{active_id}) is already running.",
                code="JOB_ALREADY_RUNNING",
            )
        with Session(get_engine()) as session:
            running_db = session.exec(
                select(Job).where(Job.status.in_((JobStatus.RUNNING, JobStatus.STOPPING)))
            ).first()
            if running_db is not None:
                raise JobConflictError(
                    f"Another batch job (#{running_db.id}) is currently marked {running_db.status}.",
                    code="JOB_ALREADY_RUNNING",
                )

    def create_job(
        self,
        input_dir: str = "",
        output_dir: str = "",
        *,
        settings_override: dict[str, Any] | None = None,
        label: str | None = None,
        recursive: bool = False,
        file_paths: Sequence[Path | str] | None = None,
        source_paths: Sequence[Path | str] | None = None,
    ) -> Job:
        """Create a persisted ``Job`` and ``JobItem`` rows without starting AI dispatch."""
        in_str = str(input_dir or "").strip()
        out_str = str(output_dir or "").strip()
        cleaned_sources = [
            str(p or "").strip()
            for p in (source_paths or [])
            if str(p or "").strip()
        ]
        if not in_str and not cleaned_sources and not file_paths:
            raise JobValidationError("Input directory or source paths are required.", code="INPUT_DIR_EMPTY")

        writable, write_err = probe_dir_writable(out_str)
        if not writable:
            raise JobValidationError(write_err or "Output directory is not writable.", code="OUTPUT_NOT_WRITABLE")

        if file_paths is not None:
            discovered = [Path(p) for p in file_paths if Path(p).is_file()]
            persisted_sources = cleaned_sources or ([str(Path(in_str))] if in_str else [str(p) for p in discovered])
        elif cleaned_sources:
            discovered, _inventory, _warnings, src_errors = discover_media_from_sources(
                cleaned_sources,
                recursive=recursive,
            )
            if not discovered:
                err_msg = src_errors[0] if src_errors else (
                    f"No supported media files ({', '.join(sorted(SUPPORTED_MEDIA_EXTENSIONS))}) found in selected sources."
                )
                raise JobValidationError(err_msg, code="NO_MEDIA_FILES")
            persisted_sources = cleaned_sources
        else:
            discovered, _inventory = discover_media_files(in_str, recursive=recursive)
            persisted_sources = [str(Path(in_str))]

        if not discovered:
            raise JobValidationError(
                f"No supported media files ({', '.join(sorted(SUPPORTED_MEDIA_EXTENSIONS))}) found in '{in_str or 'sources'}'.",
                code="NO_MEDIA_FILES",
            )

        effective_in_dir = in_str
        if not effective_in_dir and persisted_sources:
            first_src = Path(persisted_sources[0])
            effective_in_dir = str(first_src.parent if first_src.is_file() else first_src)

        with Session(get_engine()) as session:
            base_settings = load_merged_settings(session, decrypt=True)
            merged_settings = deepcopy(base_settings)
            if settings_override:
                for key, val in settings_override.items():
                    if val is not None and key in AppSettingsSchema.model_fields:
                        merged_settings[key] = val
                sync_custom_bounds_override(merged_settings, settings_override)

            validated_settings = AppSettingsSchema.model_validate(
                {**merged_settings, "input_dir": effective_in_dir, "output_dir": out_str}
            ).model_dump()
            # Never store plaintext or reversible API keys in Job.settings_snapshot_json.
            redacted_snapshot = mask_settings_secrets(validated_settings)
            cfg = build_pipeline_config(
                validated_settings,
                input_dir=effective_in_dir,
                output_dir=out_str,
            )

            job_uid = uuid.uuid4().hex
            if label and label.strip():
                job_label = label.strip()
            elif in_str:
                job_label = Path(in_str).name or "batch"
            elif len(persisted_sources) == 1:
                job_label = Path(persisted_sources[0]).name or "batch"
            else:
                job_label = f"multi-source ({len(discovered)} files)"
            job = Job(
                job_uid=job_uid,
                label=job_label,
                input_dir=str(Path(effective_in_dir)) if effective_in_dir else "",
                source_paths_json=json.dumps(persisted_sources),
                output_dir=str(Path(out_str)),
                provider=cfg.provider,
                model=cfg.model,
                status=JobStatus.PENDING,
                total_items=len(discovered),
                settings_snapshot_json=json.dumps(redacted_snapshot),
            )
            session.add(job)
            session.commit()
            session.refresh(job)
            assert job.id is not None

            for asset_path in discovered:
                media_type = classify_media_type(asset_path)
                try:
                    staged_size = int(asset_path.stat().st_size) if asset_path.is_file() else 0
                except OSError:
                    staged_size = 0
                session.add(
                    JobItem(
                        job_id=job.id,
                        source_path=str(asset_path),
                        filename=asset_path.name,
                        extension=asset_path.suffix.lower(),
                        media_type=media_type,
                        size_bytes=staged_size,
                        status=ItemStatus.PENDING,
                    )
                )
            session.commit()
            session.refresh(job)
            return job

    def start_job(
        self,
        job_id: int,
        *,
        settings_override: dict[str, Any] | None = None,
    ) -> asyncio.Task[Job]:
        """Schedule ``run_job(job_id)`` on the active event loop under the single-job lock."""
        with LIFECYCLE_LOCK:
            with self._state_lock:
                if self._active_runtime is not None:
                    task = self._active_runtime.runner_task
                    if task is None or not task.done():
                        raise JobConflictError(
                            f"Another batch job (#{self._active_runtime.job_id}) is already running.",
                            code="JOB_ALREADY_RUNNING",
                        )

            with Session(get_engine()) as session:
                job = session.get(Job, job_id)
                if job is None:
                    raise JobNotFoundError(job_id)
                if job.status in (JobStatus.RUNNING, JobStatus.STOPPING):
                    raise JobConflictError(
                        f"Job #{job_id} is already {job.status}.",
                        code="JOB_ALREADY_RUNNING",
                    )
                runtime = _ActiveJobRuntime(
                    job_id=job_id,
                    job_uid=job.job_uid,
                    label=job.label,
                    settings_override=dict(settings_override) if settings_override else None,
                )

            with self._state_lock:
                if self._active_runtime is not None:
                    task = self._active_runtime.runner_task
                    if task is None or not task.done():
                        raise JobConflictError(
                            f"Another batch job (#{self._active_runtime.job_id}) is already running.",
                            code="JOB_ALREADY_RUNNING",
                        )
                self._active_runtime = runtime
                task = asyncio.create_task(self.run_job(job_id, _runtime=runtime))
                runtime.runner_task = task
                task.add_done_callback(
                    lambda finished_task, rt=runtime: self._on_runner_task_done(finished_task, rt)
                )
                return task

    @staticmethod
    async def _cancel_and_drain_workers(worker_tasks: list[asyncio.Task[Any]]) -> None:
        pending = [task for task in worker_tasks if not task.done()]
        if not pending:
            return
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)

    def _persist_abnormal_job_termination(
        self,
        job_id: int,
        job_uid: str,
        job_label: str,
        *,
        interrupted: bool,
        error_code: str,
        error_message: str,
        cancel_pending_items: bool = True,
        only_if_active_in_db: bool = False,
    ) -> Job | None:
        safe_error = (
            redact_secrets(error_message).strip()[:500]
            or ("Job execution was interrupted." if interrupted else "Unexpected batch error.")
        )
        try:
            with Session(get_engine()) as session:
                job = session.get(Job, job_id)
                if job is None:
                    return None
                if only_if_active_in_db and job.status not in (
                    JobStatus.RUNNING,
                    JobStatus.STOPPING,
                ):
                    return job

                now = utc_now()
                updated_items: list[JobItem] = []

                running_items = session.exec(
                    select(JobItem).where(
                        JobItem.job_id == job_id,
                        JobItem.status == ItemStatus.RUNNING,
                    )
                ).all()
                for item in running_items:
                    item.status = ItemStatus.FAILED
                    item.error_code = error_code
                    item.error_message = safe_error
                    item.finished_at = item.finished_at or now
                    item.updated_at = now
                    session.add(item)
                    updated_items.append(item)

                if cancel_pending_items and not interrupted:
                    pending_items = session.exec(
                        select(JobItem).where(
                            JobItem.job_id == job_id,
                            JobItem.status == ItemStatus.PENDING,
                        )
                    ).all()
                    for item in pending_items:
                        item.status = ItemStatus.CANCELLED
                        item.error_code = "JOB_CRASHED"
                        item.error_message = safe_error
                        item.finished_at = item.finished_at or now
                        item.updated_at = now
                        session.add(item)
                        updated_items.append(item)

                session.flush()
                job_final = recompute_job_rollup(
                    session,
                    job_id,
                    active=False,
                    stopping=False,
                    stopped=False,
                    interrupted=interrupted,
                    breaker_tripped=(not interrupted),
                )
                if job_final is None:
                    return None
                job_final.status = JobStatus.INTERRUPTED if interrupted else JobStatus.FAILED
                job_final.error_message = job_final.error_message or safe_error
                job_final.finished_at = job_final.finished_at or now
                job_final.updated_at = now
                session.add(job_final)
                session.commit()
                session.refresh(job_final)

                for item in updated_items:
                    session.refresh(item)
                    self._emit_item_update(job_uid, item)

                self._emit_job_progress(job_final)
                emit_job_event(
                    "jobs",
                    {
                        "type": "job_finished",
                        "job_id": job_id,
                        "job_uid": job_uid,
                        "status": job_final.status.value,
                        "completed_items": job_final.completed_items,
                        "failed_items": job_final.failed_items,
                        "skipped_items": job_final.skipped_items,
                        "cancelled_items": job_final.cancelled_items,
                        "error_message": job_final.error_message,
                        "timestamp": format_utc_iso(now),
                    },
                )
                emit_log(
                    job_uid,
                    (
                        f"Job #{job_id} interrupted: {safe_error}"
                        if interrupted
                        else f"Job #{job_id} aborted unexpectedly: {safe_error}"
                    ),
                    level="WARNING" if interrupted else "ERROR",
                    label=job_label,
                    db_job_id=job_id,
                )
                return job_final
        except Exception as db_exc:
            emit_raw_debug_log(
                f"job:{job_id}",
                f"Failed to persist abnormal termination for job #{job_id}: {db_exc}",
                level="ERROR",
            )
            return None

    def _on_runner_task_done(
        self,
        task: asyncio.Task[Job],
        runtime: _ActiveJobRuntime,
    ) -> None:
        with self._state_lock:
            if self._active_runtime is runtime:
                self._active_runtime = None

        if task.cancelled():
            emit_raw_debug_log(
                f"job:{runtime.job_id}",
                f"Background runner task cancelled for job #{runtime.job_id}.",
                level="WARNING",
            )
            self._persist_abnormal_job_termination(
                runtime.job_id,
                runtime.job_uid,
                runtime.label,
                interrupted=True,
                error_code="INTERRUPTED",
                error_message="Job runner task was cancelled.",
                cancel_pending_items=False,
                only_if_active_in_db=True,
            )
            return

        exc = task.exception()
        if exc is not None:
            safe_exc = redact_secrets(f"{type(exc).__name__}: {exc}")
            emit_raw_debug_log(
                f"job:{runtime.job_id}",
                f"Background runner task failed for job #{runtime.job_id}: {safe_exc}",
                level="ERROR",
            )
            is_interrupted = not isinstance(exc, Exception)
            self._persist_abnormal_job_termination(
                runtime.job_id,
                runtime.job_uid,
                runtime.label,
                interrupted=is_interrupted,
                error_code="INTERRUPTED" if is_interrupted else "UNEXPECTED_JOB_ERROR",
                error_message=(
                    "Job execution was interrupted."
                    if is_interrupted
                    else f"Unexpected batch error ({safe_exc})"
                ),
                cancel_pending_items=not is_interrupted,
                only_if_active_in_db=True,
            )

    def _load_effective_config(
        self,
        job: Job,
        *,
        settings_override: dict[str, Any] | None = None,
    ) -> PipelineConfig:
        try:
            snapshot = json.loads(job.settings_snapshot_json or "{}")
            if not isinstance(snapshot, dict):
                snapshot = {}
        except (ValueError, TypeError):
            snapshot = {}

        with Session(get_engine()) as session:
            live_decrypted = load_merged_settings(session, decrypt=True)

        merged = deepcopy(live_decrypted)
        for key, val in snapshot.items():
            # Keep live decrypted secrets rather than masked placeholders from snapshot.
            if key == "api_keys_by_provider":
                continue
            merged[key] = val

        if job.provider:
            merged["provider"] = job.provider
        if job.model:
            merged["model"] = job.model

        if settings_override:
            prev_provider = str(merged.get("provider") or "").strip().lower()
            override_provider = settings_override.get("provider")
            provider_changed = (
                override_provider is not None
                and str(override_provider).strip().lower() != prev_provider
            )
            for key, val in settings_override.items():
                if val is not None:
                    merged[key] = val
            if provider_changed and settings_override.get("model") is None:
                merged["model"] = ""
            sync_custom_bounds_override(merged, settings_override)

        return build_pipeline_config(
            merged,
            input_dir=job.input_dir,
            output_dir=job.output_dir,
        )

    def _emit_job_progress(self, job: Job) -> None:
        done = job.completed_items + job.failed_items + job.skipped_items + job.cancelled_items
        pct = round((done / job.total_items) * 100.0, 1) if job.total_items > 0 else 100.0
        emit_job_event(
            "jobs",
            {
                "type": "job_progress",
                "job_id": job.id,
                "job_uid": job.job_uid,
                "status": job.status.value,
                "total_items": job.total_items,
                "completed_items": job.completed_items,
                "failed_items": job.failed_items,
                "skipped_items": job.skipped_items,
                "cancelled_items": job.cancelled_items,
                "progress_pct": pct,
                "timestamp": format_utc_iso(utc_now()),
            },
        )

    def _emit_item_update(
        self,
        job_uid: str,
        item: JobItem,
        *,
        pipeline_step: str | None = None,
    ) -> None:
        emit_job_event(
            "jobs",
            {
                "type": "item_update",
                "job_id": item.job_id,
                "job_uid": job_uid,
                "item_id": item.id,
                "filename": item.filename,
                "output_path": item.output_path,
                "media_type": item.media_type,
                "size_bytes": int(getattr(item, "size_bytes", 0) or 0),
                "status": item.status.value,
                "pipeline_step": pipeline_step,
                "exif_status": item.exif_status,
                "retry_count": item.retry_count,
                "error_code": item.error_code,
                "error_message": item.error_message,
                "title": item.title,
                "adobe_category_id": item.adobe_category_id,
                "shutterstock_category": item.shutterstock_category,
                "platform_meta": _decode_platform_meta_json(getattr(item, "platform_meta_json", "{}")),
                "timestamp": format_utc_iso(utc_now()),
            },
        )

    def _preflight_runtime_config(self, config: PipelineConfig) -> tuple[bool, str | None, str | None]:
        try:
            resolved_base = resolve_provider_base_url(config.provider, config.custom_base_url)
            validate_ai_base_url(resolved_base, resolve_dns=False)
        except AiClientError as exc:
            return False, exc.code, str(exc)
        except ValueError as exc:
            return False, "SSRF_BLOCKED", str(exc)

        if not config.model:
            return (
                False,
                "MODEL_SELECTION_REQUIRED",
                "Model selection is required. Fetch and select a model in Workspace -> AI Engine.",
            )

        if any(is_encrypted_secret_token(k) for k in config.api_keys):
            return (
                False,
                "SAFE_STORAGE_UNAVAILABLE",
                "OS safeStorage encryption is unavailable; stored API keys could not be decrypted. Restart the app or re-enter your API keys in Workspace -> AI Engine.",
            )

        if not config.api_keys and not is_allowed_local_llm_url(resolved_base):
            return (
                False,
                "API_KEY_MISSING",
                f"API key is required for provider: {config.provider}",
            )

        if config.editorial_content and (
            not str(config.editorial_location or "").strip()
            or not str(config.editorial_date or "").strip()
        ):
            return (
                False,
                "EDITORIAL_METADATA_REQUIRED",
                "Editorial Content requires both City, State / Country and Editorial Date.",
            )

        writable, write_err = probe_dir_writable(config.output_dir)
        if not writable:
            return False, "OUTPUT_NOT_WRITABLE", write_err

        return True, None, None

    async def _sleep_interruptible(
        self,
        delay_seconds: float,
        stop_event: asyncio.Event,
    ) -> None:
        if delay_seconds <= 0 or stop_event.is_set():
            return
        if self._sleep_fn is not None:
            res = self._sleep_fn(delay_seconds, stop_event)
            if asyncio.iscoroutine(res):
                await res
            return
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop_event.wait(), timeout=delay_seconds)

    async def run_job(
        self,
        job_id: int,
        *,
        settings_override: dict[str, Any] | None = None,
        _runtime: _ActiveJobRuntime | None = None,
    ) -> Job:
        """Execute pending items of ``job_id`` with worker concurrency, breaker, and CSV export."""
        runtime = _runtime
        if runtime is None:
            with self._state_lock:
                if self._active_runtime is not None and self._active_runtime.job_id != job_id:
                    task = self._active_runtime.runner_task
                    if task is not None and not task.done():
                        raise JobConflictError(
                            f"Another batch job (#{self._active_runtime.job_id}) is already running.",
                            code="JOB_ALREADY_RUNNING",
                        )

        if runtime is None:
            with Session(get_engine()) as session:
                job = session.get(Job, job_id)
                if job is None:
                    raise JobNotFoundError(job_id)
                runtime = _ActiveJobRuntime(
                    job_id=job_id,
                    job_uid=job.job_uid,
                    label=job.label,
                    settings_override=dict(settings_override) if settings_override else None,
                    runner_task=asyncio.current_task(),
                )
                with self._state_lock:
                    self._active_runtime = runtime
        elif settings_override:
            runtime.settings_override = dict(settings_override)

        ai_client: Any = None
        exif_worker: ExifToolWorker | None = None
        workers: list[asyncio.Task[None]] = []
        job_uid = runtime.job_uid
        job_label = runtime.label
        finished_emitted = False
        try:
            with Session(get_engine()) as session:
                job = session.get(Job, job_id)
                if job is None:
                    raise JobNotFoundError(job_id)

                effective_override = runtime.settings_override
                config = self._load_effective_config(job, settings_override=effective_override)

                job.status = JobStatus.RUNNING
                if config.provider and job.provider != config.provider:
                    job.provider = config.provider
                if job.model != config.model:
                    job.model = config.model
                job.started_at = job.started_at or utc_now()
                job.finished_at = None
                job.error_message = None
                job.updated_at = utc_now()
                session.add(job)
                session.commit()
                session.refresh(job)

                pending_rows = session.exec(
                    select(JobItem)
                    .where(JobItem.job_id == job_id, JobItem.status == ItemStatus.PENDING)
                    .order_by(JobItem.id)
                ).all()
                target_item_ids = [row.id for row in pending_rows if row.id is not None]
                job_uid = job.job_uid
                job_label = job.label

            emit_job_event(
                "jobs",
                {
                    "type": "job_started",
                    "job_id": job_id,
                    "job_uid": job_uid,
                    "label": job_label,
                    "total_items": len(target_item_ids),
                    "provider": config.provider,
                    "model": config.model,
                    "timestamp": format_utc_iso(utc_now()),
                },
            )
            emit_log(
                job_uid,
                f"Started job #{job_id} ({job_label}) with {len(target_item_ids)} pending item(s) using {config.provider} / {config.model or '(none)'}",
                level="INFO",
                label=job_label,
                db_job_id=job_id,
            )

            preflight_ok, pre_code, pre_msg = self._preflight_runtime_config(config)
            if not preflight_ok:
                runtime.breaker_tripped = True
                runtime.breaker_reason = f"Fatal Stop: {pre_msg}"
                emit_log(
                    job_uid,
                    f"Preflight failed ({pre_code}): {pre_msg}",
                    level="ERROR",
                    label=job_label,
                    db_job_id=job_id,
                )
                emit_job_event(
                    "jobs",
                    {
                        "type": "circuit_breaker",
                        "job_id": job_id,
                        "job_uid": job_uid,
                        "fatal": True,
                        "error_code": pre_code,
                        "http_status": None,
                        "reason": runtime.breaker_reason,
                        "consecutive_failures": 0,
                        "timestamp": format_utc_iso(utc_now()),
                    },
                )
                with Session(get_engine()) as session:
                    now = utc_now()
                    for idx_pos, item_id in enumerate(target_item_ids):
                        item = session.get(JobItem, item_id)
                        if item is None:
                            continue
                        item.status = ItemStatus.FAILED if idx_pos == 0 else ItemStatus.CANCELLED
                        item.error_code = pre_code if idx_pos == 0 else "CIRCUIT_BREAKER_OPEN"
                        item.error_message = pre_msg if idx_pos == 0 else runtime.breaker_reason
                        item.finished_at = now
                        item.updated_at = now
                        session.add(item)
                    job_obj = recompute_job_rollup(session, job_id, breaker_tripped=True)
                    if job_obj is not None:
                        job_obj.status = JobStatus.FAILED
                        job_obj.error_message = runtime.breaker_reason
                        job_obj.finished_at = now
                        session.add(job_obj)
                    session.commit()
                    if job_obj is not None:
                        session.refresh(job_obj)
                        self._emit_job_progress(job_obj)
                        emit_job_event(
                            "jobs",
                            {
                                "type": "job_finished",
                                "job_id": job_id,
                                "job_uid": job_uid,
                                "status": job_obj.status.value,
                                "error_message": job_obj.error_message,
                                "timestamp": format_utc_iso(now),
                            },
                        )
                        finished_emitted = True
                        return job_obj
                raise JobNotFoundError(job_id)

            ai_client = self._build_ai_client(config)
            if hasattr(ai_client, "__aenter__"):
                await ai_client.__aenter__()
            if ai_client.on_retry is None:
                ai_client.on_retry = lambda msg: emit_log(
                    job_uid,
                    msg,
                    level="WARNING",
                    label=job_label,
                    db_job_id=job_id,
                )
            if config.embedding_enabled:
                resolved_exif = (config.exiftool_path or get_tool_path("exiftool") or "").strip()
                if resolved_exif:
                    exif_worker = (
                        self._exiftool_worker_factory(resolved_exif)
                        if self._exiftool_worker_factory is not None
                        else ExifToolWorker(exiftool_path=resolved_exif)
                    )
                    runtime.exif_worker = exif_worker

            reserved_paths: set[Path] = set()
            path_lock = threading.Lock()
            breaker_lock = asyncio.Lock()
            work_queue: asyncio.Queue[int] = asyncio.Queue()
            local_retries: dict[int, int] = {}
            inflight_cancelled_count = 0

            for iid in target_item_ids:
                work_queue.put_nowait(iid)

            with job_temp_dir(job_uid) as work_dir:

                async def _process_item_id(item_id: int, worker_slot: int) -> None:
                    with Session(get_engine()) as session:
                        item = session.get(JobItem, item_id)
                        if item is None or item.status != ItemStatus.PENDING:
                            return
                        item.status = ItemStatus.RUNNING
                        item.started_at = item.started_at or utc_now()
                        item.updated_at = utc_now()
                        session.add(item)
                        session.commit()
                        session.refresh(item)
                        source_path = Path(item.source_path)
                        filename = item.filename
                        item_output_path = item.output_path
                        item_media_type = item.media_type
                        item_size_bytes = int(getattr(item, "size_bytes", 0) or 0)
                        item_exif_status = item.exif_status
                        item_retry_count = item.retry_count
                        item_title = item.title
                        item_adobe_cat = item.adobe_category_id
                        item_ss_cat = item.shutterstock_category
                        self._emit_item_update(job_uid, item, pipeline_step=None)

                    def _handle_step(step_name: str) -> None:
                        emit_job_event(
                            "jobs",
                            {
                                "type": "item_update",
                                "job_id": job_id,
                                "job_uid": job_uid,
                                "item_id": item_id,
                                "filename": filename,
                                "output_path": item_output_path,
                                "media_type": item_media_type,
                                "size_bytes": item_size_bytes,
                                "status": ItemStatus.RUNNING.value,
                                "pipeline_step": step_name,
                                "exif_status": item_exif_status,
                                "retry_count": item_retry_count,
                                "error_code": None,
                                "error_message": None,
                                "title": item_title,
                                "adobe_category_id": item_adobe_cat,
                                "shutterstock_category": item_ss_cat,
                                "timestamp": format_utc_iso(utc_now()),
                            },
                        )

                    asset_task = asyncio.create_task(
                        process_single_asset(
                            source_path,
                            config=config,
                            ai_client=ai_client,
                            job_work_dir=work_dir,
                            force_cancel_event=runtime.force_cancel_event,
                            exif_worker=exif_worker,
                            reserved_paths=reserved_paths,
                            path_lock=path_lock,
                            request_index=worker_slot + item_id,
                            on_step=_handle_step,
                        )
                    )
                    force_wait_task = asyncio.create_task(runtime.force_cancel_event.wait())
                    try:
                        done, _ = await asyncio.wait(
                            {asset_task, force_wait_task},
                            return_when=asyncio.FIRST_COMPLETED,
                        )
                        if asset_task in done:
                            result = await asset_task
                        else:
                            # Give cooperative subprocess cleanup a short grace window, then force cancel.
                            with contextlib.suppress(TimeoutError):
                                await asyncio.wait_for(asyncio.shield(asset_task), timeout=0.25)
                            if asset_task.done():
                                result = await asset_task
                            else:
                                asset_task.cancel()
                                with contextlib.suppress(asyncio.CancelledError, Exception):
                                    await asset_task
                                cancel_code = (
                                    "CIRCUIT_BREAKER_OPEN"
                                    if runtime.breaker_tripped
                                    else "FORCE_STOPPED"
                                )
                                cancel_msg = (
                                    runtime.breaker_reason
                                    if runtime.breaker_tripped
                                    else "Cancelled by Force Stop."
                                )
                                result = PipelineItemResult(
                                    status=ItemStatus.CANCELLED,
                                    error_code=cancel_code,
                                    error_message=cancel_msg,
                                )
                    finally:
                        if not asset_task.done():
                            asset_task.cancel()
                            with contextlib.suppress(asyncio.CancelledError, Exception):
                                await asset_task
                        if not force_wait_task.done():
                            force_wait_task.cancel()
                            with contextlib.suppress(asyncio.CancelledError):
                                await force_wait_task

                    if (
                        result.status == ItemStatus.FAILED
                        and not result.is_fatal
                        and not result.is_item_fatal
                    ):
                        attempts_used = local_retries.get(item_id, 0)
                        can_auto_retry = (
                            config.auto_retry
                            and attempts_used < self._max_auto_retries
                            and not runtime.graceful_stop_event.is_set()
                            and not runtime.force_cancel_event.is_set()
                            and not runtime.breaker_tripped
                        )
                        if can_auto_retry:
                            local_retries[item_id] = attempts_used + 1
                            with Session(get_engine()) as session:
                                item = session.get(JobItem, item_id)
                                if item is not None:
                                    item.status = ItemStatus.PENDING
                                    item.retry_count += 1
                                    item.error_code = result.error_code
                                    item.error_message = result.error_message
                                    item.updated_at = utc_now()
                                    session.add(item)
                                    session.commit()
                                    session.refresh(item)
                                    self._emit_item_update(job_uid, item)
                            emit_log(
                                job_uid,
                                f"Retrying '{filename}' automatically after {result.error_code} (retry #{local_retries[item_id]})",
                                level="WARNING",
                                label=job_label,
                                db_job_id=job_id,
                            )
                            work_queue.put_nowait(item_id)
                            return

                    # Check circuit breaker state and persist final item outcome.
                    trip_payload: dict[str, Any] | None = None
                    if result.status == ItemStatus.COMPLETED:
                        async with breaker_lock:
                            runtime.consecutive_failures = 0
                    elif result.status == ItemStatus.FAILED and (
                        result.is_fatal or not result.is_item_fatal
                    ):
                        async with breaker_lock:
                            runtime.consecutive_failures += 1
                            should_trip = (
                                result.is_fatal
                                or runtime.consecutive_failures >= self._consecutive_failure_threshold
                            )
                            if should_trip and not runtime.breaker_tripped:
                                runtime.breaker_tripped = True
                                status_tag = (
                                    f" ({result.http_status})"
                                    if result.http_status is not None
                                    else ""
                                )
                                runtime.breaker_reason = (
                                    f"Fatal Stop{status_tag}: {result.error_message}"
                                    if result.is_fatal
                                    else f"Circuit Breaker{status_tag}: Stopped after {runtime.consecutive_failures} consecutive failures."
                                )
                                runtime.graceful_stop_event.set()
                                runtime.force_cancel_event.set()
                                trip_payload = {
                                    "type": "circuit_breaker",
                                    "job_id": job_id,
                                    "job_uid": job_uid,
                                    "fatal": result.is_fatal,
                                    "error_code": result.error_code,
                                    "http_status": result.http_status,
                                    "reason": runtime.breaker_reason,
                                    "consecutive_failures": runtime.consecutive_failures,
                                    "timestamp": format_utc_iso(utc_now()),
                                }

                    with Session(get_engine()) as session:
                        item = session.get(JobItem, item_id)
                        if item is not None:
                            now = utc_now()
                            item.status = result.status
                            item.output_path = result.output_path
                            if result.size_bytes > 0:
                                item.size_bytes = result.size_bytes
                            item.title = result.title
                            item.description = result.description
                            item.keywords_json = json.dumps(list(result.keywords))
                            item.adobe_category_id = result.adobe_category_id
                            item.shutterstock_category = result.shutterstock_category
                            if result.platform_meta:
                                existing_meta = _decode_platform_meta_json(
                                    getattr(item, "platform_meta_json", "{}")
                                )
                                existing_meta.update(result.platform_meta)
                                item.platform_meta_json = json.dumps(existing_meta)
                            item.exif_status = result.exif_status
                            item.error_code = result.error_code
                            item.error_message = result.error_message
                            item.finished_at = now
                            item.updated_at = now
                            session.add(item)
                            job_row = recompute_job_rollup(
                                session,
                                job_id,
                                active=True,
                                stopping=(runtime.stop_mode is not None and not runtime.breaker_tripped),
                                stopped=False,
                                breaker_tripped=runtime.breaker_tripped,
                            )
                            session.commit()
                            session.refresh(item)
                            self._emit_item_update(job_uid, item)
                            if job_row is not None:
                                session.refresh(job_row)
                                self._emit_job_progress(job_row)

                    if result.status == ItemStatus.COMPLETED:
                        exif_note = _humanize_exif_status(
                            result.exif_status,
                            result.exif_error_category,
                        )
                        if result.error_message:
                            emit_log(
                                job_uid,
                                f"Completed '{filename}' with EXIF warning ({exif_note}): {result.error_message}",
                                level="WARNING",
                                label=job_label,
                                db_job_id=job_id,
                            )
                        elif (
                            str(result.exif_status or "").startswith("skipped_")
                            or result.exif_status == "no_metadata"
                        ):
                            emit_log(
                                job_uid,
                                f"Completed '{filename}' (metadata saved; {exif_note}).",
                                level="SUCCESS",
                                label=job_label,
                                db_job_id=job_id,
                            )
                        else:
                            emit_log(
                                job_uid,
                                f"Completed '{filename}' (metadata + EXIF embedded).",
                                level="SUCCESS",
                                label=job_label,
                                db_job_id=job_id,
                            )
                    elif result.status == ItemStatus.FAILED:
                        emit_log(
                            job_uid,
                            f"Failed '{filename}' [{result.error_code}]: {result.error_message}",
                            level="ERROR",
                            label=job_label,
                            db_job_id=job_id,
                        )
                    elif result.status == ItemStatus.CANCELLED:
                        nonlocal inflight_cancelled_count
                        inflight_cancelled_count += 1
                        emit_raw_debug_log(
                            f"job:{job_id}",
                            f"Cancelled in-flight item '{filename}' ({result.error_code}): {result.error_message}",
                            level="WARNING",
                        )

                    if trip_payload is not None:
                        emit_log(
                            job_uid,
                            runtime.breaker_reason,
                            level="ERROR",
                            label=job_label,
                            db_job_id=job_id,
                        )
                        emit_job_event("jobs", trip_payload)

                async def _worker_loop(worker_slot: int) -> None:
                    while True:
                        if (
                            runtime.graceful_stop_event.is_set()
                            or runtime.force_cancel_event.is_set()
                            or runtime.breaker_tripped
                        ):
                            return
                        try:
                            item_id = work_queue.get_nowait()
                        except asyncio.QueueEmpty:
                            return

                        try:
                            await _process_item_id(item_id, worker_slot)
                        finally:
                            work_queue.task_done()

                        if (
                            config.delay_seconds > 0.0
                            and not work_queue.empty()
                            and not runtime.graceful_stop_event.is_set()
                            and not runtime.force_cancel_event.is_set()
                            and not runtime.breaker_tripped
                        ):
                            await self._sleep_interruptible(
                                config.delay_seconds,
                                runtime.graceful_stop_event,
                            )

                worker_count = max(1, min(config.workers, len(target_item_ids) or 1))
                workers = [asyncio.create_task(_worker_loop(slot)) for slot in range(worker_count)]
                try:
                    await asyncio.gather(*workers)
                except BaseException:
                    runtime.graceful_stop_event.set()
                    runtime.force_cancel_event.set()
                    await self._cancel_and_drain_workers(workers)
                    raise

            # Mark any untouched PENDING items from this run as CANCELLED when stopped or breaker-tripped.
            cancelled_reason_code = (
                "CIRCUIT_BREAKER_OPEN"
                if runtime.breaker_tripped
                else ("FORCE_STOPPED" if runtime.stop_mode == "force" else "STOPPED_BY_USER")
            )
            cancelled_reason_msg = (
                runtime.breaker_reason
                if runtime.breaker_tripped
                else (
                    "Cancelled by Force Stop."
                    if runtime.stop_mode == "force"
                    else "Cancelled by Graceful Stop before execution."
                )
            )
            if target_item_ids:
                with Session(get_engine()) as session:
                    now = utc_now()
                    remaining_items = session.exec(
                        select(JobItem).where(
                            JobItem.job_id == job_id,
                            JobItem.id.in_(target_item_ids),
                            JobItem.status.in_((ItemStatus.PENDING, ItemStatus.RUNNING)),
                        )
                    ).all()
                    for rem in remaining_items:
                        rem.status = ItemStatus.CANCELLED
                        rem.error_code = cancelled_reason_code
                        rem.error_message = cancelled_reason_msg
                        rem.finished_at = now
                        rem.updated_at = now
                        session.add(rem)
                    if remaining_items:
                        session.commit()
                        for rem in remaining_items:
                            session.refresh(rem)
                            self._emit_item_update(job_uid, rem)
                            emit_raw_debug_log(
                                f"job:{job_id}",
                                f"Cancelled queued item '{rem.filename}' ({cancelled_reason_code}): {cancelled_reason_msg}",
                                level="WARNING",
                            )
                total_cancelled = inflight_cancelled_count + len(remaining_items)
                if total_cancelled > 0:
                    emit_log(
                        job_uid,
                        f"Cancelled {total_cancelled} pending/in-flight item(s) for job #{job_id} ({cancelled_reason_code}).",
                        level="WARNING",
                        label=job_label,
                        db_job_id=job_id,
                    )

            # Export CSVs from SQLite completed items when auto-export is enabled and at least one item completed.
            csv_result: CsvExportResult | None = None
            completed_count = 0
            with Session(get_engine()) as session:
                completed_count = len(
                    session.exec(
                        select(JobItem).where(
                            JobItem.job_id == job_id,
                            JobItem.status == ItemStatus.COMPLETED,
                        )
                    ).all()
                )
                if completed_count > 0 and config.auto_export_csv and config.csv_export_platforms:
                    csv_output_dir = resolve_csv_output_dir(config.output_dir)
                    csv_result = export_job_csvs(
                        session,
                        job_id,
                        csv_output_dir,
                        platforms=config.csv_export_platforms,
                        auto_category=config.auto_category,
                        max_keywords=config.keyword_count,
                        country_123rf=config.country_123rf,
                        raise_on_error=False,
                    )
                    if csv_result.exported_files:
                        job_for_csv = session.get(Job, job_id)
                        if job_for_csv is not None:
                            mark_job_csvs_exported(
                                job_for_csv,
                                list(csv_result.exported_files.keys()),
                                format_utc_iso(utc_now()),
                            )
                            session.add(job_for_csv)
                            session.commit()
                elif completed_count > 0 and config.auto_export_csv and not config.csv_export_platforms:
                    csv_output_dir = resolve_csv_output_dir(config.output_dir)
                    emit_log(
                        job_uid,
                        "Auto-export CSV is enabled but 0 platforms are selected; skipped automatic CSV generation.",
                        level="WARNING",
                        label=job_label,
                        db_job_id=job_id,
                    )
                    emit_job_event(
                        "jobs",
                        {
                            "type": "csv_export",
                            "job_id": job_id,
                            "job_uid": job_uid,
                            "ok": True,
                            "skipped": True,
                            "reason": "NO_PLATFORMS_SELECTED",
                            "output_dir": str(csv_output_dir),
                            "failed_platforms": [],
                            "exported_files": {},
                            "errors": {},
                            "timestamp": format_utc_iso(utc_now()),
                        },
                    )
                elif completed_count > 0 and not config.auto_export_csv:
                    emit_log(
                        job_uid,
                        "Auto-export CSV is disabled; skipped automatic CSV generation after batch completion.",
                        level="INFO",
                        label=job_label,
                        db_job_id=job_id,
                    )

            if csv_result is not None:
                export_event = {
                    "type": "csv_export",
                    "job_id": job_id,
                    "job_uid": job_uid,
                    "ok": csv_result.ok,
                    "output_dir": str(csv_result.output_dir),
                    "failed_platforms": list(csv_result.failed_platforms),
                    "exported_files": {k: str(v) for k, v in csv_result.exported_files.items()},
                    "errors": {
                        plat: out.error
                        for plat, out in csv_result.outcomes.items()
                        if not out.ok and out.error
                    },
                    "timestamp": format_utc_iso(utc_now()),
                }
                emit_job_event("jobs", export_event)
                skipped_plats = [plat for plat, out in csv_result.outcomes.items() if out.skipped]
                if not csv_result.ok:
                    emit_log(
                        job_uid,
                        f"CSV export failed for platform(s): {', '.join(csv_result.failed_platforms)}",
                        level="ERROR",
                        label=job_label,
                        db_job_id=job_id,
                    )
                elif csv_result.exported_files and skipped_plats:
                    emit_log(
                        job_uid,
                        (
                            f"Exported {len(csv_result.exported_files)} platform CSV(s) into '{csv_result.output_dir}' "
                            f"(skipped 0-compatible: {', '.join(skipped_plats)})"
                        ),
                        level="SUCCESS",
                        label=job_label,
                        db_job_id=job_id,
                    )
                elif csv_result.exported_files:
                    emit_log(
                        job_uid,
                        f"Exported {len(csv_result.exported_files)} platform CSV(s) into '{csv_result.output_dir}'",
                        level="SUCCESS",
                        label=job_label,
                        db_job_id=job_id,
                    )
                else:
                    emit_log(
                        job_uid,
                        f"Skipped automatic CSV export for job #{job_id}: 0 compatible completed assets.",
                        level="INFO",
                        label=job_label,
                        db_job_id=job_id,
                    )

            # Opt-in original file deletion runs STRICTLY after copy, EXIF, DB, and per-item CSV verification,
            # and never executes during Force Stop or abort cancellation.
            force_aborted = (
                runtime.stop_mode == "force" or runtime.force_cancel_event.is_set()
            )
            if config.move_processed_originals:
                if force_aborted:
                    if completed_count > 0:
                        reason_label = (
                            "Force Stop"
                            if runtime.stop_mode == "force"
                            else "circuit breaker abort"
                            if runtime.breaker_tripped
                            else "abort"
                        )
                        emit_log(
                            job_uid,
                            f"Preserved original source files because the batch ended via {reason_label}.",
                            level="WARNING",
                            label=job_label,
                            db_job_id=job_id,
                        )
                elif csv_result is not None and csv_result.ok and csv_result.exported_files:
                    self._cleanup_verified_originals(
                        job_id,
                        job_uid,
                        job_label,
                        csv_result=csv_result,
                    )
                elif completed_count > 0:
                    emit_log(
                        job_uid,
                        "Preserved original source files because CSV export verification did not pass.",
                        level="WARNING",
                        label=job_label,
                        db_job_id=job_id,
                    )

            with Session(get_engine()) as session:
                job_final = recompute_job_rollup(
                    session,
                    job_id,
                    stopping=False,
                    stopped=(runtime.stop_mode is not None and not runtime.breaker_tripped),
                    breaker_tripped=runtime.breaker_tripped,
                )
                assert job_final is not None
                now = utc_now()
                if runtime.breaker_tripped and not job_final.error_message:
                    job_final.error_message = runtime.breaker_reason
                elif csv_result is not None and not csv_result.ok:
                    csv_err = f"CSV export failed for: {', '.join(csv_result.failed_platforms)}"
                    job_final.error_message = (
                        f"{job_final.error_message} | {csv_err}"
                        if job_final.error_message
                        else csv_err
                    )
                job_final.finished_at = now
                job_final.updated_at = now
                session.add(job_final)
                session.commit()
                session.refresh(job_final)

                self._emit_job_progress(job_final)
                emit_job_event(
                    "jobs",
                    {
                        "type": "job_finished",
                        "job_id": job_id,
                        "job_uid": job_uid,
                        "status": job_final.status.value,
                        "completed_items": job_final.completed_items,
                        "failed_items": job_final.failed_items,
                        "skipped_items": job_final.skipped_items,
                        "cancelled_items": job_final.cancelled_items,
                        "error_message": job_final.error_message,
                        "timestamp": format_utc_iso(now),
                    },
                )
                finished_emitted = True
                if job_final.status == JobStatus.COMPLETED:
                    summary_msg = (
                        f"Job #{job_id} completed successfully "
                        f"({job_final.completed_items}/{job_final.total_items} completed)."
                    )
                    summary_level = "SUCCESS"
                elif job_final.status == JobStatus.STOPPED:
                    summary_msg = (
                        f"Job #{job_id} stopped "
                        f"({job_final.completed_items}/{job_final.total_items} completed, "
                        f"{job_final.cancelled_items} cancelled)."
                    )
                    summary_level = "WARNING"
                elif job_final.status == JobStatus.PARTIAL_FAILED:
                    summary_msg = (
                        f"Job #{job_id} completed with errors "
                        f"({job_final.completed_items}/{job_final.total_items} completed, "
                        f"{job_final.failed_items} failed)."
                    )
                    summary_level = "WARNING"
                else:
                    summary_msg = (
                        f"Job #{job_id} failed "
                        f"({job_final.completed_items}/{job_final.total_items} completed, "
                        f"{job_final.failed_items} failed, "
                        f"{job_final.cancelled_items} cancelled)."
                    )
                    summary_level = "ERROR"
                emit_log(
                    job_uid,
                    summary_msg,
                    level=summary_level,
                    label=job_label,
                    db_job_id=job_id,
                )
                return job_final

        except BaseException as exc:
            runtime.graceful_stop_event.set()
            runtime.force_cancel_event.set()
            with contextlib.suppress(BaseException):
                await self._cancel_and_drain_workers(workers)
            if not finished_emitted and not isinstance(exc, JobNotFoundError):
                is_interrupted = not isinstance(exc, Exception)
                err_code = "INTERRUPTED" if is_interrupted else "UNEXPECTED_JOB_ERROR"
                err_msg = (
                    "Job execution was interrupted."
                    if is_interrupted
                    else f"Unexpected batch error ({type(exc).__name__}): {exc}"
                )
                self._persist_abnormal_job_termination(
                    job_id,
                    job_uid,
                    job_label,
                    interrupted=is_interrupted,
                    error_code=err_code,
                    error_message=err_msg,
                    cancel_pending_items=not is_interrupted,
                    only_if_active_in_db=False,
                )
                finished_emitted = True
            raise
        finally:
            if ai_client is not None:
                if hasattr(ai_client, "aclose"):
                    with contextlib.suppress(Exception):
                        await ai_client.aclose()
                elif hasattr(ai_client, "__aexit__"):
                    with contextlib.suppress(Exception):
                        await ai_client.__aexit__(None, None, None)
            if exif_worker is not None:
                with contextlib.suppress(Exception):
                    await exif_worker.close()
                runtime.exif_worker = None
            with self._state_lock:
                if self._active_runtime is runtime:
                    self._active_runtime = None

    def _cleanup_verified_originals(
        self,
        job_id: int,
        job_uid: str,
        job_label: str,
        *,
        csv_result: CsvExportResult | None = None,
    ) -> None:
        if csv_result is None or not csv_result.ok or not csv_result.exported_files:
            return

        verified_item_ids: set[int] = set()
        for platform, csv_path in csv_result.exported_files.items():
            outcome = csv_result.outcomes.get(platform)
            if outcome is None or not outcome.ok or outcome.skipped or outcome.row_count <= 0:
                continue
            try:
                if not csv_path.is_file() or csv_path.stat().st_size <= 0:
                    continue
            except OSError:
                continue
            verified_item_ids.update(outcome.exported_item_ids)

        with Session(get_engine()) as session:
            completed = session.exec(
                select(JobItem).where(
                    JobItem.job_id == job_id,
                    JobItem.status == ItemStatus.COMPLETED,
                )
            ).all()
            for item in completed:
                if not item.output_path:
                    continue
                src_path = Path(item.source_path)
                out_path = Path(item.output_path)
                try:
                    if not src_path.is_file() or not out_path.is_file() or out_path.stat().st_size <= 0:
                        continue
                    if src_path.resolve() == out_path.resolve():
                        continue
                except OSError:
                    continue
                if item.id is None or item.id not in verified_item_ids:
                    emit_log(
                        job_uid,
                        f"Kept original '{item.filename}' because it was not written to any verified exported CSV.",
                        level="WARNING",
                        label=job_label,
                        db_job_id=job_id,
                    )
                    continue
                if not is_exif_verified_for_source_cleanup(item.exif_status):
                    emit_log(
                        job_uid,
                        f"Kept original '{item.filename}' because EXIF verification status is '{item.exif_status}'.",
                        level="WARNING",
                        label=job_label,
                        db_job_id=job_id,
                    )
                    continue
                try:
                    src_path.unlink()
                    emit_log(
                        job_uid,
                        f"Removed verified original source '{item.filename}' after DB and CSV verification.",
                        level="INFO",
                        label=job_label,
                        db_job_id=job_id,
                    )
                except OSError as exc:
                    emit_log(
                        job_uid,
                        f"Warning: could not remove original '{item.filename}': {exc}",
                        level="WARNING",
                        label=job_label,
                        db_job_id=job_id,
                    )

    async def stop_job(
        self,
        job_id: int,
        *,
        mode: Literal["graceful", "force"] = "graceful",
    ) -> Job:
        """Request Graceful Stop (drain active + flush CSV) or Force Stop (immediate abort)."""
        normalized_mode = "force" if str(mode or "").strip().lower() == "force" else "graceful"
        with self._state_lock:
            runtime = self._active_runtime

        has_live_runtime = (
            runtime is not None
            and runtime.job_id == job_id
            and (runtime.runner_task is None or not runtime.runner_task.done())
        )
        if not has_live_runtime:
            if runtime is not None and runtime.job_id == job_id:
                with self._state_lock:
                    if self._active_runtime is runtime:
                        self._active_runtime = None
            with Session(get_engine()) as session:
                job = session.get(Job, job_id)
                if job is None:
                    raise JobNotFoundError(job_id)
                if job.status not in (JobStatus.RUNNING, JobStatus.STOPPING):
                    return job
                stale_uid = job.job_uid
                stale_label = job.label
            reconciled = self._persist_abnormal_job_termination(
                job_id,
                stale_uid,
                stale_label,
                interrupted=True,
                error_code="INTERRUPTED",
                error_message="Reconciled stale running job with no active worker.",
                cancel_pending_items=False,
                only_if_active_in_db=True,
            )
            if reconciled is not None:
                return reconciled
            with Session(get_engine()) as session:
                refreshed = session.get(Job, job_id)
                if refreshed is None:
                    raise JobNotFoundError(job_id)
                return refreshed

        assert runtime is not None
        with Session(get_engine()) as session:
            job = session.get(Job, job_id)
            if job is None:
                raise JobNotFoundError(job_id)

            runtime.stop_mode = (
                "force"
                if normalized_mode == "force" or runtime.stop_mode == "force"
                else "graceful"
            )
            runtime.graceful_stop_event.set()
            if normalized_mode == "force":
                runtime.force_cancel_event.set()

            if job.status == JobStatus.RUNNING:
                job.status = JobStatus.STOPPING
                job.updated_at = utc_now()
                session.add(job)
                session.commit()
                session.refresh(job)

        emit_log(
            runtime.job_uid,
            f"Stop requested ({normalized_mode}) for job #{job_id}.",
            level="WARNING",
            label=runtime.label,
            db_job_id=job_id,
        )
        emit_job_event(
            "jobs",
            {
                "type": "job_stopping",
                "job_id": job_id,
                "job_uid": runtime.job_uid,
                "mode": normalized_mode,
                "timestamp": format_utc_iso(utc_now()),
            },
        )
        return job

    def prepare_retry_failed_items(
        self,
        job_id: int,
        *,
        include_cancelled: bool = False,
    ) -> tuple[Job, int]:
        """Reset only failed (and optionally cancelled) items of ``job_id`` back to ``PENDING``."""
        self._assert_no_active_job()

        target_statuses = [ItemStatus.FAILED]
        if include_cancelled:
            target_statuses.append(ItemStatus.CANCELLED)

        with Session(get_engine()) as session:
            job = session.get(Job, job_id)
            if job is None:
                raise JobNotFoundError(job_id)

            items_to_retry = session.exec(
                select(JobItem)
                .where(JobItem.job_id == job_id, JobItem.status.in_(target_statuses))
                .order_by(JobItem.id)
            ).all()
            if not items_to_retry:
                raise JobValidationError(
                    f"Job #{job_id} has no failed items eligible for retry.",
                    code="NO_RETRYABLE_ITEMS",
                )

            now = utc_now()
            for item in items_to_retry:
                item.status = ItemStatus.PENDING
                item.retry_count += 1
                item.error_code = None
                item.error_message = None
                item.started_at = None
                item.finished_at = None
                item.updated_at = now
                session.add(item)

            recompute_job_rollup(session, job_id)
            job.status = JobStatus.PENDING
            job.finished_at = None
            job.error_message = None
            job.updated_at = now
            session.add(job)
            session.commit()
            session.refresh(job)
            return job, len(items_to_retry)

    async def retry_failed_items(
        self,
        job_id: int,
        *,
        include_cancelled: bool = False,
        settings_override: dict[str, Any] | None = None,
        wait: bool = False,
    ) -> Job:
        """Retry failed items of ``job_id`` while keeping already-completed items untouched."""
        job, count = self.prepare_retry_failed_items(job_id, include_cancelled=include_cancelled)
        emit_log(
            job.job_uid,
            f"Retrying {count} failed item(s) for job #{job_id}.",
            level="INFO",
            label=job.label,
            db_job_id=job_id,
        )
        task = self.start_job(job_id, settings_override=settings_override)
        if wait:
            return await task
        with Session(get_engine()) as session:
            refreshed = session.get(Job, job_id)
            return refreshed or job

    async def shutdown(self) -> None:
        """Force-stop any active job and close child workers during backend shutdown."""
        with self._state_lock:
            runtime = self._active_runtime

        if runtime is None:
            return

        emit_system_log(f"Force-stopping active job #{runtime.job_id} on shutdown", level="WARNING")
        runtime.stop_mode = "force"
        runtime.graceful_stop_event.set()
        runtime.force_cancel_event.set()

        task = runtime.runner_task
        if task is not None and not task.done():
            try:
                await asyncio.wait_for(task, timeout=5.0)
            except TimeoutError:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
            except Exception:
                pass

        if runtime.exif_worker is not None:
            with contextlib.suppress(Exception):
                await runtime.exif_worker.close()
            runtime.exif_worker = None


_queue_service: QueueService | None = None
_queue_singleton_lock = threading.Lock()


def get_queue_service() -> QueueService:
    """Return the process-wide ``QueueService`` singleton."""
    global _queue_service
    with _queue_singleton_lock:
        if _queue_service is None:
            _queue_service = QueueService()
        return _queue_service


def reset_queue_service() -> QueueService:
    """Reset the singleton ``QueueService`` instance (for test isolation)."""
    global _queue_service
    with _queue_singleton_lock:
        _queue_service = QueueService()
        return _queue_service

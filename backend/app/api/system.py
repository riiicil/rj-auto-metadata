"""System endpoints for runtime tool discovery, on-demand downloads, and factory reset."""

from __future__ import annotations

import contextlib
import logging
import shutil
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, select

from app.api.folders import validate_folders_preflight
from app.api.settings import _serialize_masked_settings, load_merged_settings
from app.core.config import ensure_app_dirs, get_legacy_windows_tools_dir, get_settings
from app.core.logger import (
    clear_event_history,
    clear_job_log_cache,
    emit_system_log,
    flush_db_log_queue,
)
from app.core.runtime_locks import LIFECYCLE_LOCK
from app.core.security import get_safe_storage_status, reset_safe_storage_runtime_state
from app.db.database import get_engine, get_session, init_db, reset_engine
from app.db.models import Job, JobStatus
from app.schemas.schemas import (
    FactoryResetResponse,
    ValidateFoldersRequest,
    ValidateFoldersResponse,
)
from app.services.dependency_service import (
    DownloadConflictError,
    UnknownToolError,
    clear_version_cache,
    get_dependencies_status,
    get_downloads_status,
    is_download_active,
    reset_download_state,
    start_background_download,
)
from app.services.queue_service import get_queue_service
from app.services.thumbnail_service import reset_thumbnail_eviction_state

router = APIRouter(prefix="/api/system", tags=["system"])


def _close_logging_file_handlers() -> None:
    root = logging.getLogger()
    for handler in list(root.handlers):
        if isinstance(handler, logging.FileHandler):
            with contextlib.suppress(Exception):
                handler.flush()
                handler.close()
            root.removeHandler(handler)


def _wipe_directory_contents(directory: Path) -> bool:
    if not directory.is_dir():
        return False
    for entry in list(directory.iterdir()):
        with contextlib.suppress(OSError):
            if entry.is_dir() and not entry.is_symlink():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
    return True


@router.post("/validate-folders", response_model=ValidateFoldersResponse)
def validate_system_folders_endpoint(
    payload: ValidateFoldersRequest,
    db: Annotated[Session, Depends(get_session)],
) -> ValidateFoldersResponse:
    """Alias for POST /api/folders/validate providing preflight folder & tool checks."""
    settings = load_merged_settings(db, decrypt=False)
    embedding_enabled = str(settings.get("embedding", "Enable")).strip().lower() != "disable"
    return validate_folders_preflight(
        payload.input_dir,
        payload.output_dir,
        recursive=payload.recursive,
        embedding_enabled=embedding_enabled,
    )


@router.get("/dependencies")
def get_system_dependencies() -> dict[str, Any]:
    """Check runtime availability of ExifTool, Ghostscript, and FFmpeg (PATH then AppData)."""
    return get_dependencies_status()


@router.get("/security-status")
def get_system_security_status() -> dict[str, Any]:
    """Return non-sensitive OS safeStorage encryption, key-reset, and decrypt-failure status."""
    return {"safe_storage": get_safe_storage_status()}


@router.get("/downloads/status")
def get_system_download_status() -> dict[str, Any]:
    """Return progress status for active and completed on-demand tool downloads."""
    return get_downloads_status()


def _assert_no_active_job_for_system(*, action: str) -> None:
    queue = get_queue_service()
    if queue.active_job_id is not None:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot {action} while a batch job is active.",
            headers={"X-Error-Code": "JOB_ALREADY_RUNNING"},
        )
    with Session(get_engine()) as session:
        running_job = session.exec(
            select(Job).where(Job.status.in_((JobStatus.RUNNING, JobStatus.STOPPING)))
        ).first()
        if running_job is not None:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot {action} while a batch job is running or stopping.",
                headers={"X-Error-Code": "JOB_ALREADY_RUNNING"},
            )


@router.post("/tools/{tool}/download")
def trigger_tool_download(
    tool: str,
    background_tasks: BackgroundTasks,
    force: bool = Query(default=False),
) -> dict[str, Any]:
    """Download and verify ExifTool, Ghostscript, or FFmpeg into %LOCALAPPDATA% tools folder."""
    with LIFECYCLE_LOCK:
        _assert_no_active_job_for_system(action="download external tools")
        try:
            return start_background_download(tool, background_tasks, force=force)
        except UnknownToolError as exc:
            raise HTTPException(
                status_code=400,
                detail=str(exc),
                headers={"X-Error-Code": "UNKNOWN_TOOL"},
            ) from exc
        except DownloadConflictError as exc:
            raise HTTPException(
                status_code=409,
                detail=str(exc),
                headers={"X-Error-Code": "DOWNLOAD_IN_PROGRESS"},
            ) from exc


def _wipe_sqlite_database(db_path: Path) -> None:
    """Checkpoint WAL, dispose engine, unlink main DB before sidecars, and fail closed on errors."""
    if db_path.exists():
        try:
            engine = get_engine()
            with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
                conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
        except SQLAlchemyError as exc:
            emit_system_log(
                f"Factory reset WAL checkpoint warning before DB wipe: {exc}",
                level="WARNING",
            )

    reset_engine()

    if db_path.exists():
        with contextlib.suppress(OSError):
            db_path.unlink(missing_ok=True)

    db_unlinked = not db_path.exists()

    if db_unlinked:
        for suffix in ("-wal", "-shm"):
            sidecar = Path(f"{db_path}{suffix}")
            if sidecar.exists():
                try:
                    sidecar.unlink(missing_ok=True)
                except OSError as exc:
                    raise HTTPException(
                        status_code=500,
                        detail=(
                            "Factory reset removed the main SQLite database but could not remove "
                            f"sidecar file '{sidecar.name}': {exc}"
                        ),
                        headers={"X-Error-Code": "FACTORY_RESET_DB_FAILED"},
                    ) from exc
        return

    try:
        engine = get_engine()
        with engine.begin() as conn:
            existing_tables = {
                str(row[0])
                for row in conn.exec_driver_sql(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            for tbl in ("job_logs", "job_items", "jobs", "settings"):
                if tbl in existing_tables:
                    conn.exec_driver_sql(f"DELETE FROM {tbl}")
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
            conn.exec_driver_sql("VACUUM")
    except SQLAlchemyError as exc:
        raise HTTPException(
            status_code=500,
            detail=(
                "Factory reset could not wipe the SQLite database because it is locked "
                f"or unavailable: {exc}"
            ),
            headers={"X-Error-Code": "FACTORY_RESET_DB_FAILED"},
        ) from exc
    finally:
        reset_engine()


@router.post("/factory-reset", response_model=FactoryResetResponse)
def factory_reset_endpoint() -> FactoryResetResponse:
    """Wipe persisted SQLite job/settings rows and AppData caches/temp/logs/tools cleanly."""
    with LIFECYCLE_LOCK:
        _assert_no_active_job_for_system(action="factory-reset app data")
        if is_download_active():
            raise HTTPException(
                status_code=409,
                detail="Cannot factory-reset app data while a tool download is in progress.",
                headers={"X-Error-Code": "DOWNLOAD_IN_PROGRESS"},
            )

        active = get_settings()
        flush_db_log_queue(timeout=2.0)
        clear_job_log_cache()
        clear_event_history()
        clear_version_cache()
        reset_download_state()
        reset_thumbnail_eviction_state()
        reset_safe_storage_runtime_state()
        _close_logging_file_handlers()

        _wipe_sqlite_database(active.db_path)

        wiped_dirs: list[str] = []
        for target_dir in (active.cache_dir, active.temp_dir, active.logs_dir, active.tools_dir):
            if _wipe_directory_contents(target_dir):
                wiped_dirs.append(str(target_dir))

        legacy_tools = get_legacy_windows_tools_dir()
        if legacy_tools is not None and legacy_tools.is_dir():
            try:
                if legacy_tools.resolve() != active.tools_dir.resolve():
                    shutil.rmtree(legacy_tools, ignore_errors=True)
                    with contextlib.suppress(OSError):
                        parent = legacy_tools.parent
                        if (
                            parent.name == "RJ Auto Metadata"
                            and parent.is_dir()
                            and not any(parent.iterdir())
                        ):
                            parent.rmdir()
            except OSError:
                pass

        ensure_app_dirs()
        init_db()

        with Session(get_engine()) as session:
            fresh_settings = _serialize_masked_settings(load_merged_settings(session, decrypt=True))

        deps = get_dependencies_status()
        downloads = get_downloads_status()
        emit_system_log(
            "Factory reset completed: cleared SQLite data and AppData caches/tools.",
            level="INFO",
        )
        return FactoryResetResponse(
            status="ok",
            settings=fresh_settings,
            dependencies=deps,
            downloads=downloads,
            wiped_dirs=wiped_dirs,
        )

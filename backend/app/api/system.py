"""System endpoints for runtime tool discovery and on-demand downloads."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlmodel import Session

from app.api.folders import validate_folders_preflight
from app.api.settings import load_merged_settings
from app.core.security import get_safe_storage_status
from app.db.database import get_session
from app.schemas.schemas import ValidateFoldersRequest, ValidateFoldersResponse
from app.services.dependency_service import (
    DownloadConflictError,
    UnknownToolError,
    get_dependencies_status,
    get_downloads_status,
    start_background_download,
)

router = APIRouter(prefix="/api/system", tags=["system"])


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


@router.post("/tools/{tool}/download")
def trigger_tool_download(
    tool: str,
    background_tasks: BackgroundTasks,
    force: bool = Query(default=False),
) -> dict[str, Any]:
    """Download and verify ExifTool, Ghostscript, or FFmpeg into %LOCALAPPDATA% tools folder."""
    try:
        return start_background_download(tool, background_tasks, force=force)
    except UnknownToolError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except DownloadConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

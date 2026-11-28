"""System endpoints for runtime tool discovery and on-demand downloads."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query

from app.services.dependency_service import (
    DownloadConflictError,
    UnknownToolError,
    get_dependencies_status,
    get_downloads_status,
    start_background_download,
)

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/dependencies")
def get_system_dependencies() -> dict[str, Any]:
    """Check runtime availability of ExifTool, Ghostscript, and FFmpeg (PATH then AppData)."""
    return get_dependencies_status()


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

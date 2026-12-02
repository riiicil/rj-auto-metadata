"""Folder preflight validation and media inventory discovery endpoint."""

from __future__ import annotations

import importlib.util
import os
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from sqlmodel import Session, select

from app.api.settings import load_merged_settings
from app.db.database import get_session
from app.db.models import JobItem
from app.schemas.schemas import (
    FolderInventoryOut,
    InspectSourcesRequest,
    InspectSourcesResponse,
    MediaFileEntry,
    ValidateFoldersRequest,
    ValidateFoldersResponse,
)
from app.services.dependency_service import get_dependencies_status
from app.services.media_prep_service import classify_media_type
from app.services.queue_service import (
    JobValidationError,
    discover_media_files,
    discover_media_from_sources,
    probe_dir_writable,
)
from app.services.thumbnail_service import ThumbnailError, get_or_create_thumbnail

router = APIRouter(prefix="/api/folders", tags=["folders"])

_THUMB_ALLOWLIST_LOCK = threading.Lock()
_ALLOWED_THUMB_FILES: set[str] = set()
_ALLOWED_THUMB_DIRS: set[str] = set()


def _norm_thumb_key(path_obj: Path) -> str:
    try:
        resolved = str(path_obj.resolve())
    except OSError:
        resolved = str(path_obj)
    return resolved.casefold() if os.name == "nt" else resolved


def register_allowed_thumbnail_sources(paths: Sequence[Path | str]) -> None:
    """Register validated staged files/folders so Workspace thumbnails can be served safely."""
    with _THUMB_ALLOWLIST_LOCK:
        for raw in paths:
            text = str(raw or "").strip()
            if not text:
                continue
            path_obj = Path(text)
            key = _norm_thumb_key(path_obj)
            if path_obj.is_dir():
                _ALLOWED_THUMB_DIRS.add(key)
            elif path_obj.is_file():
                _ALLOWED_THUMB_FILES.add(key)


def _is_under_dir(target_resolved: Path, dir_str: str) -> bool:
    if not dir_str:
        return False
    try:
        root_resolved = Path(dir_str).resolve()
    except OSError:
        return False
    if os.name == "nt":
        target_cf = str(target_resolved).casefold()
        root_cf = str(root_resolved).casefold()
        sep = os.sep.casefold()
        return target_cf == root_cf or target_cf.startswith(root_cf.rstrip("\\/") + sep)
    return target_resolved == root_resolved or target_resolved.is_relative_to(root_resolved)


def _is_path_allowed_for_thumbnail(target_path: Path, db: Session) -> bool:
    if classify_media_type(target_path) == "unsupported":
        return False
    try:
        resolved = target_path.resolve()
    except OSError:
        return False
    key = str(resolved).casefold() if os.name == "nt" else str(resolved)

    with _THUMB_ALLOWLIST_LOCK:
        if key in _ALLOWED_THUMB_FILES:
            return True
        for allowed_dir in _ALLOWED_THUMB_DIRS:
            if _is_under_dir(resolved, allowed_dir):
                return True

    settings = load_merged_settings(db, decrypt=False)
    for setting_key in ("input_dir", "output_dir"):
        configured = str(settings.get(setting_key) or "").strip()
        if configured and _is_under_dir(resolved, configured):
            return True

    raw_str = str(target_path)
    resolved_str = str(resolved)
    matched = db.exec(
        select(JobItem.id).where(
            (JobItem.source_path == raw_str)
            | (JobItem.source_path == resolved_str)
            | (JobItem.output_path == raw_str)
            | (JobItem.output_path == resolved_str)
        )
    ).first()
    return matched is not None


def validate_folders_preflight(
    input_dir: str,
    output_dir: str,
    *,
    recursive: bool = False,
    embedding_enabled: bool = True,
    sample_limit: int = 50,
) -> ValidateFoldersResponse:
    """Validate input media inventory, output folder writability, and external tool readiness."""
    in_str = str(input_dir or "").strip()
    out_str = str(output_dir or "").strip()

    errors: list[str] = []
    warnings: list[str] = []
    input_exists = False
    input_readable = False
    output_writable = False
    same_directory = False
    inventory_data = FolderInventoryOut()
    sample_files: list[MediaFileEntry] = []

    if not in_str:
        errors.append("Input directory is required.")
    else:
        in_path = Path(in_str)
        if not in_path.exists() or not in_path.is_dir():
            errors.append(f"Input directory does not exist: {in_str}")
        else:
            input_exists = True
            try:
                discovered, inv = discover_media_files(in_path, recursive=recursive)
                input_readable = True
                register_allowed_thumbnail_sources([in_path, *discovered])
                inventory_data = FolderInventoryOut(**inv)
                for asset_path in discovered[: max(0, sample_limit)]:
                    try:
                        size_bytes = asset_path.stat().st_size
                    except OSError:
                        size_bytes = 0
                    sample_files.append(
                        MediaFileEntry(
                            path=str(asset_path),
                            filename=asset_path.name,
                            extension=asset_path.suffix.lower(),
                            media_type=classify_media_type(asset_path),
                            size_bytes=size_bytes,
                        )
                    )
                if inv["supported_files"] == 0:
                    errors.append(f"No supported media files found in '{in_str}'.")
            except (JobValidationError, OSError) as exc:
                errors.append(f"Unable to read input directory '{in_str}': {exc}")

    writable, write_err = probe_dir_writable(out_str)
    if writable:
        output_writable = True
    else:
        errors.append(write_err or "Output directory is not writable.")

    if in_str and out_str and input_exists:
        try:
            if Path(in_str).resolve() == Path(out_str).resolve():
                same_directory = True
                warnings.append(
                    "Input and output directories are the same; copied outputs will use collision suffixes (1) to preserve originals."
                )
        except OSError:
            pass

    if inventory_data.supported_files > 0:
        deps = get_dependencies_status()
        if embedding_enabled and not deps["exiftool"]["installed"]:
            warnings.append(
                "ExifTool is not installed; install it in Settings -> Dependencies or disable embedding."
            )
        if inventory_data.requires_ghostscript and not deps["ghostscript"]["installed"]:
            warnings.append(
                "Ghostscript is required to rasterize .eps/.ai vector files; download it in Settings -> Dependencies."
            )
        if inventory_data.requires_ffmpeg and not deps["ffmpeg"]["installed"]:
            has_cv2 = importlib.util.find_spec("cv2") is not None
            if not has_cv2:
                warnings.append(
                    "FFmpeg is not installed for video frame extraction; download it in Settings -> Dependencies."
                )

    return ValidateFoldersResponse(
        valid=(len(errors) == 0),
        input_exists=input_exists,
        input_readable=input_readable,
        output_writable=output_writable,
        same_directory=same_directory,
        input_dir=in_str,
        output_dir=out_str,
        errors=errors,
        warnings=warnings,
        inventory=inventory_data,
        sample_files=sample_files,
    )


@router.post("/validate", response_model=ValidateFoldersResponse)
def validate_folders_endpoint(
    payload: ValidateFoldersRequest,
    db: Annotated[Session, Depends(get_session)],
) -> ValidateFoldersResponse:
    """Validate input/output folders and summarize media inventory before creating a job."""
    settings = load_merged_settings(db, decrypt=False)
    embedding_enabled = str(settings.get("embedding", "Enable")).strip().lower() != "disable"
    return validate_folders_preflight(
        payload.input_dir,
        payload.output_dir,
        recursive=payload.recursive,
        embedding_enabled=embedding_enabled,
    )


def _append_tool_warnings(
    warnings: list[str],
    inventory_data: FolderInventoryOut,
    *,
    embedding_enabled: bool,
) -> None:
    if inventory_data.supported_files <= 0:
        return
    deps = get_dependencies_status()
    if embedding_enabled and not deps["exiftool"]["installed"]:
        warnings.append(
            "ExifTool is not installed; install it in Settings -> External Tools or disable embedding."
        )
    if inventory_data.requires_ghostscript and not deps["ghostscript"]["installed"]:
        warnings.append(
            "Ghostscript is required to rasterize .eps/.ai vector files; download it in Settings -> External Tools."
        )
    if inventory_data.requires_ffmpeg and not deps["ffmpeg"]["installed"]:
        has_cv2 = importlib.util.find_spec("cv2") is not None
        if not has_cv2:
            warnings.append(
                "FFmpeg is not installed for video frame extraction; download it in Settings -> External Tools."
            )


@router.post("/inspect-sources", response_model=InspectSourcesResponse)
def inspect_sources_endpoint(
    payload: InspectSourcesRequest,
    db: Annotated[Session, Depends(get_session)],
) -> InspectSourcesResponse:
    """Inspect mixed file/folder sources, deduplicate supported media, and check output writability."""
    settings = load_merged_settings(db, decrypt=False)
    embedding_enabled = str(settings.get("embedding", "Enable")).strip().lower() != "disable"

    discovered, inv_dict, warnings, errors = discover_media_from_sources(
        payload.source_paths,
        recursive=payload.recursive,
    )
    register_allowed_thumbnail_sources([*payload.source_paths, *discovered])
    inventory_data = FolderInventoryOut(**inv_dict)

    files: list[MediaFileEntry] = []
    for asset_path in discovered:
        try:
            size_bytes = asset_path.stat().st_size
        except OSError:
            size_bytes = 0
        files.append(
            MediaFileEntry(
                path=str(asset_path),
                filename=asset_path.name,
                extension=asset_path.suffix.lower(),
                media_type=classify_media_type(asset_path),
                size_bytes=size_bytes,
            )
        )

    out_str = str(payload.output_dir or "").strip()
    output_writable = False
    if out_str:
        writable, write_err = probe_dir_writable(out_str)
        if writable:
            output_writable = True
        else:
            errors.append(write_err or "Output directory is not writable.")
    else:
        warnings.append("Select an output destination folder in the Inspector before starting.")

    _append_tool_warnings(warnings, inventory_data, embedding_enabled=embedding_enabled)

    return InspectSourcesResponse(
        valid=(len(errors) == 0),
        output_writable=output_writable,
        source_paths=list(payload.source_paths),
        output_dir=out_str,
        errors=errors,
        warnings=warnings,
        inventory=inventory_data,
        files=files,
    )


@router.get("/thumbnail")
async def get_staged_source_thumbnail(
    db: Annotated[Session, Depends(get_session)],
    path: str = Query(..., min_length=1),
    size: int = Query(default=560, ge=96, le=640),
) -> FileResponse:
    """Serve a cached JPEG thumbnail for an allowlisted staged file."""
    target = Path(path.strip())
    if not _is_path_allowed_for_thumbnail(target, db):
        raise HTTPException(
            status_code=403,
            detail="Thumbnail access denied for path outside allowlisted sources.",
            headers={"X-Error-Code": "THUMBNAIL_FORBIDDEN"},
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

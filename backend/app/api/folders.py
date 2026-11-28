"""Folder preflight validation and media inventory discovery endpoint."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlmodel import Session

from app.api.settings import load_merged_settings
from app.db.database import get_session
from app.schemas.schemas import (
    FolderInventoryOut,
    MediaFileEntry,
    ValidateFoldersRequest,
    ValidateFoldersResponse,
)
from app.services.dependency_service import get_dependencies_status
from app.services.media_prep_service import classify_media_type
from app.services.queue_service import JobValidationError, discover_media_files, probe_dir_writable

router = APIRouter(prefix="/api/folders", tags=["folders"])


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

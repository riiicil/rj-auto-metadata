"""6-platform microstock CSV export endpoints."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlmodel import Session

from app.api.settings import load_merged_settings
from app.core.logger import emit_job_event, emit_log
from app.db.database import get_session
from app.db.models import Job, utc_now
from app.schemas.schemas import (
    ExportFilesStatusResponse,
    ExportFileStatusOut,
    ExportJobRequest,
    ExportJobResponse,
    ExportPlatformInfoOut,
    ExportPlatformsResponse,
    PlatformCsvOutcomeOut,
    format_utc_iso,
)
from app.services.csv_service import (
    PLATFORM_FILENAMES,
    PLATFORM_HEADERS,
    SUPPORTED_PLATFORMS,
    check_csv_files_locked,
    export_job_csvs,
    mark_job_csvs_exported,
    normalize_export_platforms,
    parse_csv_export_state,
)
from app.services.queue_service import probe_dir_writable

router = APIRouter(prefix="/api/exports", tags=["exports"])


@router.get("/platforms", response_model=ExportPlatformsResponse)
def list_export_platforms() -> ExportPlatformsResponse:
    """Return all 6 supported microstock CSV platform filenames and exact column headers."""
    return ExportPlatformsResponse(
        platforms=[
            ExportPlatformInfoOut(
                id=platform,
                filename=PLATFORM_FILENAMES[platform],
                headers=list(PLATFORM_HEADERS[platform]),
            )
            for platform in SUPPORTED_PLATFORMS
        ]
    )


@router.get("/{job_id}", response_model=ExportFilesStatusResponse)
def get_job_exports_status(
    job_id: int,
    db: Annotated[Session, Depends(get_session)],
    output_dir: str | None = Query(default=None),
) -> ExportFilesStatusResponse:
    """Inspect existing CSV export files on disk for ``job_id`` across all 6 platforms."""
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found.")

    target_root = Path((output_dir or job.output_dir or "").strip())
    export_state = parse_csv_export_state(getattr(job, "csv_export_state_json", "{}"))
    files: list[ExportFileStatusOut] = []
    for platform in SUPPORTED_PLATFORMS:
        fname = PLATFORM_FILENAMES[platform]
        fpath = target_root / fname
        exists = fpath.is_file()
        size_bytes = fpath.stat().st_size if exists else 0
        plat_state = export_state.get(platform) or {}
        files.append(
            ExportFileStatusOut(
                platform=platform,
                filename=fname,
                path=str(fpath),
                exists=exists,
                size_bytes=size_bytes,
                exported_at=plat_state.get("exported_at") if exists else None,
                needs_reexport=bool(plat_state.get("needs_reexport", False)) if exists else False,
            )
        )
    return ExportFilesStatusResponse(
        job_id=job_id,
        output_dir=str(target_root),
        files=files,
    )


@router.post("/{job_id}", response_model=ExportJobResponse)
def export_job_endpoint(
    job_id: int,
    db: Annotated[Session, Depends(get_session)],
    payload: ExportJobRequest | None = None,
) -> ExportJobResponse | JSONResponse:
    """Export or re-export completed SQLite ``JobItem`` rows across stock-platform CSVs."""
    job = db.get(Job, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"Job {job_id} not found.")

    req = payload or ExportJobRequest()
    try:
        selected_platforms = normalize_export_platforms(req.platforms)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    target_dir = (req.output_dir or job.output_dir or "").strip()
    writable, write_err = probe_dir_writable(target_dir)
    if not writable:
        raise HTTPException(status_code=400, detail=write_err or "Output directory is not writable.")

    locked_files = check_csv_files_locked(target_dir, selected_platforms)
    if locked_files:
        locked_names = ", ".join(entry.filename for entry in locked_files)
        detail = (
            f"Cannot overwrite locked CSV file(s): {locked_names}. "
            "Close Excel or any external program using these files and retry."
        )
        emit_log(
            job.job_uid,
            f"CSV export aborted for job #{job_id} (locked: {locked_names})",
            level="WARNING",
            label=job.label,
        )
        return JSONResponse(
            status_code=423,
            headers={"X-Error-Code": "CSV_FILE_LOCKED"},
            content={
                "code": "CSV_FILE_LOCKED",
                "detail": detail,
                "locked_files": [
                    {
                        "platform": entry.platform,
                        "filename": entry.filename,
                        "path": str(entry.path),
                        "reason": entry.reason,
                    }
                    for entry in locked_files
                ],
            },
        )

    settings = load_merged_settings(db, decrypt=False)
    auto_cat = (
        req.auto_category
        if req.auto_category is not None
        else bool(settings.get("auto_kategori", True))
    )
    max_kw = (
        req.max_keywords
        if req.max_keywords is not None
        else int(settings.get("keyword_count") or 49)
    )
    country = (req.country_123rf or str(settings.get("country_123rf") or "ID")).strip().upper() or "ID"

    try:
        result = export_job_csvs(
            db,
            job_id,
            target_dir,
            platforms=selected_platforms,
            auto_category=auto_cat,
            max_keywords=max_kw,
            country_123rf=country,
            raise_on_error=False,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if result.exported_files:
        mark_job_csvs_exported(job, list(result.exported_files.keys()), format_utc_iso(utc_now()))
        job.updated_at = utc_now()
        db.add(job)
        db.commit()

    outcomes_out = {
        plat: PlatformCsvOutcomeOut(
            platform=out.platform,
            filename=PLATFORM_FILENAMES[plat],
            path=str(out.path),
            ok=out.ok,
            row_count=out.row_count,
            error=out.error,
            error_type=out.error_type,
        )
        for plat, out in result.outcomes.items()
    }
    exported_files = {plat: str(path) for plat, path in result.exported_files.items()}

    emit_job_event(
        "jobs",
        {
            "type": "csv_export",
            "job_id": job_id,
            "job_uid": job.job_uid,
            "ok": result.ok,
            "output_dir": str(result.output_dir),
            "failed_platforms": list(result.failed_platforms),
            "exported_files": exported_files,
            "timestamp": format_utc_iso(utc_now()),
        },
    )
    if result.ok:
        emit_log(
            job.job_uid,
            f"Exported CSVs for job #{job_id} to '{result.output_dir}'",
            level="INFO",
            label=job.label,
        )
    else:
        emit_log(
            job.job_uid,
            f"Export failed for job #{job_id}: {', '.join(result.failed_platforms)}",
            level="ERROR",
            label=job.label,
        )

    return ExportJobResponse(
        ok=result.ok,
        job_id=job_id,
        output_dir=str(result.output_dir),
        failed_platforms=list(result.failed_platforms),
        exported_files=exported_files,
        outcomes=outcomes_out,
    )

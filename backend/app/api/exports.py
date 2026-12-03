"""6-platform microstock CSV export endpoints."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlmodel import Session, select

from app.api.settings import load_merged_settings
from app.core.logger import emit_job_event, emit_log
from app.db.database import get_session
from app.db.models import ItemStatus, Job, JobItem, utc_now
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
    PLATFORM_SUPPORTED_EXTENSIONS,
    SUPPORTED_PLATFORMS,
    check_csv_files_locked,
    csv_item_from_job_item,
    export_job_csvs,
    filter_items_for_platform,
    mark_job_csvs_exported,
    normalize_export_platforms,
    parse_csv_export_state,
    resolve_csv_output_dir,
)
from app.services.queue_service import probe_dir_writable

router = APIRouter(prefix="/api/exports", tags=["exports"])


@router.get("/platforms", response_model=ExportPlatformsResponse)
def list_export_platforms() -> ExportPlatformsResponse:
    """Return all 6 supported microstock CSV platform filenames, headers, and extensions."""
    return ExportPlatformsResponse(
        platforms=[
            ExportPlatformInfoOut(
                id=platform,
                filename=PLATFORM_FILENAMES[platform],
                headers=list(PLATFORM_HEADERS[platform]),
                supported_extensions=sorted(PLATFORM_SUPPORTED_EXTENSIONS[platform]),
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

    raw_override = (output_dir or "").strip()
    raw_base = (job.output_dir or "").strip()
    has_target_dir = bool(raw_override or raw_base)
    target_root = (
        resolve_csv_output_dir(raw_base, override_dir=raw_override or None)
        if has_target_dir
        else Path("")
    )
    target_root_str = str(target_root) if has_target_dir else ""

    completed_rows = db.exec(
        select(JobItem)
        .where(JobItem.job_id == job_id, JobItem.status == ItemStatus.COMPLETED)
        .order_by(JobItem.id)
    ).all()
    completed_csv_items = [csv_item_from_job_item(row) for row in completed_rows]
    total_completed = len(completed_csv_items)

    export_state = parse_csv_export_state(getattr(job, "csv_export_state_json", "{}"))
    files: list[ExportFileStatusOut] = []
    for platform in SUPPORTED_PLATFORMS:
        fname = PLATFORM_FILENAMES[platform]
        fpath = (target_root / fname) if has_target_dir else Path("")
        exists = bool(has_target_dir and fpath.is_file())
        size_bytes = fpath.stat().st_size if exists else 0
        plat_state = export_state.get(platform) or {}
        compatible_count = len(filter_items_for_platform(platform, completed_csv_items))
        files.append(
            ExportFileStatusOut(
                platform=platform,
                filename=fname,
                path=str(fpath) if has_target_dir else "",
                exists=exists,
                size_bytes=size_bytes,
                exported_at=plat_state.get("exported_at") if exists else None,
                needs_reexport=bool(plat_state.get("needs_reexport", False)) if exists else False,
                compatible_count=compatible_count,
                total_completed=total_completed,
            )
        )
    return ExportFilesStatusResponse(
        job_id=job_id,
        output_dir=target_root_str,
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

    raw_override = (req.output_dir or "").strip()
    raw_base = (job.output_dir or "").strip()
    if not raw_override and not raw_base:
        raise HTTPException(status_code=400, detail="Output directory cannot be empty.")
    target_dir = str(resolve_csv_output_dir(raw_base, override_dir=raw_override or None))
    writable, write_err = probe_dir_writable(target_dir)
    if not writable:
        raise HTTPException(status_code=400, detail=write_err or "Output directory is not writable.")

    completed_rows = db.exec(
        select(JobItem)
        .where(JobItem.job_id == job_id, JobItem.status == ItemStatus.COMPLETED)
        .order_by(JobItem.id)
    ).all()
    completed_csv_items = [csv_item_from_job_item(row) for row in completed_rows]
    platforms_to_write = [
        plat
        for plat in selected_platforms
        if filter_items_for_platform(plat, completed_csv_items)
    ]

    locked_files = check_csv_files_locked(target_dir, platforms_to_write)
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
            db_job_id=job_id,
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
            skipped=out.skipped,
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
    skipped_plats = [plat for plat, out in result.outcomes.items() if out.skipped]
    if result.ok:
        if result.exported_files and skipped_plats:
            emit_log(
                job.job_uid,
                (
                    f"Exported CSVs for job #{job_id} to '{result.output_dir}' "
                    f"(skipped 0-compatible: {', '.join(skipped_plats)})"
                ),
                level="INFO",
                label=job.label,
                db_job_id=job_id,
            )
        elif result.exported_files:
            emit_log(
                job.job_uid,
                f"Exported CSVs for job #{job_id} to '{result.output_dir}'",
                level="INFO",
                label=job.label,
                db_job_id=job_id,
            )
        else:
            emit_log(
                job.job_uid,
                f"Skipped CSV export for job #{job_id}: 0 compatible completed assets for {', '.join(selected_platforms)}",
                level="INFO",
                label=job.label,
                db_job_id=job_id,
            )
    else:
        emit_log(
            job.job_uid,
            f"Export failed for job #{job_id}: {', '.join(result.failed_platforms)}",
            level="ERROR",
            label=job.label,
            db_job_id=job_id,
        )

    return ExportJobResponse(
        ok=result.ok,
        job_id=job_id,
        output_dir=str(result.output_dir),
        failed_platforms=list(result.failed_platforms),
        exported_files=exported_files,
        outcomes=outcomes_out,
    )

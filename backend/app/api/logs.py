"""Authenticated historical job logs endpoint backed by SQLite with legacy disk fallback."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlmodel import Session, select

from app.core.logger import (
    _format_local_timestamp,
    _short_job_id,
    flush_db_log_queue,
    get_logs_root,
)
from app.core.security import redact_secrets
from app.db.database import get_session
from app.db.models import Job, JobLog
from app.schemas.schemas import JobLogEntryOut, JobLogsResponse

router = APIRouter(prefix="/api/logs", tags=["logs"])

_LOG_LINE_RE = re.compile(
    r"^\[(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)\]\s+\[([A-Za-z]+)\]\s*(.*)$"
)
_DATE_DIR_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_MIN_UTC = datetime(1970, 1, 1, tzinfo=UTC)


def _parse_local_timestamp_to_utc(raw_ts: str) -> datetime | None:
    clean = str(raw_ts or "").strip()
    if not clean:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S"):
        try:
            naive = datetime.strptime(clean, fmt)
            return naive.astimezone().astimezone(UTC)
        except ValueError:
            continue
    return None


def _row_to_log_entry(row: JobLog) -> JobLogEntryOut:
    created = row.created_at
    ts_str = _format_local_timestamp(created) if created is not None else ""
    return JobLogEntryOut(
        id=row.id,
        job_id=str(row.job_uid or ""),
        db_job_id=row.job_id,
        level=str(row.level or "INFO").upper(),
        timestamp=ts_str,
        created_at=created,
        message=redact_secrets(row.message),
        source="sqlite",
    )


def read_legacy_job_logs_from_disk(
    job: Job,
    *,
    limit: int = 500,
    logs_root: Path | None = None,
) -> list[JobLogEntryOut]:
    """Read legacy pre-`job_logs` disk logs matching ``*_<uid8>.log`` in chronological order."""
    if not job or not job.job_uid:
        return []
    root = logs_root or get_logs_root()
    if not root.is_dir():
        return []

    short_id = _short_job_id(job.job_uid)
    try:
        date_dirs = sorted(
            (d for d in root.iterdir() if d.is_dir() and _DATE_DIR_RE.match(d.name)),
            key=lambda p: p.name,
        )
    except OSError:
        return []

    matched_files: list[Path] = []
    for date_dir in date_dirs:
        try:
            candidates = sorted(
                (
                    p
                    for p in date_dir.glob(f"*_{short_id}.log")
                    if p.is_file()
                ),
                key=lambda p: p.name,
            )
            matched_files.extend(candidates)
        except OSError:
            continue

    entries: list[JobLogEntryOut] = []
    for log_file in matched_files:
        try:
            content = log_file.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for raw_line in content.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            m = _LOG_LINE_RE.match(line)
            if m:
                ts_raw, level_raw, msg_raw = m.group(1), m.group(2), m.group(3)
                created_utc = _parse_local_timestamp_to_utc(ts_raw)
                entries.append(
                    JobLogEntryOut(
                        id=None,
                        job_id=str(job.job_uid),
                        db_job_id=job.id,
                        level=level_raw.upper(),
                        timestamp=ts_raw[:23],
                        created_at=created_utc,
                        message=redact_secrets(msg_raw),
                        source="disk",
                    )
                )
            else:
                entries.append(
                    JobLogEntryOut(
                        id=None,
                        job_id=str(job.job_uid),
                        db_job_id=job.id,
                        level="INFO",
                        timestamp="",
                        created_at=None,
                        message=redact_secrets(line),
                        source="disk",
                    )
                )

    if limit > 0 and len(entries) > limit:
        return entries[-limit:]
    return entries


def query_job_logs(
    db: Session,
    *,
    job_id: int | None = None,
    limit: int = 500,
) -> JobLogsResponse:
    """Query persisted SQLite ``job_logs`` chronologically with legacy disk fallback."""
    flush_db_log_queue()
    safe_limit = max(1, min(5000, int(limit)))

    if job_id is not None:
        job = db.get(Job, job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job {job_id} not found.")

        rows = db.exec(
            select(JobLog)
            .where(JobLog.job_id == job_id)
            .order_by(JobLog.created_at.desc(), JobLog.id.desc())
            .limit(safe_limit)
        ).all()
        if rows:
            chronological = [_row_to_log_entry(r) for r in reversed(rows)]
            return JobLogsResponse(
                logs=chronological,
                total=len(chronological),
                job_id=job_id,
                source="sqlite",
            )

        disk_entries = read_legacy_job_logs_from_disk(job, limit=safe_limit)
        return JobLogsResponse(
            logs=disk_entries,
            total=len(disk_entries),
            job_id=job_id,
            source="disk" if disk_entries else "empty",
        )

    rows = db.exec(
        select(JobLog)
        .order_by(JobLog.created_at.desc(), JobLog.id.desc())
        .limit(safe_limit)
    ).all()
    sqlite_entries = [_row_to_log_entry(r) for r in reversed(rows)]

    job_ids_with_sqlite = set(db.exec(select(JobLog.job_id).distinct()).all())
    recent_jobs = db.exec(select(Job).order_by(Job.id.desc()).limit(50)).all()
    disk_entries: list[JobLogEntryOut] = []
    for job in recent_jobs:
        if job.id is None or job.id in job_ids_with_sqlite:
            continue
        disk_entries.extend(read_legacy_job_logs_from_disk(job, limit=safe_limit))

    combined = [*sqlite_entries, *disk_entries]
    if disk_entries:
        combined.sort(
            key=lambda e: (
                e.created_at or _MIN_UTC,
                e.timestamp or "",
                e.id or 0,
            )
        )
    if len(combined) > safe_limit:
        combined = combined[-safe_limit:]

    has_sqlite = any(e.source == "sqlite" for e in combined)
    has_disk = any(e.source == "disk" for e in combined)
    if has_sqlite and has_disk:
        source_kind = "mixed"
    elif has_sqlite:
        source_kind = "sqlite"
    elif has_disk:
        source_kind = "disk"
    else:
        source_kind = "empty"

    return JobLogsResponse(
        logs=combined,
        total=len(combined),
        job_id=None,
        source=source_kind,
    )


@router.get("", response_model=JobLogsResponse)
def list_logs_endpoint(
    db: Annotated[Session, Depends(get_session)],
    job_id: int | None = Query(default=None),
    limit: int = Query(default=500, ge=1, le=5000),
) -> JobLogsResponse:
    """Return chronological persisted logs for ``job_id`` or across all recent jobs."""
    return query_job_logs(db, job_id=job_id, limit=limit)

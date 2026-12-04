"""SQLModel engine, SQLite WAL PRAGMAs, health probe, and startup crash recovery."""

from __future__ import annotations

import logging
from collections.abc import Generator
from pathlib import Path

from sqlalchemy import event, func
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.config import get_settings
from app.db.models import (
    ItemStatus,
    Job,
    JobItem,
    JobLog,
    JobStatus,
    compute_job_rollup_from_counts,
    utc_now,
)

logger = logging.getLogger(__name__)

_engine = None
_engine_db_path: Path | None = None


def _attach_sqlite_pragmas(target_engine) -> None:
    @event.listens_for(target_engine, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA synchronous=NORMAL")
        finally:
            cursor.close()


def get_engine(db_path: Path | None = None):
    """Return the SQLAlchemy engine bound to the active SQLite database path."""
    global _engine, _engine_db_path
    active = get_settings()
    target_path = (db_path or active.db_path).resolve()

    if _engine is not None and _engine_db_path != target_path:
        _engine.dispose()
        _engine = None
        _engine_db_path = None

    if _engine is None:
        target_path.parent.mkdir(parents=True, exist_ok=True)
        db_url = f"sqlite:///{target_path}"
        _engine = create_engine(
            db_url,
            connect_args={"check_same_thread": False},
            echo=active.debug,
        )
        _attach_sqlite_pragmas(_engine)
        _engine_db_path = target_path
    return _engine


def reset_engine() -> None:
    """Dispose the cached engine (used when switching DB paths in tests)."""
    global _engine, _engine_db_path
    if _engine is not None:
        _engine.dispose()
        _engine = None
    _engine_db_path = None


def check_db_health(target_engine=None) -> bool:
    """Run a lightweight SELECT 1 probe against SQLite."""
    try:
        active_engine = target_engine or get_engine()
        with active_engine.connect() as conn:
            conn.exec_driver_sql("SELECT 1").fetchone()
        return True
    except (SQLAlchemyError, OSError):
        return False


def recover_interrupted_jobs(target_engine=None) -> dict[str, int]:
    """Reset stale mid-flight running jobs/items after an unexpected shutdown.

    Marks stale `JobItem` rows (`status=running`) as `failed` (`error_code=INTERRUPTED`)
    and stale `Job` rows (`status in {running, stopping}`) as `interrupted`.
    """
    active_engine = target_engine or get_engine()
    now = utc_now()
    recovered_jobs = 0
    recovered_items = 0
    touched_job_ids: set[int] = set()

    with Session(active_engine) as session:
        stale_items = session.exec(
            select(JobItem).where(JobItem.status == ItemStatus.RUNNING)
        ).all()
        for item in stale_items:
            item.status = ItemStatus.FAILED
            item.error_code = "INTERRUPTED"
            if not item.error_message:
                item.error_message = "Processing interrupted by application restart."
            if item.finished_at is None:
                item.finished_at = now
            item.updated_at = now
            session.add(item)
            touched_job_ids.add(item.job_id)
            recovered_items += 1

        stale_jobs = session.exec(
            select(Job).where(Job.status.in_((JobStatus.RUNNING, JobStatus.STOPPING)))
        ).all()
        for job in stale_jobs:
            job.status = JobStatus.INTERRUPTED
            if not job.error_message:
                job.error_message = "Job interrupted by application restart."
            if job.finished_at is None:
                job.finished_at = now
            job.updated_at = now
            session.add(job)
            if job.id is not None:
                touched_job_ids.add(job.id)
            recovered_jobs += 1

        if touched_job_ids:
            session.flush()
            for job_id in touched_job_ids:
                job = session.get(Job, job_id)
                if job is None:
                    continue
                if job.status not in (
                    JobStatus.COMPLETED,
                    JobStatus.FAILED,
                    JobStatus.STOPPED,
                    JobStatus.PARTIAL_FAILED,
                    JobStatus.INTERRUPTED,
                ):
                    job.status = JobStatus.INTERRUPTED
                    job.error_message = job.error_message or "Job interrupted by application restart."
                    job.finished_at = job.finished_at or now
                    recovered_jobs += 1

                grouped_rows = session.exec(
                    select(JobItem.status, func.count())
                    .where(JobItem.job_id == job_id)
                    .group_by(JobItem.status)
                ).all()
                if grouped_rows:
                    counts_map = {st: int(cnt or 0) for st, cnt in grouped_rows}
                    _, rollup_counts = compute_job_rollup_from_counts(counts_map)
                    job.total_items = rollup_counts["total_items"]
                    job.completed_items = rollup_counts["completed_items"]
                    job.failed_items = rollup_counts["failed_items"]
                    job.skipped_items = rollup_counts["skipped_items"]
                    job.cancelled_items = rollup_counts["cancelled_items"]
                job.updated_at = now
                session.add(job)

        if stale_items or stale_jobs:
            session.commit()

    if recovered_jobs or recovered_items:
        logger.warning(
            "Startup crash recovery updated %d interrupted job(s) and %d running item(s).",
            recovered_jobs,
            recovered_items,
        )
    return {"jobs_recovered": recovered_jobs, "items_recovered": recovered_items}


def _ensure_schema_columns(target_engine) -> None:
    """Apply backwards-compatible additive SQLite columns on existing tables."""
    with target_engine.begin() as conn:
        job_rows = conn.exec_driver_sql("PRAGMA table_info(jobs)").fetchall()
        existing_job_cols = {row[1] for row in job_rows}
        if existing_job_cols:
            if "cancelled_items" not in existing_job_cols:
                conn.exec_driver_sql(
                    "ALTER TABLE jobs ADD COLUMN cancelled_items INTEGER NOT NULL DEFAULT 0"
                )
            if "source_paths_json" not in existing_job_cols:
                conn.exec_driver_sql(
                    "ALTER TABLE jobs ADD COLUMN source_paths_json TEXT NOT NULL DEFAULT '[]'"
                )
            if "csv_export_state_json" not in existing_job_cols:
                conn.exec_driver_sql(
                    "ALTER TABLE jobs ADD COLUMN csv_export_state_json TEXT NOT NULL DEFAULT '{}'"
                )

        item_rows = conn.exec_driver_sql("PRAGMA table_info(job_items)").fetchall()
        existing_item_cols = {row[1] for row in item_rows}
        if existing_item_cols:
            if "platform_meta_json" not in existing_item_cols:
                conn.exec_driver_sql(
                    "ALTER TABLE job_items ADD COLUMN platform_meta_json TEXT NOT NULL DEFAULT '{}'"
                )
            if "size_bytes" not in existing_item_cols:
                conn.exec_driver_sql(
                    "ALTER TABLE job_items ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0"
                )


def init_db(target_engine=None) -> dict[str, int]:
    """Create all SQLModel tables, migrate additive columns, and run crash recovery."""
    active_engine = target_engine or get_engine()
    _ = JobLog.__tablename__
    SQLModel.metadata.create_all(active_engine)
    _ensure_schema_columns(active_engine)
    return recover_interrupted_jobs(active_engine)


create_db_and_tables = init_db


def get_session() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a short-lived SQLModel Session."""
    with Session(get_engine()) as session:
        yield session

"""SQLModel database models for RJ Auto Metadata SQLite WAL persistence.

Note: `from __future__ import annotations` is omitted so SQLAlchemy/SQLModel
resolves Relationship annotations directly at class definition time.
"""

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from enum import StrEnum

from sqlalchemy import Column, DateTime, ForeignKey, Integer, Text, TypeDecorator
from sqlmodel import Field, Relationship, SQLModel


def utc_now() -> datetime:
    """Return a timezone-aware UTC datetime."""
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator):
    """SQLAlchemy DateTime decorator storing UTC and returning UTC-aware datetimes."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)


class JobStatus(StrEnum):
    """Execution lifecycle states for a metadata batch job."""

    PENDING = "pending"
    RUNNING = "running"
    COMPLETED = "completed"
    PARTIAL_FAILED = "partial_failed"
    FAILED = "failed"
    STOPPING = "stopping"
    STOPPED = "stopped"
    INTERRUPTED = "interrupted"


class ItemStatus(StrEnum):
    """Per-asset processing lifecycle states within a batch job."""

    PENDING = "pending"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    SKIPPED = "skipped"
    CANCELLED = "cancelled"


def compute_job_rollup_from_counts(
    status_counts: Mapping[ItemStatus | str, int],
    *,
    active: bool = False,
    stopping: bool = False,
    stopped: bool = False,
    interrupted: bool = False,
    breaker_tripped: bool = False,
) -> tuple[JobStatus, dict[str, int]]:
    """Compute authoritative JobStatus and per-state item counts from aggregated status counts."""
    counts = {
        "total_items": 0,
        "pending_items": 0,
        "running_items": 0,
        "completed_items": 0,
        "failed_items": 0,
        "skipped_items": 0,
        "cancelled_items": 0,
    }
    for raw_status, raw_count in status_counts.items():
        cnt = max(0, int(raw_count or 0))
        if cnt <= 0:
            continue
        counts["total_items"] += cnt
        st_val = (
            raw_status.value
            if isinstance(raw_status, ItemStatus)
            else str(raw_status or "").strip().lower()
        )
        if st_val == ItemStatus.PENDING.value:
            counts["pending_items"] += cnt
        elif st_val == ItemStatus.RUNNING.value:
            counts["running_items"] += cnt
        elif st_val == ItemStatus.COMPLETED.value:
            counts["completed_items"] += cnt
        elif st_val == ItemStatus.FAILED.value:
            counts["failed_items"] += cnt
        elif st_val == ItemStatus.SKIPPED.value:
            counts["skipped_items"] += cnt
        elif st_val == ItemStatus.CANCELLED.value:
            counts["cancelled_items"] += cnt

    if active or counts["running_items"] > 0:
        status = JobStatus.STOPPING if stopping else JobStatus.RUNNING
    elif interrupted:
        status = JobStatus.INTERRUPTED
    elif stopped or (counts["cancelled_items"] > 0 and not breaker_tripped):
        if (
            counts["cancelled_items"] == 0
            and counts["failed_items"] == 0
            and counts["pending_items"] == 0
        ):
            status = JobStatus.COMPLETED
        else:
            status = JobStatus.STOPPED
    elif counts["failed_items"] > 0:
        if counts["completed_items"] > 0 or counts["skipped_items"] > 0:
            status = JobStatus.PARTIAL_FAILED
        else:
            status = JobStatus.FAILED
    elif counts["pending_items"] > 0:
        status = JobStatus.PENDING
    else:
        status = JobStatus.COMPLETED

    return status, counts


def compute_job_rollup(
    statuses: Sequence[ItemStatus],
    *,
    active: bool = False,
    stopping: bool = False,
    stopped: bool = False,
    interrupted: bool = False,
    breaker_tripped: bool = False,
) -> tuple[JobStatus, dict[str, int]]:
    """Compute authoritative JobStatus and per-state item counts from JobItem statuses."""
    grouped: dict[ItemStatus | str, int] = {}
    for st in statuses:
        grouped[st] = grouped.get(st, 0) + 1
    return compute_job_rollup_from_counts(
        grouped,
        active=active,
        stopping=stopping,
        stopped=stopped,
        interrupted=interrupted,
        breaker_tripped=breaker_tripped,
    )


class Job(SQLModel, table=True):
    """Batch metadata generation, ExifTool embedding, and CSV export job."""

    __tablename__ = "jobs"

    id: int | None = Field(default=None, primary_key=True)
    job_uid: str = Field(unique=True, index=True)
    label: str = Field(default="batch")
    input_dir: str = Field(default="")
    source_paths_json: str = Field(
        default="[]",
        sa_column=Column(Text, nullable=False, default="[]"),
    )
    output_dir: str = Field(default="")
    provider: str = Field(default="Gemini")
    model: str = Field(default="")
    status: JobStatus = Field(default=JobStatus.PENDING, index=True)
    total_items: int = Field(default=0)
    completed_items: int = Field(default=0)
    failed_items: int = Field(default=0)
    skipped_items: int = Field(default=0)
    cancelled_items: int = Field(default=0)
    csv_export_state_json: str = Field(
        default="{}",
        sa_column=Column(Text, nullable=False, default="{}"),
    )
    settings_snapshot_json: str = Field(
        default="{}",
        sa_column=Column(Text, nullable=False, default="{}"),
    )
    error_message: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    started_at: datetime | None = Field(
        default=None,
        sa_column=Column(UTCDateTime, nullable=True),
    )
    finished_at: datetime | None = Field(
        default=None,
        sa_column=Column(UTCDateTime, nullable=True),
    )
    created_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(UTCDateTime, nullable=False),
    )
    updated_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(UTCDateTime, nullable=False),
    )

    items: list["JobItem"] = Relationship(
        back_populates="job",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"},
    )
    logs: list["JobLog"] = Relationship(
        back_populates="job",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"},
    )


class JobItem(SQLModel, table=True):
    """Individual stock asset processed inside a Job."""

    __tablename__ = "job_items"

    id: int | None = Field(default=None, primary_key=True)
    job_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("jobs.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    source_path: str = Field(index=True)
    output_path: str | None = Field(default=None)
    filename: str
    extension: str = Field(default="")
    media_type: str = Field(default="image")
    size_bytes: int = Field(default=0)
    status: ItemStatus = Field(default=ItemStatus.PENDING, index=True)
    title: str = Field(default="")
    description: str = Field(default="")
    keywords_json: str = Field(
        default="[]",
        sa_column=Column(Text, nullable=False, default="[]"),
    )
    adobe_category_id: str = Field(default="")
    shutterstock_category: str = Field(default="")
    platform_meta_json: str = Field(
        default="{}",
        sa_column=Column(Text, nullable=False, default="{}"),
    )
    exif_status: str = Field(default="pending")
    retry_count: int = Field(default=0)
    error_code: str | None = Field(default=None)
    error_message: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    started_at: datetime | None = Field(
        default=None,
        sa_column=Column(UTCDateTime, nullable=True),
    )
    finished_at: datetime | None = Field(
        default=None,
        sa_column=Column(UTCDateTime, nullable=True),
    )
    created_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(UTCDateTime, nullable=False),
    )
    updated_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(UTCDateTime, nullable=False),
    )

    job: "Job" = Relationship(back_populates="items")


class JobLog(SQLModel, table=True):
    """Persisted per-job execution log line stored in SQLite WAL."""

    __tablename__ = "job_logs"

    id: int | None = Field(default=None, primary_key=True)
    job_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("jobs.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    job_uid: str = Field(default="", index=True)
    level: str = Field(default="INFO")
    message: str = Field(default="", sa_column=Column(Text, nullable=False, default=""))
    created_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(UTCDateTime, nullable=False, index=True),
    )

    job: "Job" = Relationship(back_populates="logs")


class AppSetting(SQLModel, table=True):
    """Key-value application configuration persisted in SQLite WAL."""

    __tablename__ = "settings"

    key: str = Field(primary_key=True)
    value: str = Field(default="", sa_column=Column(Text, nullable=False, default=""))
    updated_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(UTCDateTime, nullable=False),
    )

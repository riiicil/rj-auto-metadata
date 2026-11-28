"""SQLModel database models for RJ Auto Metadata SQLite WAL persistence.

Note: `from __future__ import annotations` is omitted so SQLAlchemy/SQLModel
resolves Relationship annotations directly at class definition time.
"""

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


class Job(SQLModel, table=True):
    """Batch metadata generation, ExifTool embedding, and CSV export job."""

    __tablename__ = "jobs"

    id: int | None = Field(default=None, primary_key=True)
    job_uid: str = Field(unique=True, index=True)
    label: str = Field(default="batch")
    input_dir: str = Field(default="")
    output_dir: str = Field(default="")
    provider: str = Field(default="Gemini")
    model: str = Field(default="")
    status: JobStatus = Field(default=JobStatus.PENDING, index=True)
    total_items: int = Field(default=0)
    completed_items: int = Field(default=0)
    failed_items: int = Field(default=0)
    skipped_items: int = Field(default=0)
    cancelled_items: int = Field(default=0)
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
    status: ItemStatus = Field(default=ItemStatus.PENDING, index=True)
    title: str = Field(default="")
    description: str = Field(default="")
    keywords_json: str = Field(
        default="[]",
        sa_column=Column(Text, nullable=False, default="[]"),
    )
    adobe_category_id: str = Field(default="")
    shutterstock_category: str = Field(default="")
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


class AppSetting(SQLModel, table=True):
    """Key-value application configuration persisted in SQLite WAL."""

    __tablename__ = "settings"

    key: str = Field(primary_key=True)
    value: str = Field(default="", sa_column=Column(Text, nullable=False, default=""))
    updated_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(UTCDateTime, nullable=False),
    )

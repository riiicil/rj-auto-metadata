"""Pydantic v2 API schemas with UTC 'Z' serialization and strict settings validation."""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, field_validator

CANONICAL_EXPORT_PLATFORMS: tuple[str, ...] = (
    "adobe_stock",
    "shutterstock",
    "123rf",
    "vecteezy",
    "depositphotos",
    "miricanvas",
)


def format_utc_iso(dt: datetime) -> str:
    """Serialize datetime as UTC ISO 8601 string ending with 'Z'."""
    utc_dt = dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    return utc_dt.isoformat().replace("+00:00", "Z")


UTCDateTimeOut = Annotated[
    datetime,
    PlainSerializer(format_utc_iso, return_type=str, when_used="json"),
]

# Legacy v3 keys explicitly dropped during v4 migration and rejected on save.
DEAD_LEGACY_SETTING_KEYS: frozenset[str] = frozenset(
    {
        "processed_cache",
        "processed_cache.json",
        "completion_counter",
        "installation_id",
        "analytics_enabled",
        "api_key_paid",
        "console_visible",
        "show_api_keys",
        "api_keys",
        "config_version",
        "last_saved",
        "theme",
    }
)


def _normalize_string_list_map(raw: Any) -> dict[str, list[str]]:
    if not isinstance(raw, dict):
        raise ValueError("Expected a provider dictionary mapping names to string lists.")
    cleaned: dict[str, list[str]] = {}
    for key, values in raw.items():
        name = str(key or "").strip()
        if not name:
            continue
        if isinstance(values, str):
            items = [ln.strip() for ln in values.replace(",", "\n").splitlines() if ln.strip()]
        elif isinstance(values, list):
            items = [str(item).strip() for item in values if str(item).strip()]
        else:
            raise ValueError(f"Expected a list of strings for provider '{name}'.")
        cleaned[name] = items
    return cleaned


class AppSettingsSchema(BaseModel):
    """Authoritative v4 application configuration persisted across SQLite settings."""

    model_config = ConfigDict(extra="ignore")

    # Folders and execution controls
    input_dir: str = ""
    output_dir: str = ""
    delay: int = Field(default=10, ge=0, le=3600)
    workers: int = Field(default=3, ge=1, le=100)
    rename: bool = False
    auto_kategori: bool = True
    auto_foldering: bool = False
    auto_retry: bool = True
    embedding: Literal["Enable", "Disable"] = "Enable"
    embed_png_xmp: bool = False
    move_processed_originals: bool = False
    skip_move_originals_confirm: bool = False
    country_123rf: str = Field(default="ID", max_length=10)
    auto_export_csv: bool = True
    csv_export_platforms: list[str] = Field(
        default_factory=lambda: list(CANONICAL_EXPORT_PLATFORMS)
    )

    # Provider and model selection (empty model fails fast; zero hardcoded fallback models)
    provider: str = "Gemini"
    custom_base_url: str = ""
    model: str = ""
    api_keys_by_provider: dict[str, list[str]] = Field(default_factory=dict)
    models_by_provider: dict[str, list[str]] = Field(default_factory=dict)
    selected_model_by_provider: dict[str, str] = Field(default_factory=dict)

    # Prompt and metadata bounds
    keyword_count: int = Field(default=49, ge=5, le=50)
    priority: Literal["Detailed", "Balanced", "Less", "Custom"] = "Detailed"
    hint: str = Field(default="", max_length=2000)
    custom_instruction: str = Field(default="", max_length=4000)
    inject_keywords: str = Field(default="", max_length=2000)
    title_min_words: int = Field(default=6, ge=1, le=50)
    title_max_chars: int = Field(default=180, ge=20, le=300)
    desc_min_words: int = Field(default=6, ge=1, le=100)
    desc_max_chars: int = Field(default=180, ge=20, le=1000)
    custom_title_min: int = Field(default=6, ge=1, le=50)
    custom_title_max: int = Field(default=180, ge=20, le=300)
    custom_desc_min: int = Field(default=6, ge=1, le=100)
    custom_desc_max: int = Field(default=180, ge=20, le=1000)

    # Pipeline compliance & Editorial batch defaults
    auto_detect_mature_nudity: bool = False
    editorial_content: bool = False
    editorial_location: str = Field(default="", max_length=200)
    editorial_date: str = Field(default="", max_length=20)

    # Media prep vision defaults (single-pass resize quality)
    vision_max_edge_px: int = Field(default=1024, ge=512, le=2048)
    vision_jpeg_quality: int = Field(default=82, ge=50, le=95)

    @field_validator(
        "input_dir",
        "output_dir",
        "provider",
        "custom_base_url",
        "model",
        "hint",
        "custom_instruction",
        "inject_keywords",
        "editorial_location",
        "editorial_date",
        mode="before",
    )
    @classmethod
    def _clean_text(cls, value: Any) -> str:
        if value is None:
            return ""
        return str(value).strip()

    @field_validator("editorial_date")
    @classmethod
    def _validate_editorial_date(cls, value: str) -> str:
        cleaned = str(value or "").strip()
        if not cleaned:
            return ""
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", cleaned):
            raise ValueError("editorial_date must be formatted as YYYY-MM-DD.")
        try:
            date.fromisoformat(cleaned)
        except ValueError as exc:
            raise ValueError("editorial_date is not a valid calendar date.") from exc
        return cleaned

    @field_validator("country_123rf", mode="before")
    @classmethod
    def _clean_country_123rf(cls, value: Any) -> str:
        cleaned = str(value or "").strip().upper()
        return cleaned or "ID"

    @field_validator("csv_export_platforms", mode="before")
    @classmethod
    def _clean_csv_export_platforms(cls, value: Any) -> list[str]:
        if value is None:
            return list(CANONICAL_EXPORT_PLATFORMS)
        if isinstance(value, str):
            raw_items = [ln.strip() for ln in value.replace(",", "\n").splitlines() if ln.strip()]
        elif isinstance(value, (list, tuple, set)):
            raw_items = [str(item or "").strip() for item in value]
        else:
            raise ValueError("csv_export_platforms must be a list of supported platform IDs.")

        valid_set = set(CANONICAL_EXPORT_PLATFORMS)
        cleaned: list[str] = []
        for item in raw_items:
            key = item.lower()
            if not key:
                continue
            if key not in valid_set:
                raise ValueError(
                    f"Unsupported CSV platform '{item}'. Expected one of: {', '.join(CANONICAL_EXPORT_PLATFORMS)}."
                )
            if key not in cleaned:
                cleaned.append(key)
        return cleaned

    @field_validator("api_keys_by_provider", "models_by_provider", mode="before")
    @classmethod
    def _clean_list_maps(cls, value: Any) -> dict[str, list[str]]:
        if value is None:
            return {}
        return _normalize_string_list_map(value)

    @field_validator("selected_model_by_provider", mode="before")
    @classmethod
    def _clean_selected_models(cls, value: Any) -> dict[str, str]:
        if value is None:
            return {}
        if not isinstance(value, dict):
            raise ValueError("selected_model_by_provider must be a provider-to-model mapping.")
        return {
            str(k).strip(): str(v or "").strip()
            for k, v in value.items()
            if str(k or "").strip()
        }


DEFAULT_SETTINGS: dict[str, Any] = AppSettingsSchema().model_dump()


class SettingsSaveResponse(BaseModel):
    """Response payload for PUT /api/settings (always secret-masked)."""

    status: str = "ok"
    saved_keys: list[str] = Field(default_factory=list)
    dropped_keys: list[str] = Field(default_factory=list)
    settings: dict[str, Any] = Field(default_factory=dict)


class SettingsResetResponse(BaseModel):
    """Response payload for POST /api/settings/reset."""

    status: str = "ok"
    settings: dict[str, Any] = Field(default_factory=dict)


class FactoryResetResponse(BaseModel):
    """Response payload for POST /api/system/factory-reset."""

    status: str = "ok"
    settings: dict[str, Any] = Field(default_factory=dict)
    dependencies: dict[str, Any] = Field(default_factory=dict)
    downloads: dict[str, Any] = Field(default_factory=dict)
    wiped_dirs: list[str] = Field(default_factory=list)


class RevealKeysRequest(BaseModel):
    """Request payload for authenticated on-demand key reveal for one provider."""

    provider: str = Field(..., min_length=1, max_length=100)

    @field_validator("provider", mode="before")
    @classmethod
    def _clean_provider(cls, value: Any) -> str:
        return str(value or "").strip()


class RevealKeysResponse(BaseModel):
    """Response payload for POST /api/settings/reveal-keys (never logged)."""

    provider: str
    api_keys: list[str] = Field(default_factory=list)
    count: int = 0


class ProviderInfoOut(BaseModel):
    """Provider preset descriptor combined with saved credential/model state."""

    id: str
    name: str
    base_url: str
    requires_api_key: bool
    supports_custom_url: bool
    is_custom: bool
    has_saved_keys: bool = False
    saved_key_count: int = 0
    selected_model: str = ""
    cached_models_count: int = 0


class ProviderListResponse(BaseModel):
    """Response payload for GET /api/providers."""

    providers: list[ProviderInfoOut] = Field(default_factory=list)


class ProviderModelsRequest(BaseModel):
    """Request payload for POST /api/providers/models."""

    provider: str
    base_url: str | None = None
    api_keys: list[str] | str | None = None
    show_all: bool = False


class ProviderModelsResponse(BaseModel):
    """Response payload for POST /api/providers/models."""

    provider: str
    show_all: bool = False
    models: list[str] = Field(default_factory=list)
    recommended_models: list[str] = Field(default_factory=list)
    displayed_models: list[str] = Field(default_factory=list)
    total_count: int = 0
    recommended_count: int = 0
    model_limits: dict[str, dict[str, int]] = Field(default_factory=dict)


class VerifyKeysRequest(BaseModel):
    """Request payload for POST /api/providers/verify-keys."""

    provider: str
    base_url: str | None = None
    api_keys: list[str] | str | None = None
    model: str | None = None


class KeyVerificationItem(BaseModel):
    """Masked verification status for a single API key."""

    index: int
    masked_key: str
    valid: bool
    http_status: int
    status_code: str
    message: str


class VerifyKeysResponse(BaseModel):
    """Response payload for POST /api/providers/verify-keys."""

    provider: str
    total: int = 0
    valid_count: int = 0
    invalid_count: int = 0
    results: list[KeyVerificationItem] = Field(default_factory=list)


class ValidateFoldersRequest(BaseModel):
    """Request payload for folder preflight validation."""

    input_dir: str = ""
    output_dir: str = ""
    recursive: bool = False

    @field_validator("input_dir", "output_dir", mode="before")
    @classmethod
    def _strip_dir(cls, value: Any) -> str:
        return str(value or "").strip()


class MediaFileEntry(BaseModel):
    """Single discovered media entry returned in folder inventory preview."""

    path: str
    filename: str
    extension: str
    media_type: str
    size_bytes: int = 0


class FolderInventoryOut(BaseModel):
    """Aggregated counts of supported and unsupported files in input_dir."""

    total_files: int = 0
    supported_files: int = 0
    images: int = 0
    vectors: int = 0
    videos: int = 0
    unsupported: int = 0
    by_extension: dict[str, int] = Field(default_factory=dict)
    requires_ghostscript: bool = False
    requires_ffmpeg: bool = False


class ValidateFoldersResponse(BaseModel):
    """Response payload for POST /api/folders/validate and /api/system/validate-folders."""

    valid: bool
    input_exists: bool = False
    input_readable: bool = False
    output_writable: bool = False
    same_directory: bool = False
    input_dir: str = ""
    output_dir: str = ""
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    inventory: FolderInventoryOut = Field(default_factory=FolderInventoryOut)
    sample_files: list[MediaFileEntry] = Field(default_factory=list)


class InspectSourcesRequest(BaseModel):
    """Request payload for inspecting multi-source files and/or folders."""

    source_paths: list[str] = Field(default_factory=list)
    output_dir: str = ""
    recursive: bool = False

    @field_validator("source_paths", mode="before")
    @classmethod
    def _clean_source_paths(cls, value: Any) -> list[str]:
        if value is None:
            return []
        if isinstance(value, str):
            raw_list = [ln.strip() for ln in value.splitlines() if ln.strip()]
        elif isinstance(value, (list, tuple)):
            raw_list = [str(item or "").strip() for item in value if str(item or "").strip()]
        else:
            raise ValueError("source_paths must be a list of file or folder paths.")
        return raw_list

    @field_validator("output_dir", mode="before")
    @classmethod
    def _strip_out_dir(cls, value: Any) -> str:
        return str(value or "").strip()


class InspectSourcesResponse(BaseModel):
    """Response payload for POST /api/folders/inspect-sources."""

    valid: bool
    output_writable: bool = False
    source_paths: list[str] = Field(default_factory=list)
    output_dir: str = ""
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    inventory: FolderInventoryOut = Field(default_factory=FolderInventoryOut)
    files: list[MediaFileEntry] = Field(default_factory=list)


class CreateJobRequest(BaseModel):
    """Request payload for creating and optionally starting a batch job."""

    input_dir: str | None = None
    source_paths: list[str] | None = None
    output_dir: str | None = None
    label: str | None = None
    recursive: bool = False
    auto_start: bool = True
    settings_override: dict[str, Any] | None = None


class StopJobRequest(BaseModel):
    """Request payload for two-stage Graceful vs Force stop."""

    mode: Literal["graceful", "force"] = "graceful"


class RetryJobRequest(BaseModel):
    """Request payload for retrying failed/cancelled items of a job."""

    include_cancelled: bool = False
    auto_start: bool = True
    settings_override: dict[str, Any] | None = None


class JobCountsOut(BaseModel):
    """Authoritative item status breakdown for a job."""

    total_items: int = 0
    pending_items: int = 0
    running_items: int = 0
    completed_items: int = 0
    failed_items: int = 0
    skipped_items: int = 0
    cancelled_items: int = 0


class JobOut(BaseModel):
    """Serialized Job summary returned by job endpoints."""

    id: int
    job_uid: str
    label: str
    input_dir: str
    source_paths: list[str] = Field(default_factory=list)
    output_dir: str
    provider: str
    model: str
    status: str
    total_items: int = 0
    completed_items: int = 0
    failed_items: int = 0
    skipped_items: int = 0
    cancelled_items: int = 0
    counts: JobCountsOut = Field(default_factory=JobCountsOut)
    error_message: str | None = None
    started_at: UTCDateTimeOut | None = None
    finished_at: UTCDateTimeOut | None = None
    created_at: UTCDateTimeOut
    updated_at: UTCDateTimeOut


class JobListResponse(BaseModel):
    """Paginated job listing response."""

    jobs: list[JobOut] = Field(default_factory=list)
    total: int = 0
    limit: int = 50
    offset: int = 0


class JobItemOut(BaseModel):
    """Serialized JobItem metadata and processing status."""

    id: int
    job_id: int
    source_path: str
    output_path: str | None = None
    filename: str
    extension: str
    media_type: str
    size_bytes: int = 0
    status: str
    title: str = ""
    description: str = ""
    keywords: list[str] = Field(default_factory=list)
    adobe_category_id: str = ""
    shutterstock_category: str = ""
    platform_meta: dict[str, str] = Field(default_factory=dict)
    exif_status: str = "pending"
    retry_count: int = 0
    error_code: str | None = None
    error_message: str | None = None
    started_at: UTCDateTimeOut | None = None
    finished_at: UTCDateTimeOut | None = None
    created_at: UTCDateTimeOut
    updated_at: UTCDateTimeOut


class JobItemPatchRequest(BaseModel):
    """Partial update payload for editing persisted SQLite item metadata."""

    title: str | None = None
    description: str | None = None
    keywords: list[str] | str | None = None
    adobe_category_id: str | None = None
    shutterstock_category: str | None = None
    platform_meta: dict[str, str | None] | None = None
    re_embed_exif: bool = False

    @field_validator("platform_meta", mode="before")
    @classmethod
    def _clean_platform_meta(cls, value: Any) -> dict[str, str | None] | None:
        if value is None:
            return None
        if not isinstance(value, dict):
            raise ValueError("platform_meta must be a JSON object mapping string keys to string or null values.")
        cleaned: dict[str, str | None] = {}
        for raw_key, raw_val in value.items():
            key = str(raw_key or "").strip()
            if not key:
                continue
            if raw_val is None:
                cleaned[key] = None
            else:
                cleaned[key] = str(raw_val).strip()
        return cleaned


class DeleteAssetResponse(BaseModel):
    """Response payload for DELETE /api/assets/{item_id}."""

    deleted: bool = True
    item_id: int
    job_id: int
    job: JobOut | None = None


class BulkDeleteAssetsRequest(BaseModel):
    """Request payload for POST /api/assets/bulk-delete."""

    item_ids: list[int] = Field(default_factory=list)


class BulkDeleteAssetsResponse(BaseModel):
    """Response payload for POST /api/assets/bulk-delete."""

    deleted_ids: list[int] = Field(default_factory=list)
    missing_ids: list[int] = Field(default_factory=list)
    deleted_count: int = 0
    updated_jobs: list[JobOut] = Field(default_factory=list)


class BulkPatchPayload(BaseModel):
    """Partial metadata updates applied atomically across multiple ``JobItem`` rows."""

    title: str | None = None
    description: str | None = None
    keywords: list[str] | str | None = None
    replace_keywords: list[str] | str | None = None
    add_keywords: list[str] | str | None = None
    remove_keywords: list[str] | str | None = None
    adobe_category_id: str | None = None
    shutterstock_category: str | None = None
    platform_meta: dict[str, str | None] | None = None

    @field_validator("platform_meta", mode="before")
    @classmethod
    def _clean_platform_meta(cls, value: Any) -> dict[str, str | None] | None:
        return JobItemPatchRequest._clean_platform_meta(value)


class BulkPatchAssetsRequest(BaseModel):
    """Request payload for POST /api/assets/bulk-patch."""

    item_ids: list[int] = Field(default_factory=list)
    patch: BulkPatchPayload = Field(default_factory=BulkPatchPayload)


class BulkPatchAssetsResponse(BaseModel):
    """Response payload for POST /api/assets/bulk-patch."""

    updated_ids: list[int] = Field(default_factory=list)
    missing_ids: list[int] = Field(default_factory=list)
    updated_count: int = 0
    items: list[JobItemOut] = Field(default_factory=list)


class BulkReEmbedExifRequest(BaseModel):
    """Request payload for POST /api/assets/bulk-reembed-exif."""

    item_ids: list[int] = Field(default_factory=list)


class BulkReEmbedExifResponse(BaseModel):
    """Response payload for POST /api/assets/bulk-reembed-exif."""

    total: int = 0
    embedded: int = 0
    skipped: int = 0
    failed: int = 0
    missing_ids: list[int] = Field(default_factory=list)
    items: list[JobItemOut] = Field(default_factory=list)


class ReEmbedExifResponse(BaseModel):
    """Response payload for explicit POST /api/assets/{item_id}/re-embed."""

    item: JobItemOut
    exif_ok: bool
    exif_status: str
    error: str | None = None


class JobDetailResponse(BaseModel):
    """Detailed Job payload paired with its JobItem rows."""

    job: JobOut
    items: list[JobItemOut] = Field(default_factory=list)
    total_items: int = 0


class AssetListResponse(BaseModel):
    """Paginated global asset listing across jobs."""

    items: list[JobItemOut] = Field(default_factory=list)
    total: int = 0
    limit: int = 100
    offset: int = 0


class ExportJobRequest(BaseModel):
    """Optional override parameters when exporting/re-exporting job CSVs."""

    output_dir: str | None = None
    platforms: list[str] | None = None
    auto_category: bool | None = None
    max_keywords: int | None = Field(default=None, ge=1, le=50)
    country_123rf: str | None = Field(default=None, max_length=10)


class PlatformCsvOutcomeOut(BaseModel):
    """Per-platform CSV write status returned in ExportJobResponse."""

    platform: str
    filename: str
    path: str
    ok: bool
    row_count: int = 0
    skipped: bool = False
    error: str | None = None
    error_type: str | None = None


class ExportJobResponse(BaseModel):
    """Aggregated 6-platform CSV export result."""

    ok: bool
    job_id: int
    output_dir: str
    failed_platforms: list[str] = Field(default_factory=list)
    exported_files: dict[str, str] = Field(default_factory=dict)
    outcomes: dict[str, PlatformCsvOutcomeOut] = Field(default_factory=dict)


class ExportPlatformInfoOut(BaseModel):
    """Platform CSV schema metadata."""

    id: str
    filename: str
    headers: list[str] = Field(default_factory=list)
    supported_extensions: list[str] = Field(default_factory=list)


class ExportPlatformsResponse(BaseModel):
    """Response payload for GET /api/exports/platforms."""

    platforms: list[ExportPlatformInfoOut] = Field(default_factory=list)


class ExportFileStatusOut(BaseModel):
    """Existing CSV file inspection entry for GET /api/exports/{job_id}."""

    platform: str
    filename: str
    path: str
    exists: bool
    size_bytes: int = 0
    exported_at: str | None = None
    needs_reexport: bool = False
    compatible_count: int = 0
    total_completed: int = 0


class ExportFilesStatusResponse(BaseModel):
    """Response payload for GET /api/exports/{job_id}."""

    job_id: int
    output_dir: str
    files: list[ExportFileStatusOut] = Field(default_factory=list)


class JobLogEntryOut(BaseModel):
    """Serialized historical or live job execution log entry."""

    id: int | None = None
    job_id: str = ""
    db_job_id: int | None = None
    level: str = "INFO"
    timestamp: str = ""
    created_at: UTCDateTimeOut | None = None
    message: str = ""
    source: Literal["sqlite", "disk"] = "sqlite"


class JobLogsResponse(BaseModel):
    """Chronological job log entries returned by GET /api/logs and GET /api/jobs/{id}/logs."""

    logs: list[JobLogEntryOut] = Field(default_factory=list)
    total: int = 0
    job_id: int | None = None
    source: Literal["sqlite", "disk", "mixed", "empty"] = "empty"

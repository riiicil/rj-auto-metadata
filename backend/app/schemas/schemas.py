"""Pydantic v2 API schemas with UTC 'Z' serialization and strict settings validation."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, field_validator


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
    workers: int = Field(default=3, ge=1, le=32)
    rename: bool = False
    auto_kategori: bool = True
    auto_foldering: bool = False
    auto_retry: bool = True
    embedding: Literal["Enable", "Disable"] = "Enable"
    embed_png_xmp: bool = False
    move_processed_originals: bool = False
    country_123rf: str = Field(default="ID", max_length=10)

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
        mode="before",
    )
    @classmethod
    def _clean_text(cls, value: Any) -> str:
        if value is None:
            return ""
        return str(value).strip()

    @field_validator("country_123rf", mode="before")
    @classmethod
    def _clean_country_123rf(cls, value: Any) -> str:
        cleaned = str(value or "").strip().upper()
        return cleaned or "ID"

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


class LegacyImportRequest(BaseModel):
    """Optional path/overwrite controls for opt-in legacy config.json import."""

    source_path: str | None = None
    overwrite: bool = False


class LegacyImportResponse(BaseModel):
    """Result summary for opt-in legacy v3 config.json import."""

    imported: bool
    source_path: str
    imported_keys: list[str] = Field(default_factory=list)
    dropped_keys: list[str] = Field(default_factory=list)
    settings: dict[str, Any] = Field(default_factory=dict)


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

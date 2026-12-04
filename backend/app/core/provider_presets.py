"""Provider preset registry with zero hardcoded fallback model IDs."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.core.errors import AiClientError


@dataclass(frozen=True)
class ProviderPreset:
    """Configuration metadata for an OpenAI-compatible AI provider."""

    id: str
    name: str
    base_url: str
    requires_api_key: bool = True
    supports_custom_url: bool = False
    is_custom: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "base_url": self.base_url,
            "requires_api_key": self.requires_api_key,
            "supports_custom_url": self.supports_custom_url,
            "is_custom": self.is_custom,
        }


PROVIDER_PRESETS: tuple[ProviderPreset, ...] = (
    ProviderPreset(
        id="gemini",
        name="Gemini",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
    ),
    ProviderPreset(
        id="openai",
        name="OpenAI",
        base_url="https://api.openai.com/v1",
    ),
    ProviderPreset(
        id="openrouter",
        name="OpenRouter",
        base_url="https://openrouter.ai/api/v1",
    ),
    ProviderPreset(
        id="koboillm",
        name="KoboiLLM",
        base_url="https://api.koboillm.com/v1",
    ),
    ProviderPreset(
        id="aivene",
        name="Aivene",
        base_url="https://api.aivene.com/v1",
    ),
    ProviderPreset(
        id="custom",
        name="Custom",
        base_url="",
        requires_api_key=False,
        supports_custom_url=True,
        is_custom=True,
    ),
)

REMOVED_LEGACY_PROVIDERS: frozenset[str] = frozenset({"groq", "mistral", "blackbox", "ilabs"})

_PRESETS_BY_KEY: dict[str, ProviderPreset] = {}
for _preset in PROVIDER_PRESETS:
    _PRESETS_BY_KEY[_preset.id.lower()] = _preset
    _PRESETS_BY_KEY[_preset.name.lower()] = _preset


def normalize_legacy_provider(provider: str, custom_base_url: str = "") -> str:
    """Normalize removed legacy provider names to 'Custom' (if custom URL set) or 'Gemini'."""
    raw = str(provider or "").strip()
    if not raw:
        return "Gemini"
    preset = _PRESETS_BY_KEY.get(raw.lower())
    if preset is not None:
        return preset.name
    if raw.lower() in REMOVED_LEGACY_PROVIDERS:
        return "Custom" if str(custom_base_url or "").strip() else "Gemini"
    return raw


def get_provider_preset(provider: str) -> ProviderPreset:
    """Resolve a provider preset by name or ID (strict, zero silent fallback)."""
    key = str(provider or "").strip().lower()
    preset = _PRESETS_BY_KEY.get(key)
    if preset is None:
        raise AiClientError(
            f"Unsupported AI provider '{provider}'.",
            code="PROVIDER_NOT_CONFIGURED",
        )
    return preset


def resolve_provider_base_url(provider: str, custom_base_url: str = "") -> str:
    """Resolve the active base URL for a preset or fail fast when Custom URL is blank."""
    preset = get_provider_preset(provider)
    if preset.is_custom:
        cleaned = (custom_base_url or "").strip()
        if not cleaned:
            raise AiClientError(
                "Custom provider requires a valid Base URL.",
                code="CUSTOM_BASE_URL_REQUIRED",
            )
        return cleaned
    return preset.base_url


def list_provider_presets() -> list[dict[str, Any]]:
    """Return all supported provider presets in canonical display order."""
    return [preset.to_dict() for preset in PROVIDER_PRESETS]

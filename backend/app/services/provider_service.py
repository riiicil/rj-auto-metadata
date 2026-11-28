"""Service layer bridging persisted provider settings with the universal AI gateway."""

from __future__ import annotations

from typing import Any

import httpx

from app.core.ai_client import (
    fetch_provider_models,
    parse_api_keys,
    verify_provider_api_keys,
)
from app.core.provider_presets import (
    PROVIDER_PRESETS,
    get_provider_preset,
)
from app.core.security import unmask_preserved_secrets


def list_providers_with_status(settings: dict[str, Any]) -> list[dict[str, Any]]:
    """Combine static provider presets with saved key/model summary from settings."""
    keys_map = settings.get("api_keys_by_provider") or {}
    models_map = settings.get("models_by_provider") or {}
    selected_map = settings.get("selected_model_by_provider") or {}
    custom_url = str(settings.get("custom_base_url") or "")

    items: list[dict[str, Any]] = []
    for preset in PROVIDER_PRESETS:
        saved_keys = parse_api_keys(keys_map.get(preset.name) or keys_map.get(preset.id) or [])
        saved_models = models_map.get(preset.name) or models_map.get(preset.id) or []
        selected = str(
            selected_map.get(preset.name) or selected_map.get(preset.id) or ""
        ).strip()
        if not selected and str(settings.get("provider") or "").strip().lower() == preset.id:
            selected = str(settings.get("model") or "").strip()

        entry = preset.to_dict()
        if preset.is_custom and custom_url:
            entry["base_url"] = custom_url
        entry["has_saved_keys"] = len(saved_keys) > 0
        entry["saved_key_count"] = len(saved_keys)
        entry["selected_model"] = selected
        entry["cached_models_count"] = len(saved_models) if isinstance(saved_models, list) else 0
        items.append(entry)
    return items


def resolve_effective_keys(
    provider: str,
    incoming_keys: list[str] | str | None,
    stored_settings: dict[str, Any],
) -> list[str]:
    """Resolve plaintext keys from request payload, unmasking placeholders against stored keys."""
    preset = get_provider_preset(provider)
    keys_map = stored_settings.get("api_keys_by_provider") or {}
    existing = parse_api_keys(keys_map.get(preset.name) or keys_map.get(preset.id) or [])

    if incoming_keys is None:
        return existing

    if isinstance(incoming_keys, str):
        parsed_in = parse_api_keys(incoming_keys)
        if not parsed_in:
            return existing
        resolved = unmask_preserved_secrets(parsed_in, existing)
        return parse_api_keys(resolved)

    if isinstance(incoming_keys, list):
        if not incoming_keys:
            return existing
        resolved = unmask_preserved_secrets(incoming_keys, existing)
        return parse_api_keys(resolved)

    return existing


def _resolve_custom_base_url(
    provider: str,
    base_url: str | None,
    stored_settings: dict[str, Any],
) -> str:
    preset = get_provider_preset(provider)
    if not preset.is_custom:
        return preset.base_url
    cleaned = (base_url or "").strip()
    if cleaned:
        return cleaned
    return str(stored_settings.get("custom_base_url") or "").strip()


async def fetch_models_service(
    *,
    provider: str,
    stored_settings: dict[str, Any],
    base_url: str | None = None,
    api_keys: list[str] | str | None = None,
    show_all: bool = False,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Fetch and filter models for a provider using request or saved credentials."""
    preset = get_provider_preset(provider)
    effective_keys = resolve_effective_keys(preset.name, api_keys, stored_settings)
    effective_base_url = _resolve_custom_base_url(preset.name, base_url, stored_settings)

    result = await fetch_provider_models(
        provider=preset.name,
        base_url=effective_base_url,
        api_keys=effective_keys,
        show_all=show_all,
        transport=transport,
    )
    return {
        "provider": preset.name,
        "show_all": show_all,
        **result,
    }


async def verify_keys_service(
    *,
    provider: str,
    stored_settings: dict[str, Any],
    base_url: str | None = None,
    api_keys: list[str] | str | None = None,
    model: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Verify API keys for a provider and return masked per-key status summaries."""
    preset = get_provider_preset(provider)
    effective_keys = resolve_effective_keys(preset.name, api_keys, stored_settings)
    effective_base_url = _resolve_custom_base_url(preset.name, base_url, stored_settings)

    selected_map = stored_settings.get("selected_model_by_provider") or {}
    effective_model = (model or "").strip() or str(
        selected_map.get(preset.name) or selected_map.get(preset.id) or ""
    ).strip()

    results = await verify_provider_api_keys(
        provider=preset.name,
        base_url=effective_base_url,
        api_keys=effective_keys,
        model=effective_model or None,
        transport=transport,
    )
    valid_count = sum(1 for item in results if item.get("valid"))
    return {
        "provider": preset.name,
        "total": len(results),
        "valid_count": valid_count,
        "invalid_count": len(results) - valid_count,
        "results": results,
    }

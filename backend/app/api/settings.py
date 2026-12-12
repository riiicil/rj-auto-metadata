"""Settings persistence endpoints with masked secrets and SSRF guard."""

from __future__ import annotations

import json
from copy import deepcopy
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException, Response
from pydantic import ValidationError
from sqlmodel import Session, select

from app.core.ai_client import parse_api_keys
from app.core.ai_prompt import (
    CUSTOM_BOUNDS_FIELD_PAIRS,
    normalize_priority,
    sync_custom_bounds_override,
)
from app.core.errors import AiClientError
from app.core.logger import emit_system_log
from app.core.provider_presets import (
    REMOVED_LEGACY_PROVIDERS,
    get_provider_preset,
    normalize_legacy_provider,
)
from app.core.runtime_locks import LIFECYCLE_LOCK
from app.core.security import (
    SECRET_FIELD_KEYS,
    MaskedSecretInputError,
    SafeStorageUnavailableError,
    assert_no_bullet_mask_secrets,
    compute_api_key_lengths_by_provider,
    decrypt_settings_secrets_with_status,
    encrypt_settings_secrets,
    get_safe_storage_status,
    mask_settings_secrets,
    normalize_provider_key_map,
    reset_safe_storage_runtime_state,
    unmask_preserved_secrets,
    validate_ai_base_url,
)
from app.db.database import get_session
from app.db.models import AppSetting, Job, JobStatus, utc_now
from app.schemas.schemas import (
    DEAD_LEGACY_SETTING_KEYS,
    DEFAULT_SETTINGS,
    AppSettingsSchema,
    RevealKeysRequest,
    RevealKeysResponse,
    SettingsResetResponse,
    SettingsSaveResponse,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])

_VALID_SETTING_KEYS = frozenset(AppSettingsSchema.model_fields.keys())
_READ_ONLY_COMPUTED_SETTING_KEYS = frozenset({"api_key_lengths_by_provider", "safe_storage_status"})


def _load_stored_settings_raw(db: Session) -> dict[str, Any]:
    """Load persisted settings merged with defaults while preserving enc:v1: secrets."""
    result = deepcopy(DEFAULT_SETTINGS)
    records = db.exec(select(AppSetting)).all()
    for record in records:
        if record.key in DEAD_LEGACY_SETTING_KEYS or record.key not in _VALID_SETTING_KEYS:
            continue
        try:
            result[record.key] = json.loads(record.value)
        except (ValueError, TypeError):
            result[record.key] = record.value

    raw_provider = str(result.get("provider") or "").strip()
    if raw_provider.lower() in REMOVED_LEGACY_PROVIDERS:
        fallback_provider = normalize_legacy_provider(
            raw_provider, str(result.get("custom_base_url") or "")
        )
        result["provider"] = fallback_provider
        result["model"] = _resolve_synced_provider_model(
            fallback_provider, result.get("selected_model_by_provider")
        )
    return result


def _serialize_masked_settings(decrypted_settings: dict[str, Any]) -> dict[str, Any]:
    """Return masked settings paired with non-sensitive per-key length and safeStorage metadata."""
    masked = mask_settings_secrets(decrypted_settings)
    masked["api_key_lengths_by_provider"] = compute_api_key_lengths_by_provider(decrypted_settings)
    masked["safe_storage_status"] = get_safe_storage_status()
    return masked


def load_merged_settings(db: Session, *, decrypt: bool = True) -> dict[str, Any]:
    """Load effective settings, decrypting secrets sealed with RJ_SAFE_STORAGE_KEY if requested."""
    raw = _load_stored_settings_raw(db)
    if decrypt:
        decrypted, _ = decrypt_settings_secrets_with_status(raw)
        return decrypted
    return raw


def _validate_base_urls_in_payload(payload: dict[str, Any]) -> None:
    custom_url = payload.get("custom_base_url")
    if isinstance(custom_url, str) and custom_url.strip():
        validate_ai_base_url(custom_url)


def _resolve_synced_provider_model(
    provider_name: str,
    selected_map: Any,
) -> str:
    if not isinstance(selected_map, dict):
        return ""
    candidates: list[str] = [str(provider_name or "").strip()]
    try:
        preset = get_provider_preset(str(provider_name or ""))
        candidates.extend([preset.name, preset.id])
    except AiClientError:
        pass
    for cand in candidates:
        if cand and str(selected_map.get(cand) or "").strip():
            return str(selected_map.get(cand) or "").strip()
    lower_cands = {c.lower() for c in candidates if c}
    for key, val in selected_map.items():
        if str(key or "").strip().lower() in lower_cands and str(val or "").strip():
            return str(val or "").strip()
    return ""


def _persist_validated_settings(
    db: Session,
    updates: dict[str, Any],
    *,
    current_decrypted: dict[str, Any],
    dropped_keys: list[str],
) -> tuple[list[str], dict[str, Any]]:
    try:
        _validate_base_urls_in_payload(updates)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    prepared: dict[str, Any] = {}
    for key, value in updates.items():
        if key in SECRET_FIELD_KEYS:
            try:
                assert_no_bullet_mask_secrets(value)
                normalized_value = (
                    normalize_provider_key_map(value)
                    if key == "api_keys_by_provider"
                    else value
                )
                if key in current_decrypted:
                    prepared[key] = unmask_preserved_secrets(
                        normalized_value,
                        current_decrypted[key],
                    )
                else:
                    prepared[key] = normalized_value
            except MaskedSecretInputError as exc:
                raise HTTPException(
                    status_code=400,
                    detail=str(exc),
                    headers={"X-Error-Code": "API_KEY_INVALID"},
                ) from exc
        else:
            prepared[key] = value

    if "provider" in prepared:
        raw_new_provider = str(prepared.get("provider") or "").strip()
        effective_custom_url = str(
            prepared.get("custom_base_url")
            if "custom_base_url" in prepared
            else current_decrypted.get("custom_base_url") or ""
        ).strip()
        if raw_new_provider.lower() in REMOVED_LEGACY_PROVIDERS:
            prepared["provider"] = normalize_legacy_provider(
                raw_new_provider, effective_custom_url
            )

    if "provider" in prepared and "model" not in prepared:
        prev_provider = str(current_decrypted.get("provider") or "").strip().lower()
        new_provider = str(prepared.get("provider") or "").strip()
        if new_provider.lower() != prev_provider:
            active_selected_map = (
                prepared.get("selected_model_by_provider")
                if isinstance(prepared.get("selected_model_by_provider"), dict)
                else current_decrypted.get("selected_model_by_provider")
            )
            prepared["model"] = _resolve_synced_provider_model(new_provider, active_selected_map)

    candidate = dict(current_decrypted)
    candidate.update(prepared)

    if normalize_priority(str(candidate.get("priority") or "Detailed")) == "Custom":
        if "priority" in prepared:
            for base_key, custom_key in CUSTOM_BOUNDS_FIELD_PAIRS:
                if (
                    base_key not in prepared
                    and custom_key not in prepared
                    and candidate.get(base_key) != candidate.get(custom_key)
                ):
                    candidate[base_key] = candidate.get(custom_key)
                    prepared[base_key] = candidate[base_key]
        before_sync = {
            k: candidate.get(k)
            for pair in CUSTOM_BOUNDS_FIELD_PAIRS
            for k in pair
        }
        sync_custom_bounds_override(candidate, prepared)
        for base_key, custom_key in CUSTOM_BOUNDS_FIELD_PAIRS:
            for key in (base_key, custom_key):
                if candidate.get(key) != before_sync.get(key) and key not in prepared:
                    prepared[key] = candidate.get(key)

    try:
        validated = AppSettingsSchema.model_validate(candidate).model_dump()
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=json.loads(exc.json())) from exc

    saved_payload = {k: validated[k] for k in prepared}
    try:
        encrypted_updates = encrypt_settings_secrets(saved_payload)
    except SafeStorageUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail=str(exc),
            headers={"X-Error-Code": "SAFE_STORAGE_UNAVAILABLE"},
        ) from exc
    now = utc_now()

    for key, val in encrypted_updates.items():
        serialized = json.dumps(val)
        record = db.get(AppSetting, key)
        if record is None:
            record = AppSetting(key=key, value=serialized, updated_at=now)
        else:
            record.value = serialized
            record.updated_at = now
        db.add(record)

    # Purge any stale dead legacy keys if a DB somehow inherited them.
    for dead_key in DEAD_LEGACY_SETTING_KEYS:
        dead_rec = db.get(AppSetting, dead_key)
        if dead_rec is not None:
            db.delete(dead_rec)

    db.commit()

    merged_after = load_merged_settings(db, decrypt=True)
    if dropped_keys:
        emit_system_log(
            f"Settings save ignored legacy/unsupported keys: {', '.join(sorted(dropped_keys))}",
            level="INFO",
        )
    return list(saved_payload.keys()), _serialize_masked_settings(merged_after)


def _resolve_provider_keys_for_reveal(
    provider: str,
    decrypted_settings: dict[str, Any],
) -> tuple[str, list[str]]:
    try:
        preset = get_provider_preset(provider)
    except AiClientError as exc:
        raise HTTPException(
            status_code=400,
            detail=str(exc),
            headers={"X-Error-Code": exc.code},
        ) from exc

    keys_map = decrypted_settings.get("api_keys_by_provider")
    raw_pool: Any = []
    if isinstance(keys_map, dict):
        candidates = [provider.strip(), preset.name, preset.id]
        for cand in candidates:
            if cand and cand in keys_map and keys_map[cand]:
                raw_pool = keys_map[cand]
                break
        if not raw_pool:
            lower_cands = {c.lower() for c in candidates if c}
            for key, val in keys_map.items():
                if str(key or "").strip().lower() in lower_cands and val:
                    raw_pool = val
                    break

    parsed = parse_api_keys(raw_pool)
    revealed = [k for k in parsed if k and not k.startswith("enc:v1:")]
    return preset.name, revealed


@router.get("")
def get_settings_endpoint(db: Annotated[Session, Depends(get_session)]) -> dict[str, Any]:
    """Return all application settings with all API keys masked."""
    return _serialize_masked_settings(load_merged_settings(db, decrypt=True))


@router.post("/reveal-keys", response_model=RevealKeysResponse)
def reveal_provider_keys_endpoint(
    payload: RevealKeysRequest,
    response: Response,
    db: Annotated[Session, Depends(get_session)],
) -> RevealKeysResponse:
    """Return decrypted API keys on demand for a single requested provider."""
    decrypted = load_merged_settings(db, decrypt=True)
    canonical_provider, revealed = _resolve_provider_keys_for_reveal(payload.provider, decrypted)
    response.headers["Cache-Control"] = "no-store"
    return RevealKeysResponse(
        provider=canonical_provider,
        api_keys=revealed,
        count=len(revealed),
    )


def _assert_no_active_job_for_settings(db: Session, *, action: str) -> None:
    from app.services.queue_service import get_queue_service

    queue = get_queue_service()
    if queue.active_job_id is not None:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot {action} while a batch job is active.",
            headers={"X-Error-Code": "JOB_ALREADY_RUNNING"},
        )
    running_job = db.exec(
        select(Job).where(Job.status.in_((JobStatus.RUNNING, JobStatus.STOPPING)))
    ).first()
    if running_job is not None:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot {action} while a batch job is running or stopping.",
            headers={"X-Error-Code": "JOB_ALREADY_RUNNING"},
        )


@router.put("", response_model=SettingsSaveResponse)
def update_settings_endpoint(
    payload: Annotated[dict[str, Any], Body(...)],
    db: Annotated[Session, Depends(get_session)],
) -> SettingsSaveResponse:
    """Validate and persist updated settings into SQLite WAL (never cwd files)."""
    raw_updates = (
        payload["settings"]
        if len(payload) == 1 and isinstance(payload.get("settings"), dict)
        else payload
    )

    dropped_keys = [
        k
        for k in raw_updates
        if k not in _READ_ONLY_COMPUTED_SETTING_KEYS
        and (k in DEAD_LEGACY_SETTING_KEYS or k not in _VALID_SETTING_KEYS)
    ]
    filtered_updates = {
        k: v
        for k, v in raw_updates.items()
        if k in _VALID_SETTING_KEYS and k not in DEAD_LEGACY_SETTING_KEYS
    }

    with LIFECYCLE_LOCK:
        _assert_no_active_job_for_settings(db, action="update settings")
        current_decrypted = load_merged_settings(db, decrypt=True)
        saved_keys, masked = _persist_validated_settings(
            db,
            filtered_updates,
            current_decrypted=current_decrypted,
            dropped_keys=dropped_keys,
        )
    return SettingsSaveResponse(
        status="ok",
        saved_keys=saved_keys,
        dropped_keys=dropped_keys,
        settings=masked,
    )


@router.post("/reset", response_model=SettingsResetResponse)
def reset_settings_endpoint(db: Annotated[Session, Depends(get_session)]) -> SettingsResetResponse:
    """Reset all persisted app_settings rows back to DEFAULT_SETTINGS."""
    with LIFECYCLE_LOCK:
        _assert_no_active_job_for_settings(db, action="reset settings")

        for record in db.exec(select(AppSetting)).all():
            db.delete(record)
        db.commit()
        reset_safe_storage_runtime_state()
        emit_system_log("Application settings reset to defaults.", level="INFO")
        merged = load_merged_settings(db, decrypt=True)
        return SettingsResetResponse(
            status="ok",
            settings=_serialize_masked_settings(merged),
        )

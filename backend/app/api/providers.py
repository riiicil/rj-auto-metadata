"""Provider registry, model discovery, and API key verification endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session

from app.api.settings import load_merged_settings
from app.core.errors import AiClientError
from app.db.database import get_session
from app.schemas.schemas import (
    ProviderListResponse,
    ProviderModelsRequest,
    ProviderModelsResponse,
    VerifyKeysRequest,
    VerifyKeysResponse,
)
from app.services.provider_service import (
    fetch_models_service,
    list_providers_with_status,
    verify_keys_service,
)

router = APIRouter(prefix="/api/providers", tags=["providers"])

_ERROR_CODE_TO_HTTP_STATUS: dict[str, int] = {
    "PROVIDER_NOT_CONFIGURED": 400,
    "CUSTOM_BASE_URL_REQUIRED": 400,
    "SSRF_BLOCKED": 400,
    "API_KEY_MISSING": 400,
    "API_KEY_INVALID": 401,
    "PAYMENT_REQUIRED": 402,
    "MODEL_NOT_FOUND": 404,
    "RATE_LIMIT_EXCEEDED": 429,
    "NETWORK_ERROR": 502,
    "PROVIDER_SERVER_ERROR": 502,
    "PROVIDER_INVALID_RESPONSE": 502,
    "EMPTY_MODEL_LIST": 502,
    "SAFE_STORAGE_UNAVAILABLE": 503,
}


def _raise_http_for_ai_error(exc: AiClientError) -> None:
    status = exc.status or _ERROR_CODE_TO_HTTP_STATUS.get(exc.code, 502)
    raise HTTPException(
        status_code=status,
        detail=str(exc),
        headers={"X-Error-Code": exc.code},
    ) from exc


@router.get("", response_model=ProviderListResponse)
def get_providers_endpoint(
    db: Annotated[Session, Depends(get_session)],
) -> ProviderListResponse:
    """List all 6 supported AI provider presets and saved key/model counts."""
    current = load_merged_settings(db, decrypt=True)
    return ProviderListResponse(providers=list_providers_with_status(current))


@router.post("/models", response_model=ProviderModelsResponse)
async def fetch_provider_models_endpoint(
    payload: ProviderModelsRequest,
    db: Annotated[Session, Depends(get_session)],
) -> ProviderModelsResponse:
    """Fetch available models for a provider and apply the 4-tier vision catalog filter."""
    current = load_merged_settings(db, decrypt=True)
    try:
        result = await fetch_models_service(
            provider=payload.provider,
            stored_settings=current,
            base_url=payload.base_url,
            api_keys=payload.api_keys,
            show_all=payload.show_all,
        )
    except AiClientError as exc:
        _raise_http_for_ai_error(exc)
    return ProviderModelsResponse(**result)


@router.post("/verify-keys", response_model=VerifyKeysResponse)
async def verify_provider_keys_endpoint(
    payload: VerifyKeysRequest,
    db: Annotated[Session, Depends(get_session)],
) -> VerifyKeysResponse:
    """Verify one or more API keys asynchronously without exposing plaintext keys."""
    current = load_merged_settings(db, decrypt=True)
    try:
        result = await verify_keys_service(
            provider=payload.provider,
            stored_settings=current,
            base_url=payload.base_url,
            api_keys=payload.api_keys,
            model=payload.model,
        )
    except AiClientError as exc:
        _raise_http_for_ai_error(exc)
    return VerifyKeysResponse(**result)

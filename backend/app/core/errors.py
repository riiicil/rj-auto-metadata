"""Structured AI gateway exceptions and error classification helpers."""

from __future__ import annotations

FATAL_AI_ERROR_CODES: frozenset[str] = frozenset(
    {
        "MODEL_SELECTION_REQUIRED",
        "API_KEY_MISSING",
        "API_KEY_INVALID",
        "PAYMENT_REQUIRED",
        "MODEL_NOT_FOUND",
        "PROVIDER_NOT_CONFIGURED",
        "CUSTOM_BASE_URL_REQUIRED",
        "SSRF_BLOCKED",
        "UNSUPPORTED_IMAGE_FORMAT",
        "IMAGE_NOT_FOUND",
        "MODEL_REFUSAL",
    }
)

RETRYABLE_AI_ERROR_CODES: frozenset[str] = frozenset(
    {
        "RATE_LIMIT_EXCEEDED",
        "PROVIDER_SERVER_ERROR",
        "NETWORK_ERROR",
        "EMPTY_AI_RESPONSE",
        "TOKEN_LIMIT_EXCEEDED",
        "PROVIDER_INVALID_RESPONSE",
    }
)

# Compatibility set preserving legacy non-retryable config identifiers alongside v4 fatal codes.
NON_RETRYABLE_ERROR_CODES: frozenset[str] = FATAL_AI_ERROR_CODES | frozenset(
    {
        "custom_provider_no_base_url",
        "custom_provider_no_model",
        "openrouter_no_model",
    }
)


class AiClientError(RuntimeError):
    """Structured error raised by the universal OpenAI-compatible AI gateway."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "API_REQUEST_FAILED",
        status: int | None = None,
        details: str = "",
        adaptations: list[str] | None = None,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = details
        self.adaptations = list(adaptations or [])
        self.retry_after = retry_after


def is_fatal_ai_error(code: str) -> bool:
    """Return True when the error code indicates a non-retryable auth or configuration fault."""
    cleaned = str(code or "").strip()
    return cleaned in FATAL_AI_ERROR_CODES or cleaned in NON_RETRYABLE_ERROR_CODES


def is_retryable_ai_error(code: str) -> bool:
    """Return True when the error code represents a transient rate-limit or network failure."""
    return str(code or "").strip() in RETRYABLE_AI_ERROR_CODES

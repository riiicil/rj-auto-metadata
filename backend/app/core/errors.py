"""Structured AI gateway exceptions and error classification helpers."""

from __future__ import annotations

JOB_FATAL_AI_ERROR_CODES: frozenset[str] = frozenset(
    {
        "MODEL_SELECTION_REQUIRED",
        "API_KEY_MISSING",
        "API_KEY_INVALID",
        "PAYMENT_REQUIRED",
        "MODEL_NOT_FOUND",
        "PROVIDER_NOT_CONFIGURED",
        "CUSTOM_BASE_URL_REQUIRED",
        "SSRF_BLOCKED",
        "SAFE_STORAGE_UNAVAILABLE",
    }
)

# Backward-compatible alias for job-fatal error codes that must halt the entire batch.
FATAL_AI_ERROR_CODES: frozenset[str] = JOB_FATAL_AI_ERROR_CODES

# Per-asset non-retryable errors: fail only the affected item without tripping the batch breaker.
ITEM_FATAL_AI_ERROR_CODES: frozenset[str] = frozenset(
    {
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

_LEGACY_JOB_FATAL_ERROR_CODES: frozenset[str] = frozenset(
    {
        "custom_provider_no_base_url",
        "custom_provider_no_model",
        "openrouter_no_model",
    }
)

# Compatibility set preserving legacy non-retryable config identifiers alongside v4 non-retryable codes.
NON_RETRYABLE_ERROR_CODES: frozenset[str] = (
    JOB_FATAL_AI_ERROR_CODES | ITEM_FATAL_AI_ERROR_CODES | _LEGACY_JOB_FATAL_ERROR_CODES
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


def is_job_fatal_ai_error(code: str) -> bool:
    """Return True when the error code indicates a job-wide auth or configuration fault."""
    cleaned = str(code or "").strip()
    return cleaned in JOB_FATAL_AI_ERROR_CODES or cleaned in _LEGACY_JOB_FATAL_ERROR_CODES


def is_fatal_ai_error(code: str) -> bool:
    """Return True when the error code indicates a job-fatal auth or configuration fault."""
    return is_job_fatal_ai_error(code)


def is_item_fatal_ai_error(code: str) -> bool:
    """Return True when the error code is non-retryable for a single asset only."""
    return str(code or "").strip() in ITEM_FATAL_AI_ERROR_CODES


def is_non_retryable_ai_error(code: str) -> bool:
    """Return True when the error code must not be automatically retried."""
    return str(code or "").strip() in NON_RETRYABLE_ERROR_CODES


def is_retryable_ai_error(code: str) -> bool:
    """Return True when the error code represents a transient rate-limit or network failure."""
    return str(code or "").strip() in RETRYABLE_AI_ERROR_CODES

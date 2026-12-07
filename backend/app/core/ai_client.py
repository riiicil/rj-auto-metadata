"""Universal async OpenAI-compatible vision gateway, 4-tier model filter, and key rotator."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import copy
import email.utils
import inspect
import json
import re
import threading
import time
from collections.abc import Callable, Sequence
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlparse, urlsplit, urlunsplit

import httpx

from app.core.errors import AiClientError
from app.core.logger import emit_raw_debug_log
from app.core.provider_presets import resolve_provider_base_url
from app.core.security import (
    LOCAL_LLM_ALLOWED_PORTS,
    assert_safe_redirect_async,
    is_blocked_hostname,
    is_encrypted_secret_token,
    mask_secret_value,
    validate_ai_base_url,
    validate_ai_base_url_async,
)

# Tier 1 Global Denylist synchronized with RJ_AIO_Metadata + 2026-12 live catalog audit
MODEL_DENYLIST_REGEX = re.compile(
    r"(?:^|[\/_.:-])~|(?::batch$)|(?:^|[\/_.:-])("
    r"image|chat|code|coder|codex|codestral|code-fim|devstral|vibe|leanstral|"
    r"agent|build|guard|safety|thinking|inkling|ocr|sonar|search|research|deep|"
    r"live|transcribe|audio|voice|speech|tts|whisper|realtime|streaming|"
    r"voxtral|vox|veo|sora|lyria|lyra|gemma(?![-_.]?4(?:$|[\/_.:-]))|banana|robotics|customtools|"
    r"antigravity|o\d+|4o|gpt-4[a-z0-9.-]*|reasoning|auto|router|fusion|"
    r"omni|computer|use|openrouter/free|dall-e|imagen|embed[a-z]*|moderation|"
    r"rerank[a-z]*|aqa|babbage|davinci|"
    r"decision|seedream|healthcare|legal|scaledown|ui-tars"
    r")(?:$|[\/_.:-])"
    r"|(?:^|/)("
    r"gemini-2\.5-flash(?!-lite(?:$|[\/_.:-]))(?:$|[\/_.:-])|"
    r"gemini-2\.5-pro(?:$|[\/_.:-])|"
    r"gemini-3-pro-preview(?:$|[\/_.:-])|"
    r"gemini-3\.1-flash-lite-preview(?:$|[\/_.:-])|"
    r"gemini-3\.5-flash(?!-lite(?:$|[\/_.:-]))(?:$|[\/_.:-])|"
    r"gemini-3\.7-flash(?!-lite(?:$|[\/_.:-]))(?:$|[\/_.:-])|"
    r"gpt-5(?=$|[-/:])|"
    r"gpt-5(?:\.[0-9]+)?-pro(?:$|[\/_.:-])|"
    r"claude-opus-4\.1(?:$|[\/_.:-])|"
    r"claude-fable(?:$|[\/_.:-])|"
    r"gpt-6[a-z0-9.-]*-astra(?:$|[\/_.:-])|"
    r"fugu-ultra(?:$|[\/_.:-])"
    r")",
    re.IGNORECASE,
)

# Tier 3 Heuristic Vision Allowlist synchronized with RJ_AIO_Metadata
MODEL_ALLOWLIST_REGEX = re.compile(
    r"(?:vision|flash|pixtral|gpt-5|gpt-6|vl|gemini|gemma-4|qwen.*vl|claude.*(?:sonnet|opus)|llava)",
    re.IGNORECASE,
)

MODEL_SHUTDOWN_HORIZON_DAYS = 30
DEFAULT_SAFE_MAX_OUTPUT_TOKENS = 4096
OPENROUTER_REFERER = "https://github.com/riiicil/rj-auto-metadata"
OPENROUTER_TITLE = "RJ Auto Metadata"

_KEY_SPLIT_RE = re.compile(r"[\r\n,\s\t]+")
_RETRYABLE_STATUS_CODES = frozenset({408, 429, 500, 502, 503, 504, 529})
_DEAD_KEY_STATUS_CODES = frozenset({401, 402, 403})
_STRICT_TEMP_AND_COMPLETION_RE = re.compile(r"(?:^|/)(?:o\d+|gpt-[5-9])", re.IGNORECASE)
_BASE_GPT4_NO_JSON_FORMAT_RE = re.compile(r"^(?:openai/)?gpt-4(?:-0613)?$", re.IGNORECASE)
_IMAGE_MIME_TYPES: dict[str, str] = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
_MAX_REDIRECTS = 5

_round_robin_lock = threading.Lock()
_round_robin_counter = 0


def _next_round_robin_index() -> int:
    global _round_robin_counter
    with _round_robin_lock:
        val = _round_robin_counter
        _round_robin_counter += 1
    return val


def _to_positive_int(val: Any) -> int:
    try:
        num = int(val)
        return num if num > 0 else 0
    except (TypeError, ValueError):
        return 0


def _extract_item_token_limits(item: dict[str, Any]) -> dict[str, int]:
    if not isinstance(item, dict):
        return {}
    tp = item.get("top_provider") if isinstance(item.get("top_provider"), dict) else {}
    arch = item.get("architecture") if isinstance(item.get("architecture"), dict) else {}
    ctx = (
        _to_positive_int(item.get("inputTokenLimit"))
        or _to_positive_int(item.get("max_input_tokens"))
        or _to_positive_int(item.get("context_length"))
        or _to_positive_int(item.get("context_window"))
        or _to_positive_int(item.get("max_context_length"))
        or _to_positive_int(arch.get("context_window"))
        or _to_positive_int(tp.get("context_length"))
    )
    out = (
        _to_positive_int(item.get("outputTokenLimit"))
        or _to_positive_int(tp.get("max_completion_tokens"))
        or _to_positive_int(arch.get("max_completion_tokens"))
        or _to_positive_int(item.get("max_completion_tokens"))
        or _to_positive_int(item.get("max_output_tokens"))
    )
    limits: dict[str, int] = {}
    if ctx > 0:
        limits["context_window"] = ctx
    if out > 0:
        limits["max_output_tokens"] = out
    return limits


def _is_model_expired_or_shutting_down(
    item: dict[str, Any],
    *,
    today: date | None = None,
    horizon_days: int = MODEL_SHUTDOWN_HORIZON_DAYS,
) -> bool:
    ref_day = today or datetime.now(UTC).date()
    cutoff = ref_day + timedelta(days=horizon_days)
    for field in ("shutdown_date", "expiration_date"):
        raw = item.get(field)
        if not isinstance(raw, str):
            continue
        cleaned = raw.strip()
        if len(cleaned) < 10:
            continue
        try:
            parsed = date.fromisoformat(cleaned[:10])
        except ValueError:
            continue
        if parsed <= cutoff:
            return True
    return False


def parse_api_keys(raw_keys: Any = "") -> list[str]:
    """Normalize string or list API key pools without length truncation."""
    if not raw_keys:
        return []

    raw_parts: list[str] = []
    if isinstance(raw_keys, (list, tuple, set)):
        for item in raw_keys:
            if item is None:
                continue
            raw_parts.extend(_KEY_SPLIT_RE.split(str(item)))
    else:
        raw_parts = _KEY_SPLIT_RE.split(str(raw_keys))

    seen: set[str] = set()
    cleaned: list[str] = []
    for part in raw_parts:
        token = part.strip().strip("'\"")
        if token and token not in seen:
            seen.add(token)
            cleaned.append(token)
    return cleaned


class ApiKeyRotator:
    """Thread-safe round-robin API key rotator with per-key cooldown and dead-key retirement."""

    def __init__(
        self,
        keys: Sequence[str] | str,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._keys: list[str] = parse_api_keys(keys)
        self._clock = clock
        self._cooldowns: dict[str, float] = {}
        self._dead_keys: dict[str, tuple[str, str]] = {}
        self._last_dead_error: tuple[str, str] | None = None
        self._cursor = 0
        self._lock = threading.Lock()

    @property
    def keys(self) -> list[str]:
        return list(self._keys)

    def select_key(self, start_index: int | None = None) -> tuple[int, str, float]:
        """Select the next alive non-cooled-down key, or return ``(-1, '', 0.0)`` when all keys are dead."""
        if not self._keys:
            return 0, "", 0.0

        now = self._clock()
        with self._lock:
            base = (
                abs(int(start_index)) % len(self._keys)
                if start_index is not None
                else self._cursor % len(self._keys)
            )
            best_idx = -1
            best_key = ""
            best_remaining = float("inf")

            for offset in range(len(self._keys)):
                idx = (base + offset) % len(self._keys)
                key = self._keys[idx]
                if key in self._dead_keys:
                    continue
                remaining = self._cooldowns.get(key, 0.0) - now
                if remaining <= 0.0:
                    self._cursor = (idx + 1) % len(self._keys)
                    return idx, key, 0.0
                if remaining < best_remaining:
                    best_remaining = remaining
                    best_idx = idx
                    best_key = key

            if best_idx < 0:
                return -1, "", 0.0

            self._cursor = (best_idx + 1) % len(self._keys)
            return best_idx, best_key, max(0.0, best_remaining)

    def mark_dead(self, key: str, *, code: str = "API_KEY_INVALID", reason: str = "") -> None:
        """Retire ``key`` for the remainder of this rotator lifecycle after a permanent per-key fault."""
        if not key:
            return
        with self._lock:
            self._dead_keys[key] = (code, reason)
            self._last_dead_error = (code, reason)

    def is_dead(self, key: str) -> bool:
        """Return True when ``key`` has been retired due to a permanent auth/payment error."""
        with self._lock:
            return key in self._dead_keys

    def alive_key_count(self) -> int:
        """Return the number of non-retired keys still available in the pool."""
        with self._lock:
            return sum(1 for key in self._keys if key not in self._dead_keys)

    def last_dead_error(self) -> tuple[str, str]:
        """Return ``(error_code, reason)`` for the most recent retired key."""
        with self._lock:
            if self._last_dead_error is not None:
                return self._last_dead_error
            return "API_KEY_INVALID", "All configured API keys failed authentication."

    def mark_cooldown(self, key: str, seconds: float) -> None:
        """Place ``key`` into cooldown for ``seconds`` from now."""
        if not key or seconds <= 0.0:
            return
        until = self._clock() + float(seconds)
        with self._lock:
            if until > self._cooldowns.get(key, 0.0):
                self._cooldowns[key] = until

    def is_in_cooldown(self, key: str) -> bool:
        """Return True when ``key`` is still within an active cooldown window."""
        now = self._clock()
        with self._lock:
            return self._cooldowns.get(key, 0.0) > now


def is_allowed_local_llm_url(base_url: str) -> bool:
    """Return True if ``base_url`` targets an explicit local LLM loopback port (11434/1234)."""
    parsed = urlparse((base_url or "").strip())
    hostname = (parsed.hostname or "").lower().strip()
    if hostname.startswith("[") and hostname.endswith("]"):
        hostname = hostname[1:-1]
    try:
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme in ("http", "https")
        and is_blocked_hostname(hostname)
        and hostname in ("localhost", "127.0.0.1", "::1")
        and port in LOCAL_LLM_ALLOWED_PORTS
    )


def resolve_chat_endpoint(base_url: str, *, resolve_dns: bool = False) -> str:
    """Normalize a provider base URL into a ``/chat/completions`` endpoint preserving query/fragment."""
    try:
        safe_base = validate_ai_base_url(base_url, resolve_dns=resolve_dns)
    except ValueError as exc:
        raise AiClientError(str(exc), code="SSRF_BLOCKED") from exc

    parts = urlsplit(safe_base)
    path = parts.path.rstrip("/")
    if not path.endswith("/chat/completions"):
        path = f"{path}/chat/completions"
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, parts.fragment))


def resolve_models_endpoint(base_url: str, *, resolve_dns: bool = False) -> str:
    """Normalize a provider base URL into a ``/models`` endpoint preserving query/fragment."""
    try:
        safe_base = validate_ai_base_url(base_url, resolve_dns=resolve_dns)
    except ValueError as exc:
        raise AiClientError(str(exc), code="SSRF_BLOCKED") from exc

    parts = urlsplit(safe_base)
    path = parts.path.rstrip("/")
    if path.endswith("/chat/completions"):
        path = path[: -len("/chat/completions")].rstrip("/")
    if not path.endswith("/models"):
        path = f"{path}/models"
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, parts.fragment))


def build_provider_headers(
    *,
    provider_name: str = "",
    base_url: str = "",
    active_key: str = "",
) -> dict[str, str]:
    """Build auth and attribution headers for a provider (strictly omitting OpenRouter headers for Custom)."""
    headers: dict[str, str] = {"Content-Type": "application/json"}
    pname = (provider_name or "").strip().lower()
    lower_base = (base_url or "").strip().lower()
    is_custom = pname == "custom"

    is_gemini = pname == "gemini" or (
        not is_custom and "generativelanguage.googleapis.com" in lower_base
    )
    is_openrouter = not is_custom and (pname == "openrouter" or "openrouter.ai" in lower_base)

    if active_key:
        if is_encrypted_secret_token(active_key):
            raise AiClientError(
                "OS safeStorage encryption is unavailable; stored API keys could not be decrypted. Restart the app or re-enter your API keys in Workspace -> AI Engine.",
                code="SAFE_STORAGE_UNAVAILABLE",
                status=503,
            )
        if not active_key.isascii() or any(ord(ch) < 32 or ord(ch) == 127 for ch in active_key):
            raise AiClientError(
                "API key contains invalid or non-ASCII characters. Open AI Engine Inspector, reveal your keys, and re-enter a valid API key.",
                code="API_KEY_INVALID",
                status=400,
            )
        headers["Authorization"] = f"Bearer {active_key}"
        if is_gemini:
            headers["x-goog-api-key"] = active_key

    if is_openrouter:
        headers["HTTP-Referer"] = OPENROUTER_REFERER
        headers["X-Title"] = OPENROUTER_TITLE

    return headers


def _supports_low_reasoning_effort(model_id: str) -> bool:
    clean_id = re.sub(r"^models/", "", str(model_id or "").strip()).lower()
    if not clean_id:
        return False
    if re.search(r"(?:^|/)gpt-[5-9](?:\.[0-9]+)?-pro(?:$|[\/_.:-])", clean_id):
        return False
    if re.search(r"(?:^|/)gemini-(?:3\.1|3\.5)-flash-lite(?:$|[\/_.:-])", clean_id):
        return False
    if re.search(r"(?:^|/)gpt-[5-9]", clean_id):
        return True
    if re.search(r"(?:^|/)gemini-(?:flash|pro)-latest(?:$|[\/_.:-])", clean_id):
        return True
    if re.search(r"(?:^|/)gemini-(?:2\.5|[3-9])", clean_id) and "lite" not in clean_id:
        return True
    return bool(
        re.search(
            r"(?:^|/)(?:"
            r"deepseek-v4\.1-flash|"
            r"glm-5\.3-flash[a-z0-9.-]*|glm-5\.4|"
            r"minimax-m3\.1-flash|minimax-m4|"
            r"muse-[a-z0-9.-]+|"
            r"grok-4\.[5-7]|"
            r"claude-sonnet-5(?:\.5)?|"
            r"qwen3\.8-[a-z0-9.-]+"
            r")(?:$|[\/_.:-])",
            clean_id,
        )
    )


def get_model_request_profile(model_id: str) -> dict[str, Any]:
    """Return parameter compatibility defaults for the selected model ID."""
    clean_id = re.sub(r"^models/", "", str(model_id or "").strip())
    strict_temp = bool(_STRICT_TEMP_AND_COMPLETION_RE.search(clean_id))
    use_completion_tokens = bool(_STRICT_TEMP_AND_COMPLETION_RE.search(clean_id))
    supports_response_format = not bool(_BASE_GPT4_NO_JSON_FORMAT_RE.match(clean_id))
    return {
        "strict_temperature": strict_temp,
        "use_max_completion_tokens": use_completion_tokens,
        "supports_response_format": supports_response_format,
        "recommended_max_tokens": DEFAULT_SAFE_MAX_OUTPUT_TOKENS,
        "reasoning_effort": "low" if _supports_low_reasoning_effort(clean_id) else None,
    }


def _model_sort_key(model_id: str) -> tuple[int, str]:
    is_vision = bool(MODEL_ALLOWLIST_REGEX.search(model_id))
    return (0 if is_vision else 1, model_id.casefold())


def parse_model_list(raw_json: Any, *, _today: date | None = None) -> dict[str, Any]:
    """Normalize and filter provider ``/models`` payloads using the 4-tier vision pipeline."""
    if not raw_json:
        return {"models": [], "recommended_models": [], "model_limits": {}}

    raw_items: list[dict[str, Any]] = []
    if isinstance(raw_json, dict) and isinstance(raw_json.get("data"), list):
        for item in raw_json["data"]:
            if isinstance(item, dict) and item.get("id"):
                copied = dict(item)
                copied["id"] = re.sub(r"^models/", "", str(item["id"]).strip())
                if copied["id"]:
                    raw_items.append(copied)
            elif isinstance(item, str) and item.strip():
                model_id = re.sub(r"^models/", "", item.strip())
                if model_id:
                    raw_items.append({"id": model_id})
    elif isinstance(raw_json, dict) and isinstance(raw_json.get("models"), list):
        for item in raw_json["models"]:
            if isinstance(item, dict):
                raw_name = item.get("name") or item.get("id") or ""
                model_id = re.sub(r"^models/", "", str(raw_name)).strip()
                if model_id:
                    copied = dict(item)
                    copied["id"] = model_id
                    raw_items.append(copied)
            elif isinstance(item, str) and item.strip():
                model_id = re.sub(r"^models/", "", item.strip())
                if model_id:
                    raw_items.append({"id": model_id})
    elif isinstance(raw_json, list):
        for item in raw_json:
            if isinstance(item, str) and item.strip():
                raw_items.append({"id": re.sub(r"^models/", "", item.strip())})
            elif isinstance(item, dict):
                raw_id = item.get("id") or item.get("name") or ""
                model_id = re.sub(r"^models/", "", str(raw_id)).strip()
                if model_id:
                    copied = dict(item)
                    copied["id"] = model_id
                    raw_items.append(copied)

    dedup_items: list[dict[str, Any]] = []
    limits_by_id: dict[str, dict[str, int]] = {}
    seen_ids: set[str] = set()
    for item in raw_items:
        mid = str(item["id"]).strip()
        if mid and mid not in seen_ids:
            seen_ids.add(mid)
            item["id"] = mid
            dedup_items.append(item)
            item_limits = _extract_item_token_limits(item)
            if item_limits:
                limits_by_id[mid] = item_limits

    all_model_ids = sorted((item["id"] for item in dedup_items), key=_model_sort_key)

    recommended: list[str] = []
    structurally_rejected: set[str] = set()
    for item in dedup_items:
        mid = item["id"]

        # Tier 1: Global Token Denylist
        if MODEL_DENYLIST_REGEX.search(mid):
            continue

        # Tier 2A: Groq active flag, shutdown/expiration horizon, and KoboiLLM mode
        if item.get("active") is False:
            continue
        if _is_model_expired_or_shutting_down(item, today=_today):
            structurally_rejected.add(mid)
            continue
        raw_mode = item.get("mode")
        if isinstance(raw_mode, str) and raw_mode.strip() and raw_mode.strip().lower() != "chat":
            structurally_rejected.add(mid)
            continue

        # Tier 2B: Mistral capabilities check
        caps = item.get("capabilities")
        if isinstance(caps, dict):
            is_vision = caps.get("vision") in (True, "true")
            is_chat = caps.get("completion_chat") in (True, "true")
            if is_vision and is_chat:
                recommended.append(mid)
            else:
                structurally_rejected.add(mid)
            continue

        # Tier 2C: OpenRouter / Aivene architecture modality check
        arch = item.get("architecture")
        if isinstance(arch, dict):
            raw_in_mods = arch.get("input_modalities")
            in_mods = (
                [str(m).strip().lower() for m in raw_in_mods if str(m).strip()]
                if isinstance(raw_in_mods, list)
                else []
            )
            mod_str = str(arch.get("modality") or "").strip().lower()
            raw_out_mods = arch.get("output_modalities")
            if isinstance(raw_out_mods, list):
                out_mods = {str(m).strip().lower() for m in raw_out_mods if str(m).strip()}
                if "text" not in out_mods or any(
                    bad in out_mods for bad in ("image", "video", "audio")
                ):
                    structurally_rejected.add(mid)
                    continue
            elif "->" in mod_str:
                out_side = mod_str.split("->", 1)[1]
                if "text" not in out_side or any(
                    bad in out_side for bad in ("image", "video", "audio")
                ):
                    structurally_rejected.add(mid)
                    continue

            in_side = mod_str.split("->", 1)[0] if "->" in mod_str else mod_str
            if "image" in in_mods or "image" in in_side:
                recommended.append(mid)
            else:
                structurally_rejected.add(mid)
            continue

        # Tier 2D: Gemini native supportedGenerationMethods check
        gen_methods = item.get("supportedGenerationMethods")
        if isinstance(gen_methods, list):
            if "generateContent" in gen_methods and MODEL_ALLOWLIST_REGEX.search(mid):
                recommended.append(mid)
            else:
                structurally_rejected.add(mid)
            continue

        # Tier 3: Heuristic vision allowlist
        if MODEL_ALLOWLIST_REGEX.search(mid):
            recommended.append(mid)

    recommended.sort(key=_model_sort_key)

    # Tier 4: Fail-open safety guard for non-standard custom catalogs
    active_by_id = {item["id"]: item.get("active") for item in dedup_items}
    if not recommended and all_model_ids:
        unblocked = [
            mid
            for mid in all_model_ids
            if not MODEL_DENYLIST_REGEX.search(mid)
            and active_by_id.get(mid) is not False
            and mid not in structurally_rejected
        ]
        recommended = unblocked if unblocked else []

    return {
        "models": all_model_ids,
        "recommended_models": recommended,
        "model_limits": limits_by_id,
    }


def parse_retry_after_seconds(headers: dict[str, str] | httpx.Headers | None) -> float | None:
    """Parse HTTP ``Retry-After`` seconds or HTTP-date header, bounded to [0.0, 60.0]."""
    if not headers:
        return None
    raw: str | None = None
    for k, v in headers.items():
        if str(k).lower() == "retry-after":
            raw = str(v).strip()
            break
    if not raw:
        return None
    try:
        secs = float(raw)
        return max(0.0, min(secs, 60.0))
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(raw)
        if dt is not None:
            delta = dt.timestamp() - time.time()
            return max(0.0, min(delta, 60.0))
    except (TypeError, ValueError, OverflowError):
        pass
    return None


def calculate_backoff_delay(
    attempt: int,
    base_delay: float = 2.0,
    retry_after_seconds: float | None = None,
) -> float:
    """Compute bounded exponential backoff delay (capped at 30s), honoring ``Retry-After``."""
    backoff = min(30.0, float(base_delay) * (2 ** int(attempt)))
    if retry_after_seconds is not None:
        return max(backoff, float(retry_after_seconds))
    return backoff


def _detect_image_mime(raw_bytes: bytes, fallback_ext: str) -> str:
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "image/webp"
    if raw_bytes.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return _IMAGE_MIME_TYPES.get(fallback_ext, "image/jpeg")


def encode_image_to_data_url(image_source: Path | str) -> str:
    """Encode an image path or pass through an existing data URI with MIME detection."""
    if isinstance(image_source, str) and image_source.strip().startswith("data:image/"):
        return image_source.strip()

    path = Path(image_source)
    ext = path.suffix.lower()
    if ext not in _IMAGE_MIME_TYPES:
        raise AiClientError(
            f"Unsupported image format '{ext or 'none'}' for vision API: {path.name}",
            code="UNSUPPORTED_IMAGE_FORMAT",
        )
    if not path.is_file():
        raise AiClientError(
            f"Image file not found for vision API: {path}",
            code="IMAGE_NOT_FOUND",
        )

    raw_bytes = path.read_bytes()
    mime = _detect_image_mime(raw_bytes, ext)
    encoded = base64.b64encode(raw_bytes).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def build_vision_messages(
    system_prompt: str,
    user_prompt: str,
    images: Path | str | Sequence[Path | str] | None = None,
    *,
    image_detail: str = "auto",
) -> list[dict[str, Any]]:
    """Build OpenAI-compatible multimodal messages supporting single image or multi-frame video lists."""
    user_content: list[dict[str, Any]] = [{"type": "text", "text": user_prompt}]
    if images is not None:
        img_list: list[Path | str] = (
            [images] if isinstance(images, (str, Path)) else list(images)
        )
        for img in img_list:
            data_url = encode_image_to_data_url(img)
            user_content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": data_url, "detail": image_detail},
                }
            )

    messages: list[dict[str, Any]] = []
    if system_prompt and system_prompt.strip():
        messages.append({"role": "system", "content": system_prompt})
    messages.append({"role": "user", "content": user_content})
    return messages


def adapt_payload_for_400(
    payload: dict[str, Any],
    error_text: str,
    adaptations: list[str],
) -> bool:
    """Apply single-pass HTTP 400 parameter self-healing. Returns True if payload changed."""
    lower_err = (error_text or "").lower()
    changed = False

    if "temperature" in lower_err and "temperature" in payload:
        payload.pop("temperature", None)
        changed = True
        adaptations.append("Removed unsupported temperature parameter")

    if (
        "max_completion_tokens" in lower_err
        and (
            "not supported" in lower_err
            or "unsupported" in lower_err
            or "does not support" in lower_err
        )
        and "max_completion_tokens" in payload
    ):
        payload["max_tokens"] = payload.pop("max_completion_tokens")
        changed = True
        adaptations.append("Swapped max_completion_tokens to max_tokens")
    elif (
        "max_tokens" in lower_err
        and (
            "not supported" in lower_err
            or "unsupported" in lower_err
            or "does not support" in lower_err
            or "max_completion_tokens" in lower_err
        )
        and "max_tokens" in payload
    ):
        payload["max_completion_tokens"] = payload.pop("max_tokens")
        changed = True
        adaptations.append("Swapped max_tokens to max_completion_tokens")

    if (
        any(
            tok in lower_err
            for tok in ("response_format", "json_object", "json mode", "structured output")
        )
        and "response_format" in payload
    ):
        payload.pop("response_format", None)
        changed = True
        adaptations.append("Removed unsupported response_format")

    if "reasoning_effort" in lower_err and "reasoning_effort" in payload:
        payload.pop("reasoning_effort", None)
        changed = True
        adaptations.append("Removed unsupported reasoning_effort parameter")

    active_tok_key = (
        "max_completion_tokens"
        if "max_completion_tokens" in payload
        else ("max_tokens" if "max_tokens" in payload else "")
    )
    if (
        active_tok_key
        and any(
            k in lower_err
            for k in ("max_tokens", "max_completion_tokens", "max_output_tokens", "output token")
        )
        and any(
            m in lower_err
            for m in ("exceed", "too large", "maximum", "at most", "less than or equal", "<=", "must be")
        )
    ):
        cur_val = _to_positive_int(payload.get(active_tok_key))
        reported_caps = [
            int(num)
            for num in re.findall(r"\b(\d{3,7})\b", lower_err)
            if 256 <= int(num) < max(257, cur_val)
        ]
        if reported_caps:
            clamped_val = max(reported_caps)
            payload[active_tok_key] = clamped_val
            changed = True
            adaptations.append(f"Clamped {active_tok_key} to model ceiling {clamped_val}")
        else:
            payload.pop(active_tok_key, None)
            changed = True
            adaptations.append(f"Removed unsupported {active_tok_key} ceiling")

    return changed


def _summarize_provider_error(err_text: str, max_len: int = 160) -> str:
    raw = str(err_text or "").strip()
    if not raw:
        return ""
    msg = ""
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            err_obj = parsed.get("error")
            if isinstance(err_obj, dict):
                msg = str(
                    err_obj.get("message") or err_obj.get("detail") or err_obj.get("status") or ""
                )
            elif isinstance(err_obj, str):
                msg = err_obj
            if not msg:
                msg = str(parsed.get("message") or parsed.get("detail") or "")
        elif isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
            first_err = (
                parsed[0].get("error") if isinstance(parsed[0].get("error"), dict) else parsed[0]
            )
            msg = str(first_err.get("message") or first_err.get("detail") or "")
    except ValueError:
        msg = ""
    if not msg:
        msg = raw
    collapsed = " ".join(msg.split()).strip()
    if len(collapsed) > max_len:
        return f"{collapsed[: max(1, max_len - 3)].rstrip()}..."
    return collapsed


def extract_chat_completion_content(response_json: dict[str, Any]) -> dict[str, Any]:
    """Extract assistant content with ``reasoning_content`` fallback and truncation detection."""
    if not isinstance(response_json, dict):
        raise AiClientError(
            "Provider returned non-object response.",
            code="PROVIDER_INVALID_RESPONSE",
        )

    if response_json.get("error"):
        err_obj = response_json["error"]
        msg = err_obj.get("message") if isinstance(err_obj, dict) else str(err_obj)
        code = (
            err_obj.get("code")
            if isinstance(err_obj, dict) and err_obj.get("code")
            else "PROVIDER_ERROR"
        )
        raise AiClientError(f"Provider API error: {msg}", code=str(code))

    choices = response_json.get("choices") or []
    choice = choices[0] if choices and isinstance(choices[0], dict) else {}
    message = choice.get("message") if isinstance(choice.get("message"), dict) else {}
    finish_reason = str(choice.get("finish_reason") or "")

    raw_content = ""
    msg_content = message.get("content")
    if isinstance(msg_content, str):
        raw_content = msg_content
    elif isinstance(msg_content, list):
        parts: list[str] = []
        for part in msg_content:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict):
                parts.append(str(part.get("text") or part.get("content") or ""))
        raw_content = "".join(parts)
    elif isinstance(choice.get("text"), str):
        raw_content = choice["text"]

    if not raw_content.strip():
        if message.get("refusal"):
            raise AiClientError(
                f"AI Model Refusal: {message['refusal']}",
                code="MODEL_REFUSAL",
            )
        for fallback_field in ("reasoning_content", "reasoning"):
            candidate = message.get(fallback_field)
            if isinstance(candidate, str) and ("{" in candidate or "[" in candidate):
                raw_content = candidate
                break

    if not raw_content.strip():
        if finish_reason == "length":
            raise AiClientError(
                "Model token limit exceeded before completion (finish_reason: length).",
                code="TOKEN_LIMIT_EXCEEDED",
            )
        raise AiClientError(
            f"Empty AI response content (finish_reason: {finish_reason or 'unknown'}).",
            code="EMPTY_AI_RESPONSE",
        )

    return {
        "raw_content": raw_content,
        "finish_reason": finish_reason,
        "truncated": finish_reason == "length",
        "adaptations": response_json.get("_adaptations") or [],
        "usage": response_json.get("usage") or {},
    }


async def _async_sleep_with_cancel(
    delay_seconds: float,
    cancel_event: asyncio.Event | None,
) -> None:
    if delay_seconds <= 0:
        return
    if cancel_event is None:
        await asyncio.sleep(delay_seconds)
        return
    if cancel_event.is_set():
        raise AiClientError("Request cancelled by user.", code="ABORTED")
    try:
        await asyncio.wait_for(cancel_event.wait(), timeout=delay_seconds)
        raise AiClientError("Request cancelled by user.", code="ABORTED")
    except TimeoutError:
        return


def _origin_tuple(url: str) -> tuple[str, str]:
    parsed = urlsplit(url)
    return (parsed.scheme.lower(), parsed.netloc.lower())


def _strip_auth_headers(headers: dict[str, str]) -> dict[str, str]:
    return {
        k: v
        for k, v in headers.items()
        if k.lower() not in ("authorization", "x-goog-api-key")
    }


async def _send_with_safe_redirects(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    json_body: dict[str, Any] | None = None,
    resolve_dns: bool = False,
) -> httpx.Response:
    current_url = url
    current_method = method.upper()
    current_body = json_body
    active_headers = dict(headers)

    for _ in range(_MAX_REDIRECTS + 1):
        try:
            await validate_ai_base_url_async(current_url, resolve_dns=resolve_dns)
        except ValueError as exc:
            raise AiClientError(str(exc), code="SSRF_BLOCKED") from exc

        resp = await client.request(
            current_method,
            current_url,
            headers=active_headers,
            json=current_body if current_method != "GET" else None,
        )
        try:
            next_url = await assert_safe_redirect_async(resp, resolve_dns=resolve_dns)
        except ValueError as exc:
            raise AiClientError(str(exc), code="SSRF_BLOCKED") from exc

        if next_url:
            if _origin_tuple(current_url) != _origin_tuple(next_url):
                active_headers = _strip_auth_headers(active_headers)
            if resp.status_code in (301, 302, 303) and current_method == "POST":
                current_method = "GET"
                current_body = None
            current_url = next_url
            continue
        return resp

    raise AiClientError("Exceeded HTTP redirect limit.", code="NETWORK_ERROR")


def _build_async_client(
    *,
    timeout: float | httpx.Timeout,
    transport: httpx.AsyncBaseTransport | None = None,
) -> httpx.AsyncClient:
    eff_timeout = (
        httpx.Timeout(float(timeout), connect=min(15.0, float(timeout)))
        if isinstance(timeout, (int, float))
        else timeout
    )
    limits = httpx.Limits(max_connections=100, max_keepalive_connections=20)
    return httpx.AsyncClient(
        timeout=eff_timeout,
        follow_redirects=False,
        limits=limits,
        transport=(
            transport
            if transport is not None
            else httpx.AsyncHTTPTransport(retries=0, limits=limits)
        ),
    )


async def fetch_provider_models(
    *,
    provider: str = "Custom",
    base_url: str = "",
    api_keys: list[str] | str = "",
    show_all: bool = False,
    timeout: float = 30.0,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Fetch and filter models from an OpenAI-compatible or Gemini ``/models`` endpoint."""
    resolved_base = resolve_provider_base_url(provider, base_url)
    use_dns = transport is None
    if use_dns:
        endpoint = await asyncio.to_thread(resolve_models_endpoint, resolved_base, resolve_dns=True)
    else:
        endpoint = resolve_models_endpoint(resolved_base, resolve_dns=False)

    keys = parse_api_keys(api_keys)
    if not keys and not is_allowed_local_llm_url(resolved_base):
        raise AiClientError(
            "API key is required to fetch models for remote providers.",
            code="API_KEY_MISSING",
        )

    candidate_keys = keys if keys else [""]
    response: httpx.Response | None = None
    last_dead_error: AiClientError | None = None

    try:
        async with _build_async_client(timeout=timeout, transport=transport) as client:
            for candidate_key in candidate_keys:
                headers = build_provider_headers(
                    provider_name=provider,
                    base_url=resolved_base,
                    active_key=candidate_key,
                )
                resp = await _send_with_safe_redirects(
                    client,
                    "GET",
                    endpoint,
                    headers=headers,
                    resolve_dns=use_dns,
                )
                if resp.status_code in _DEAD_KEY_STATUS_CODES and len(candidate_keys) > 1:
                    err_code = "PAYMENT_REQUIRED" if resp.status_code == 402 else "API_KEY_INVALID"
                    err_msg = (
                        "Payment required or insufficient provider credits. Run Verify in the AI Engine Inspector to check key status."
                        if resp.status_code == 402
                        else "Unauthorized or invalid API key. Run Verify in the AI Engine Inspector to check and remove invalid keys."
                    )
                    last_dead_error = AiClientError(
                        err_msg,
                        code=err_code,
                        status=resp.status_code,
                        details=resp.text or "",
                    )
                    continue
                response = resp
                break
    except AiClientError:
        raise
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise AiClientError(
            f"Failed to fetch models: {exc}",
            code="NETWORK_ERROR",
            details=str(exc),
        ) from exc

    if response is None:
        if last_dead_error is not None:
            raise last_dead_error
        raise AiClientError(
            "Unauthorized or invalid API key. Run Verify in the AI Engine Inspector to check and remove invalid keys.",
            code="API_KEY_INVALID",
            status=401,
        )

    status = response.status_code
    err_text = response.text or ""
    if status in (401, 403):
        raise AiClientError(
            "Unauthorized or invalid API key. Run Verify in the AI Engine Inspector to check and remove invalid keys.",
            code="API_KEY_INVALID",
            status=status,
            details=err_text,
        )
    if status == 402:
        raise AiClientError(
            "Payment required or insufficient provider credits. Run Verify in the AI Engine Inspector to check key status.",
            code="PAYMENT_REQUIRED",
            status=status,
            details=err_text,
        )
    if status == 429:
        raise AiClientError(
            "Rate limit exceeded while fetching models. Try again shortly or add additional API keys.",
            code="RATE_LIMIT_EXCEEDED",
            status=status,
            details=err_text,
            retry_after=parse_retry_after_seconds(response.headers),
        )
    if status >= 400:
        raise AiClientError(
            f"Server returned {status}: {_summarize_provider_error(err_text, 150)}",
            code="API_REQUEST_FAILED",
            status=status,
            details=err_text,
        )

    try:
        raw_json = response.json()
    except ValueError as exc:
        raise AiClientError(
            f"Provider returned malformed non-JSON models response: {exc}",
            code="PROVIDER_INVALID_RESPONSE",
            status=status,
        ) from exc

    parsed = parse_model_list(raw_json)
    if not parsed["models"]:
        raise AiClientError("No models found in the provider response.", code="EMPTY_MODEL_LIST")

    displayed = parsed["models"] if show_all else parsed["recommended_models"]
    return {
        "models": parsed["models"],
        "recommended_models": parsed["recommended_models"],
        "displayed_models": displayed,
        "total_count": len(parsed["models"]),
        "recommended_count": len(parsed["recommended_models"]),
        "model_limits": parsed["model_limits"],
    }


def _classify_key_probe_status(status: int, err_text: str) -> tuple[bool, str, str]:
    if 200 <= status < 300:
        return True, "OK", "API key is valid."
    if status in (401, 403):
        return False, "API_KEY_INVALID", "Unauthorized or invalid API key."
    if status == 402:
        return False, "PAYMENT_REQUIRED", "Payment required or insufficient credits."
    if status == 429:
        return False, "RATE_LIMIT_EXCEEDED", "Rate limit exceeded (key throttled)."
    if status == 404:
        return False, "MODEL_NOT_FOUND", "Endpoint or selected model not found."
    snippet = _summarize_provider_error(err_text, 120)
    msg = f"HTTP {status}: {snippet}" if snippet else f"Provider returned HTTP {status}."
    return False, "API_REQUEST_FAILED", msg


async def verify_provider_api_keys(
    *,
    provider: str,
    api_keys: list[str] | str,
    base_url: str = "",
    model: str | None = None,
    timeout: float = 20.0,
    max_concurrency: int = 5,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[dict[str, Any]]:
    """Verify one or more API keys concurrently via lightweight ``/models`` probe (or minimal chat fallback)."""
    resolved_base = resolve_provider_base_url(provider, base_url)
    use_dns = transport is None
    if use_dns:
        models_url = await asyncio.to_thread(resolve_models_endpoint, resolved_base, resolve_dns=True)
        chat_url = await asyncio.to_thread(resolve_chat_endpoint, resolved_base, resolve_dns=True)
    else:
        models_url = resolve_models_endpoint(resolved_base, resolve_dns=False)
        chat_url = resolve_chat_endpoint(resolved_base, resolve_dns=False)

    keys = parse_api_keys(api_keys)
    is_local = is_allowed_local_llm_url(resolved_base)
    if not keys and not is_local:
        return []

    probe_entries: list[tuple[int, str, str]] = (
        [(idx, key, mask_secret_value(key)) for idx, key in enumerate(keys)]
        if keys
        else [(0, "", "(local)")]
    )
    sem = asyncio.Semaphore(max(1, max_concurrency))
    clean_model = (model or "").strip()

    async with _build_async_client(timeout=timeout, transport=transport) as client:

        async def _probe_one(idx: int, raw_key: str, masked: str) -> dict[str, Any]:
            async with sem:
                try:
                    headers = build_provider_headers(
                        provider_name=provider,
                        base_url=resolved_base,
                        active_key=raw_key,
                    )
                    resp = await _send_with_safe_redirects(
                        client,
                        "GET",
                        models_url,
                        headers=headers,
                        resolve_dns=use_dns,
                    )
                    if resp.status_code in (404, 405) and clean_model:
                        probe_payload: dict[str, Any] = {
                            "model": (
                                re.sub(r"^models/", "", clean_model)
                                if provider.strip().lower() == "gemini"
                                else clean_model
                            ),
                            "messages": [{"role": "user", "content": "ping"}],
                            "max_tokens": 16,
                        }
                        resp = await _send_with_safe_redirects(
                            client,
                            "POST",
                            chat_url,
                            headers=headers,
                            json_body=probe_payload,
                            resolve_dns=use_dns,
                        )
                        if resp.status_code == 400:
                            adaptations: list[str] = []
                            if adapt_payload_for_400(probe_payload, resp.text or "", adaptations):
                                resp = await _send_with_safe_redirects(
                                    client,
                                    "POST",
                                    chat_url,
                                    headers=headers,
                                    json_body=probe_payload,
                                    resolve_dns=use_dns,
                                )
                except AiClientError as exc:
                    return {
                        "index": idx,
                        "masked_key": masked,
                        "valid": False,
                        "http_status": exc.status or 0,
                        "status_code": exc.code,
                        "message": str(exc),
                    }
                except (httpx.TimeoutException, httpx.RequestError) as exc:
                    return {
                        "index": idx,
                        "masked_key": masked,
                        "valid": False,
                        "http_status": 0,
                        "status_code": "NETWORK_ERROR",
                        "message": f"Network error: {exc}",
                    }

                valid, status_code, message = _classify_key_probe_status(
                    resp.status_code, resp.text or ""
                )
                return {
                    "index": idx,
                    "masked_key": masked,
                    "valid": valid,
                    "http_status": resp.status_code,
                    "status_code": status_code,
                    "message": message,
                }

        results = await asyncio.gather(
            *(_probe_one(idx, raw_key, masked) for idx, raw_key, masked in probe_entries)
        )
    return list(results)


class AsyncAiClient:
    """Provider-agnostic async OpenAI-compatible vision client with zero hardcoded model fallbacks."""

    def __init__(
        self,
        *,
        provider: str,
        model: str = "",
        base_url: str = "",
        api_keys: Sequence[str] | str = (),
        timeout: float = 120.0,
        max_retries: int = 4,
        base_delay: float = 2.0,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep_fn: Callable[[float, asyncio.Event | None], Any] | None = None,
        on_retry: Callable[[str], None] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.provider = str(provider or "").strip()
        self.model = str(model or "").strip()
        self.custom_base_url = str(base_url or "").strip()
        self.base_url = resolve_provider_base_url(self.provider, self.custom_base_url)
        self.rotator = ApiKeyRotator(api_keys, clock=clock)
        self.timeout = timeout
        self.max_retries = max(0, int(max_retries))
        self.base_delay = float(base_delay)
        self.transport = transport
        self.sleep_fn = sleep_fn
        self.on_retry = on_retry
        self._pooled_client: httpx.AsyncClient | None = None
        self._pooled_loop: asyncio.AbstractEventLoop | None = None

    async def __aenter__(self) -> AsyncAiClient:
        loop = asyncio.get_running_loop()
        if (
            self._pooled_client is None
            or self._pooled_client.is_closed
            or self._pooled_loop is not loop
        ):
            if self._pooled_client is not None and not self._pooled_client.is_closed:
                with contextlib.suppress(Exception):
                    await self._pooled_client.aclose()
            self._pooled_client = _build_async_client(
                timeout=self.timeout,
                transport=self.transport,
            )
            self._pooled_loop = loop
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        """Close the pooled ``httpx.AsyncClient`` if currently open."""
        client = self._pooled_client
        self._pooled_client = None
        self._pooled_loop = None
        if client is not None and not client.is_closed:
            await client.aclose()

    async def _wait(self, delay_seconds: float, cancel_event: asyncio.Event | None) -> None:
        if delay_seconds <= 0:
            return
        if self.sleep_fn is not None:
            res = self.sleep_fn(delay_seconds, cancel_event)
            if inspect.isawaitable(res):
                await res
            return
        await _async_sleep_with_cancel(delay_seconds, cancel_event)

    async def chat_completion(
        self,
        *,
        messages: list[dict[str, Any]],
        temperature: float | None = 0.2,
        max_tokens: int | None = None,
        max_completion_tokens: int | None = None,
        response_format: dict[str, Any] | None = None,
        reasoning_effort: str | None = None,
        request_index: int | None = None,
        cancel_event: asyncio.Event | None = None,
        on_retry: Callable[[str], None] | None = None,
    ) -> dict[str, Any]:
        """Execute an OpenAI-compatible vision chat completion with key rotation and self-healing."""
        if not self.model:
            raise AiClientError(
                "Model selection is required. Fetch and select a model in Workspace -> AI Engine.",
                code="MODEL_SELECTION_REQUIRED",
            )

        use_dns = self.transport is None
        if use_dns:
            endpoint_url = await asyncio.to_thread(
                resolve_chat_endpoint, self.base_url, resolve_dns=True
            )
        else:
            endpoint_url = resolve_chat_endpoint(self.base_url, resolve_dns=False)
        is_local = is_allowed_local_llm_url(self.base_url)

        if not self.rotator.keys and not is_local:
            raise AiClientError(
                f"API key is required for provider: {self.provider or self.base_url}",
                code="API_KEY_MISSING",
            )

        profile = get_model_request_profile(self.model)
        eff_model = (
            re.sub(r"^models/", "", self.model)
            if self.provider.lower() == "gemini"
            else self.model
        )
        mutable_payload: dict[str, Any] = {
            "model": eff_model,
            "messages": copy.deepcopy(messages),
        }

        if temperature is not None and not profile["strict_temperature"]:
            mutable_payload["temperature"] = temperature

        token_budget = (
            max_completion_tokens
            if max_completion_tokens is not None
            else (max_tokens if max_tokens is not None else profile["recommended_max_tokens"])
        )
        if profile["use_max_completion_tokens"]:
            mutable_payload["max_completion_tokens"] = token_budget
        else:
            mutable_payload["max_tokens"] = token_budget

        if response_format is not None and profile["supports_response_format"]:
            mutable_payload["response_format"] = response_format

        eff_reasoning = reasoning_effort or profile["reasoning_effort"]
        if eff_reasoning:
            mutable_payload["reasoning_effort"] = eff_reasoning

        start_idx = _next_round_robin_index() if request_index is None else int(request_index)
        key_idx, active_key, initial_wait = self.rotator.select_key(start_idx)
        if self.rotator.keys and key_idx < 0:
            dead_code, dead_reason = self.rotator.last_dead_error()
            raise AiClientError(
                f"All {len(self.rotator.keys)} API keys failed ({dead_code}). {dead_reason}",
                code=dead_code,
            )
        if initial_wait > 0.0:
            await self._wait(initial_wait, cancel_event)

        adaptations: list[str] = []
        retry_cb = on_retry or self.on_retry
        attempt = 0

        running_loop = asyncio.get_running_loop()
        reused_client = (
            self._pooled_client
            if (
                self._pooled_client is not None
                and not self._pooled_client.is_closed
                and self._pooled_loop is running_loop
            )
            else None
        )
        client_cm = (
            contextlib.nullcontext(reused_client)
            if reused_client is not None
            else _build_async_client(timeout=self.timeout, transport=self.transport)
        )
        async with client_cm as client:
            while attempt <= self.max_retries:
                if cancel_event is not None and cancel_event.is_set():
                    raise AiClientError("Request cancelled by user.", code="ABORTED")

                headers = build_provider_headers(
                    provider_name=self.provider,
                    base_url=self.base_url,
                    active_key=active_key,
                )

                try:
                    response = await _send_with_safe_redirects(
                        client,
                        "POST",
                        endpoint_url,
                        headers=headers,
                        json_body=mutable_payload,
                        resolve_dns=use_dns,
                    )
                except AiClientError:
                    raise
                except (httpx.TimeoutException, httpx.RequestError) as exc:
                    if cancel_event is not None and cancel_event.is_set():
                        raise AiClientError("Request cancelled by user.", code="ABORTED") from exc
                    if attempt < self.max_retries:
                        delay = calculate_backoff_delay(attempt, self.base_delay)
                        emit_raw_debug_log(
                            "ai:retry",
                            f"{type(exc).__name__} from {self.provider or endpoint_url} (attempt {attempt + 1}/{self.max_retries + 1})",
                        )
                        if retry_cb is not None:
                            retry_cb(
                                f"AI network error ({type(exc).__name__}) - retrying in {delay:.1f}s..."
                            )
                        await self._wait(delay, cancel_event)
                        attempt += 1
                        continue
                    raise AiClientError(
                        f"Network error: {exc}",
                        code="NETWORK_ERROR",
                        details=str(exc),
                    ) from exc

                status = response.status_code
                if 200 <= status < 300:
                    try:
                        data = response.json()
                    except ValueError as exc:
                        raise AiClientError(
                            f"Provider returned malformed JSON: {exc}",
                            code="PROVIDER_INVALID_RESPONSE",
                            status=status,
                            details=response.text[:300],
                        ) from exc
                    if isinstance(data, dict):
                        data["_adaptations"] = list(adaptations)
                    extracted = extract_chat_completion_content(data)
                    extracted["model"] = mutable_payload["model"]
                    extracted["used_key_index"] = key_idx
                    return extracted

                err_text = response.text or ""

                # Per-key auth/payment faults (401/402/403): retire dead key & failover when healthy keys remain
                if status in _DEAD_KEY_STATUS_CODES:
                    err_code = "PAYMENT_REQUIRED" if status == 402 else "API_KEY_INVALID"
                    err_msg = (
                        "Payment required or insufficient provider credits. Run Verify in the AI Engine Inspector to check key status."
                        if status == 402
                        else "Unauthorized or invalid API key. Run Verify in the AI Engine Inspector to check and remove invalid keys."
                    )
                    if active_key and len(self.rotator.keys) > 1:
                        self.rotator.mark_dead(active_key, code=err_code, reason=err_msg)
                        next_idx, next_key, wait_seconds = self.rotator.select_key()
                        if next_idx >= 0 and next_key:
                            emit_raw_debug_log(
                                "ai:key_failover",
                                f"HTTP {status} ({err_code}) on key #{key_idx + 1} - retiring dead key and failing over to key #{next_idx + 1}.",
                                level="WARNING",
                            )
                            if retry_cb is not None:
                                retry_cb(
                                    f"HTTP {status} on key #{key_idx + 1} ({err_code}) - skipping dead key and failing over to key #{next_idx + 1}."
                                )
                            if wait_seconds > 0.0:
                                await self._wait(wait_seconds, cancel_event)
                            key_idx = next_idx
                            active_key = next_key
                            continue
                        raise AiClientError(
                            f"All {len(self.rotator.keys)} API keys failed ({err_code}). {err_msg}",
                            code=err_code,
                            status=status,
                            details=err_text,
                        )
                    raise AiClientError(
                        err_msg,
                        code=err_code,
                        status=status,
                        details=err_text,
                    )
                if status == 404:
                    raise AiClientError(
                        f"Model not found on provider endpoint: {mutable_payload.get('model', '')}. Refresh models in the AI Engine Inspector and select an available model.",
                        code="MODEL_NOT_FOUND",
                        status=status,
                        details=err_text,
                    )
                if status == 413:
                    raise AiClientError(
                        "Media payload is too large for the provider endpoint (HTTP 413). Try lowering Vision Prep resolution in Settings.",
                        code="PAYLOAD_TOO_LARGE",
                        status=status,
                        details=err_text,
                    )
                if status == 422:
                    snippet = _summarize_provider_error(err_text, 150)
                    msg = (
                        f"Provider rejected request (HTTP 422: {snippet}). The selected model may not support image/vision inputs."
                        if snippet
                        else "Provider rejected request (HTTP 422). The selected model may not support image/vision inputs."
                    )
                    raise AiClientError(
                        msg,
                        code="UNPROCESSABLE_REQUEST",
                        status=status,
                        details=err_text,
                    )

                # Single-pass HTTP 400 parameter self-healing
                if (
                    status == 400
                    and attempt < self.max_retries
                    and adapt_payload_for_400(mutable_payload, err_text, adaptations)
                ):
                    attempt += 1
                    continue

                # Rate limit or transient server error: apply per-key Retry-After cooldown and rotate
                if status in _RETRYABLE_STATUS_CODES:
                    retry_after = parse_retry_after_seconds(response.headers)
                    delay = calculate_backoff_delay(attempt, self.base_delay, retry_after)
                    cooldown_secs = retry_after if retry_after is not None else delay
                    if active_key:
                        self.rotator.mark_cooldown(active_key, cooldown_secs)

                    if attempt < self.max_retries:
                        emit_raw_debug_log(
                            "ai:retry",
                            f"HTTP {status} from {self.provider or endpoint_url} (attempt {attempt + 1}/{self.max_retries + 1}): {_summarize_provider_error(err_text, 200)}",
                        )
                        next_idx, next_key, wait_seconds = self.rotator.select_key()
                        if self.rotator.keys and next_idx < 0:
                            dead_code, dead_reason = self.rotator.last_dead_error()
                            raise AiClientError(
                                f"All {len(self.rotator.keys)} API keys failed ({dead_code}). {dead_reason}",
                                code=dead_code,
                            )
                        if self.rotator.keys and wait_seconds <= 0.0 and next_key != active_key:
                            if retry_cb is not None:
                                retry_cb(
                                    f"HTTP {status} on key #{key_idx + 1} - rotating immediately to key #{next_idx + 1}."
                                )
                            key_idx = next_idx
                            active_key = next_key
                            attempt += 1
                            continue

                        sleep_for = max(delay, wait_seconds)
                        if retry_cb is not None:
                            retry_cb(
                                f"AI provider returned HTTP {status} (attempt {attempt + 1}/{self.max_retries + 1}) - retrying in {sleep_for:.1f}s..."
                            )
                        await self._wait(sleep_for, cancel_event)
                        key_idx, active_key, _ = self.rotator.select_key()
                        if self.rotator.keys and key_idx < 0:
                            dead_code, dead_reason = self.rotator.last_dead_error()
                            raise AiClientError(
                                f"All {len(self.rotator.keys)} API keys failed ({dead_code}). {dead_reason}",
                                code=dead_code,
                            )
                        attempt += 1
                        continue

                if status == 408:
                    raise AiClientError(
                        "Provider request timed out (HTTP 408). Retry or lower concurrent Workers.",
                        code="PROVIDER_SERVER_ERROR",
                        status=status,
                        details=err_text,
                    )
                if status == 429:
                    raise AiClientError(
                        "Rate limit exceeded. Try adding multiple API keys, increasing Delay, or lowering Workers.",
                        code="RATE_LIMIT_EXCEEDED",
                        status=status,
                        details=err_text,
                        retry_after=parse_retry_after_seconds(response.headers),
                    )
                if 500 <= status < 600:
                    snippet = _summarize_provider_error(err_text, 160)
                    msg = (
                        f"Provider server is temporarily overloaded or unavailable (HTTP {status}: {snippet})."
                        if snippet
                        else f"Provider server is temporarily overloaded or unavailable (HTTP {status})."
                    )
                    raise AiClientError(
                        msg,
                        code="PROVIDER_SERVER_ERROR",
                        status=status,
                        details=err_text,
                    )

                raise AiClientError(
                    f"Provider API error ({status}): {_summarize_provider_error(err_text, 150)}",
                    code="API_REQUEST_FAILED",
                    status=status,
                    details=err_text,
                )

        raise AiClientError(
            "AI request failed after exhausting retries.",
            code="API_REQUEST_FAILED",
        )

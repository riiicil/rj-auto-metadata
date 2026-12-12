"""Bridge authentication, API key masking/encryption, log redaction, and SSRF protection."""

from __future__ import annotations

import asyncio
import base64
import contextvars
import copy
import hashlib
import hmac
import ipaddress
import logging
import os
import re
import secrets
import socket
import ssl
import threading
from collections.abc import Callable, Iterable
from typing import Any
from urllib.parse import parse_qs, urljoin, urlparse

import httpcore
import httpx
from starlette.responses import JSONResponse

logger = logging.getLogger(__name__)

_EPHEMERAL_BRIDGE_TOKEN: str = secrets.token_hex(32)
_ENC_V1_PREFIX = "enc:v1:"

# Explicit local LLM ports allowed when targeting loopback hosts (e.g., Ollama, LM Studio).
LOCAL_LLM_ALLOWED_PORTS = frozenset({11434, 1234})

_CGNAT_NETWORK = ipaddress.IPv4Network("100.64.0.0/10")
BULLET_MASK_CHAR = "\u2022"
_BULLET_MASK_RE = re.compile(r"^\u2022{4,}$")
_SECRET_FIELD_KEYS = frozenset({"api_key", "api_keys", "api_keys_by_provider"})
SECRET_FIELD_KEYS = _SECRET_FIELD_KEYS
_NON_CANONICAL_NUMERIC_LABEL_RE = re.compile(r"^(?:0x[0-9a-f]+|[0-9]+)$")

_decrypt_failure_lock = threading.Lock()
_last_decrypt_failure_count: int = 0
_active_decrypt_failure_counter: contextvars.ContextVar[list[int] | None] = contextvars.ContextVar(
    "rjam_active_decrypt_failure_counter",
    default=None,
)


class SafeStorageUnavailableError(RuntimeError):
    """Raised when OS safeStorage encryption is unavailable and plaintext fallback is disabled."""


class MaskedSecretInputError(ValueError):
    """Raised when an incoming API key payload contains Unicode bullet mask characters."""


class SSRFBlockedError(ValueError):
    """Raised when a URL, redirect target, or resolved IP violates SSRF policy."""


def is_encrypted_secret_token(value: Any) -> bool:
    """Return True when ``value`` is an undecrypted ``enc:v1:...`` ciphertext blob."""
    return isinstance(value, str) and value.strip().startswith(_ENC_V1_PREFIX)


def contains_bullet_mask_char(value: Any) -> bool:
    """Return True when ``value`` contains the Unicode bullet mask character (``\\u2022``)."""
    return isinstance(value, str) and BULLET_MASK_CHAR in value


def assert_no_bullet_mask_secrets(value: Any) -> None:
    """Reject any incoming secret string, list, or provider dict containing ``\\u2022`` fragments."""
    if isinstance(value, str):
        if BULLET_MASK_CHAR in value:
            raise MaskedSecretInputError(
                "API key input cannot contain bullet mask characters. Re-enter or paste valid API keys."
            )
        return
    if isinstance(value, list):
        for item in value:
            assert_no_bullet_mask_secrets(item)
        return
    if isinstance(value, dict):
        for entry in value.values():
            assert_no_bullet_mask_secrets(entry)


def normalize_provider_key_map(value: Any) -> Any:
    """Normalize newline/comma string key pools inside a provider->keys dict into ``list[str]``."""
    if not isinstance(value, dict):
        return value
    normalized: dict[str, Any] = {}
    for prov, raw_pool in value.items():
        if isinstance(raw_pool, str):
            normalized[prov] = [
                tok.strip() for tok in re.split(r"[\r\n,]+", raw_pool) if tok.strip()
            ]
        elif isinstance(raw_pool, list):
            items: list[Any] = []
            for entry in raw_pool:
                if isinstance(entry, str):
                    items.extend(
                        tok.strip() for tok in re.split(r"[\r\n,]+", entry) if tok.strip()
                    )
                else:
                    items.append(entry)
            normalized[prov] = items
        else:
            normalized[prov] = raw_pool
    return normalized


def is_safe_storage_configured() -> bool:
    """Return True when RJ_SAFE_STORAGE_KEY is configured for secret encryption."""
    return _get_safe_storage_keys() is not None


def _allow_plaintext_secret_fallback() -> bool:
    raw = (os.environ.get("RJ_ALLOW_PLAINTEXT_SECRETS") or "").strip().lower()
    return raw in ("1", "true", "yes")


def _record_decrypt_failure() -> None:
    counter = _active_decrypt_failure_counter.get()
    if counter is not None:
        counter[0] += 1
        return
    global _last_decrypt_failure_count
    with _decrypt_failure_lock:
        _last_decrypt_failure_count += 1


def _get_decrypt_failure_count() -> int:
    with _decrypt_failure_lock:
        return _last_decrypt_failure_count


def reset_safe_storage_runtime_state() -> None:
    """Reset runtime safeStorage decrypt-failure telemetry (used by test isolation)."""
    global _last_decrypt_failure_count
    with _decrypt_failure_lock:
        _last_decrypt_failure_count = 0


def get_safe_storage_status() -> dict[str, Any]:
    """Return non-sensitive OS safeStorage encryption, key-reset, and decrypt-failure status."""
    configured = is_safe_storage_configured()
    key_reset = (os.environ.get("RJ_SAFE_STORAGE_KEY_RESET") or "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    reason = (os.environ.get("RJ_SAFE_STORAGE_REASON") or "").strip() or (
        "ok" if configured else "os_encryption_unavailable"
    )
    return {
        "available": configured,
        "key_reset": key_reset,
        "decrypt_failures": _get_decrypt_failure_count(),
        "plaintext_fallback_allowed": _allow_plaintext_secret_fallback(),
        "reason": reason,
    }

_SECRET_REDACTION_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"(Authorization['\"]?\s*[:=]\s*['\"]?Bearer\s+)[^\s,;\"'\}]+", re.IGNORECASE),
        r"\1[REDACTED]",
    ),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._\-+/=]{8,}"), "Bearer [REDACTED]"),
    (
        re.compile(r"(X-Bridge-Token['\"]?\s*[:=]\s*['\"]?)[^\s,;\"'\}]+", re.IGNORECASE),
        r"\1[REDACTED]",
    ),
    (
        re.compile(
            r"([?&](?:api[_-]?key|token|key|secret|password)=)[^&\s\"']+",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
    (
        re.compile(
            r"((?:api[_-]?key|bridge[_-]?token|secret)['\"]?\s*[:=]\s*['\"]?)[^\s,;\"'\}]+",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
    (re.compile(r"\benc:v1:[A-Za-z0-9_\-=]{12,}"), "enc:v1:[REDACTED]"),
    (re.compile(r"\bsk-(?:or-v1-|proj-)?[A-Za-z0-9_\-]{10,}"), "[REDACTED_KEY]"),
    (re.compile(r"\bgsk_[A-Za-z0-9_\-]{10,}"), "[REDACTED_KEY]"),
    (re.compile(r"\bAIza[0-9A-Za-z\-_]{16,}"), "[REDACTED_KEY]"),
)


def get_bridge_token() -> str:
    """Return the active per-launch bridge token, falling back to a per-process secret."""
    env_token = (os.environ.get("RJ_BRIDGE_TOKEN") or "").strip()
    if env_token:
        return env_token
    return _EPHEMERAL_BRIDGE_TOKEN


def is_protected_bridge_path(path: str) -> bool:
    """Return True when the ASGI request path belongs to /api or /ws bridge routes."""
    normalized = path or "/"
    return (
        normalized == "/api"
        or normalized.startswith("/api/")
        or normalized == "/ws"
        or normalized.startswith("/ws/")
    )


class BridgeAuthMiddleware:
    """Pure ASGI middleware enforcing X-Bridge-Token on HTTP and WebSocket /api/* and /ws/* routes."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        scope_type = scope.get("type")
        if scope_type not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        if not is_protected_bridge_path(path):
            await self.app(scope, receive, send)
            return

        # Allow CORS preflight requests to reach CORSMiddleware unchallenged.
        if scope_type == "http" and scope.get("method", "").upper() == "OPTIONS":
            await self.app(scope, receive, send)
            return

        headers = {
            k.decode("latin-1").lower(): v.decode("latin-1").strip()
            for k, v in scope.get("headers", [])
        }
        provided = headers.get("x-bridge-token", "")

        if scope_type == "websocket" and not provided:
            qs = parse_qs(scope.get("query_string", b"").decode("latin-1"))
            token_list = qs.get("token", [])
            if token_list:
                provided = token_list[0].strip()

        expected = get_bridge_token()

        if scope_type == "http":
            if not provided:
                resp = JSONResponse({"detail": "Missing X-Bridge-Token header."}, status_code=401)
                await resp(scope, receive, send)
                return
            if not hmac.compare_digest(provided, expected):
                resp = JSONResponse({"detail": "Invalid X-Bridge-Token."}, status_code=403)
                await resp(scope, receive, send)
                return
            await self.app(scope, receive, send)
            return

        # WebSocket rejection before handshake accept.
        if not provided or not hmac.compare_digest(provided, expected):
            await send(
                {
                    "type": "websocket.close",
                    "code": 1008,
                    "reason": "Unauthorized bridge token",
                }
            )
            return

        await self.app(scope, receive, send)


def redact_secrets(text: Any) -> str:
    """Redact API keys, bridge tokens, bearer headers, and enc:v1 blobs from log strings."""
    if text is None:
        return ""
    output = str(text)
    for pattern, replacement in _SECRET_REDACTION_PATTERNS:
        output = pattern.sub(replacement, output)
    for runtime_secret in (
        get_bridge_token(),
        _EPHEMERAL_BRIDGE_TOKEN,
        (os.environ.get("RJ_SAFE_STORAGE_KEY") or "").strip(),
    ):
        if runtime_secret and len(runtime_secret) >= 8 and runtime_secret in output:
            output = output.replace(runtime_secret, "[REDACTED]")
    return output


def mask_secret_value(secret: Any) -> Any:
    """Mask an API key string, list, or provider dict without leaking plaintext or ciphertext."""
    if secret is None:
        return secret
    if isinstance(secret, list):
        return [mask_secret_value(item) for item in secret]
    if isinstance(secret, dict):
        return {k: mask_secret_value(v) for k, v in secret.items()}
    if not isinstance(secret, str):
        return secret

    if "\n" in secret:
        lines = [mask_secret_value(line) if line.strip() else "" for line in secret.splitlines()]
        return "\n".join(lines)

    if "," in secret:
        masked_parts = [mask_secret_value(part.strip()) for part in secret.split(",") if part.strip()]
        return ", ".join(masked_parts)

    trimmed = secret.strip()
    if not trimmed:
        return ""
    if trimmed.startswith(_ENC_V1_PREFIX):
        return "****"
    if trimmed.startswith("****") or ("..." in trimmed and len(trimmed) <= 16):
        return trimmed
    if len(trimmed) < 14:
        return "****"
    return f"{trimmed[:4]}...{trimmed[-4:]}"


def compute_api_key_lengths_by_provider(settings_dict: dict[str, Any]) -> dict[str, list[int]]:
    """Return non-sensitive character lengths per saved API key (0 for undecrypted blobs)."""
    raw_map = settings_dict.get("api_keys_by_provider")
    if not isinstance(raw_map, dict):
        return {}
    lengths_by_provider: dict[str, list[int]] = {}
    for provider, raw_pool in raw_map.items():
        name = str(provider or "").strip()
        if not name:
            continue
        if isinstance(raw_pool, list):
            items = [str(item).strip() for item in raw_pool if str(item).strip()]
        elif isinstance(raw_pool, str):
            items = [ln.strip() for ln in raw_pool.replace(",", "\n").splitlines() if ln.strip()]
        else:
            items = []
        lengths_by_provider[name] = [
            0 if tok.startswith(_ENC_V1_PREFIX) else len(tok) for tok in items
        ]
    return lengths_by_provider


def mask_settings_secrets(settings_dict: dict[str, Any]) -> dict[str, Any]:
    """Return a deep copy of settings with all API keys masked for safe UI reads."""
    cloned = copy.deepcopy(settings_dict)

    def _walk(node: Any) -> None:
        if isinstance(node, dict):
            for k, v in list(node.items()):
                if k in _SECRET_FIELD_KEYS:
                    node[k] = mask_secret_value(v)
                else:
                    _walk(v)
        elif isinstance(node, list):
            for item in node:
                _walk(item)

    _walk(cloned)
    return cloned


def _get_safe_storage_keys() -> tuple[bytes, bytes] | None:
    raw = (os.environ.get("RJ_SAFE_STORAGE_KEY") or "").strip()
    if not raw:
        return None
    enc_key = hashlib.sha256(b"rjam:storage:enc:" + raw.encode("utf-8")).digest()
    mac_key = hashlib.sha256(b"rjam:storage:mac:" + raw.encode("utf-8")).digest()
    return enc_key, mac_key


def _xor_keystream(enc_key: bytes, nonce: bytes, data: bytes) -> bytes:
    out = bytearray(len(data))
    pos = 0
    counter = 0
    while pos < len(data):
        block = hashlib.sha256(enc_key + nonce + counter.to_bytes(4, "big")).digest()
        take = min(len(block), len(data) - pos)
        for i in range(take):
            out[pos + i] = data[pos + i] ^ block[i]
        pos += take
        counter += 1
    return bytes(out)


def encrypt_secret_for_storage(value: Any) -> Any:
    """Encrypt secret strings with HMAC-SHA256 when RJ_SAFE_STORAGE_KEY is set."""
    if value is None:
        return value
    if isinstance(value, list):
        return [encrypt_secret_for_storage(item) for item in value]
    if isinstance(value, dict):
        return {k: encrypt_secret_for_storage(v) for k, v in value.items()}
    if not isinstance(value, str):
        return value

    if not value.strip() or value.startswith(_ENC_V1_PREFIX):
        return value

    keys = _get_safe_storage_keys()
    if keys is None:
        if _allow_plaintext_secret_fallback():
            logger.warning(
                "Persisting plaintext secret because RJ_ALLOW_PLAINTEXT_SECRETS override is enabled."
            )
            return value
        raise SafeStorageUnavailableError(
            "OS safeStorage encryption is unavailable. Refusing to persist plaintext API keys."
        )

    enc_key, mac_key = keys
    nonce = os.urandom(16)
    ciphertext = _xor_keystream(enc_key, nonce, value.encode("utf-8"))
    tag = hmac.new(mac_key, b"enc:v1:" + nonce + ciphertext, hashlib.sha256).digest()
    token = base64.urlsafe_b64encode(nonce + tag + ciphertext).decode("ascii")
    return f"{_ENC_V1_PREFIX}{token}"


def decrypt_secret_from_storage(value: Any) -> Any:
    """Decrypt enc:v1: secret values sealed with RJ_SAFE_STORAGE_KEY.

    Opaque enc:v1:... payloads written directly by Electron safeStorage when
    RJ_SAFE_STORAGE_KEY is absent are returned unchanged for external decryption.
    """
    if value is None:
        return value
    if isinstance(value, list):
        return [decrypt_secret_from_storage(item) for item in value]
    if isinstance(value, dict):
        return {k: decrypt_secret_from_storage(v) for k, v in value.items()}
    if not isinstance(value, str):
        return value

    if not value.startswith(_ENC_V1_PREFIX):
        return value

    keys = _get_safe_storage_keys()
    if keys is None:
        return value

    enc_key, mac_key = keys
    try:
        blob = base64.urlsafe_b64decode(value[len(_ENC_V1_PREFIX) :].encode("ascii"))
        if len(blob) < 48:
            raise ValueError("Truncated encrypted secret payload.")
        nonce = blob[:16]
        tag = blob[16:48]
        ciphertext = blob[48:]
        expected_tag = hmac.new(mac_key, b"enc:v1:" + nonce + ciphertext, hashlib.sha256).digest()
        if not hmac.compare_digest(tag, expected_tag):
            raise ValueError("Encrypted secret HMAC verification failed.")
        plaintext = _xor_keystream(enc_key, nonce, ciphertext)
        return plaintext.decode("utf-8")
    except (ValueError, UnicodeDecodeError, TypeError) as exc:
        _record_decrypt_failure()
        logger.warning("Failed to decrypt stored secret value: %s", exc)
        return ""


def _transform_settings_secrets(
    settings_dict: dict[str, Any], fn: Callable[[Any], Any]
) -> dict[str, Any]:
    cloned = copy.deepcopy(settings_dict)

    def _walk(node: Any) -> None:
        if isinstance(node, dict):
            for k, v in list(node.items()):
                if k in _SECRET_FIELD_KEYS:
                    node[k] = fn(v)
                else:
                    _walk(v)
        elif isinstance(node, list):
            for item in node:
                _walk(item)

    _walk(cloned)
    return cloned


def encrypt_settings_secrets(settings_dict: dict[str, Any]) -> dict[str, Any]:
    """Return a deep copy of settings with API key fields encrypted for SQLite storage."""
    return _transform_settings_secrets(settings_dict, encrypt_secret_for_storage)


def decrypt_settings_secrets_with_status(settings_dict: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """Decrypt backend-encrypted secrets and return ``(decrypted_settings, decrypt_failure_count)``."""
    counter = [0]
    token = _active_decrypt_failure_counter.set(counter)
    try:
        decrypted = _transform_settings_secrets(settings_dict, decrypt_secret_from_storage)
    finally:
        _active_decrypt_failure_counter.reset(token)
    global _last_decrypt_failure_count
    with _decrypt_failure_lock:
        _last_decrypt_failure_count = counter[0]
    return decrypted, counter[0]


def decrypt_settings_secrets(settings_dict: dict[str, Any]) -> dict[str, Any]:
    """Return a deep copy of settings with backend-encrypted secrets decrypted."""
    decrypted, _ = decrypt_settings_secrets_with_status(settings_dict)
    return decrypted


def is_bullet_mask_placeholder(value: str) -> bool:
    """Return True when ``value`` is a pure UI bullet placeholder string (e.g. '••••••••')."""
    return bool(_BULLET_MASK_RE.match(str(value or "").strip()))


def _split_secret_pool_tokens(raw: str) -> list[str]:
    return [tok.strip() for tok in re.split(r"[\r\n,]+", raw) if tok.strip()]


def _unmask_secret_list(new_items: list[Any], existing_items: list[Any]) -> list[Any]:
    old_items = [str(item) for item in existing_items if isinstance(item, str) and item.strip()]
    old_masks = [mask_secret_value(old) for old in old_items]
    used_old_indices: set[int] = set()

    resolved_list: list[Any] = []
    for idx, item in enumerate(new_items):
        if not isinstance(item, str):
            resolved_list.append(item)
            continue
        stripped = item.strip()
        if not stripped:
            continue
        if BULLET_MASK_CHAR in stripped:
            raise MaskedSecretInputError(
                "API key input cannot contain bullet mask characters. Re-enter or paste valid API keys."
            )

        if idx < len(old_items) and idx not in used_old_indices and stripped == old_masks[idx]:
            used_old_indices.add(idx)
            resolved_list.append(old_items[idx])
            continue

        if stripped != "****":
            match_idx = next(
                (
                    j
                    for j, masked in enumerate(old_masks)
                    if j not in used_old_indices and masked == stripped
                ),
                None,
            )
            if match_idx is not None:
                used_old_indices.add(match_idx)
                resolved_list.append(old_items[match_idx])
                continue
        else:
            unused_star_indices = [
                j
                for j, masked in enumerate(old_masks)
                if j not in used_old_indices and masked == "****"
            ]
            if len(unused_star_indices) == 1:
                only_idx = unused_star_indices[0]
                used_old_indices.add(only_idx)
                resolved_list.append(old_items[only_idx])
                continue

        resolved_list.append(stripped)
    return resolved_list


def unmask_preserved_secrets(new_val: Any, existing_val: Any) -> Any:
    """Preserve stored secrets when a caller saves back unchanged masked previews.

    Rejects any incoming value containing Unicode bullet mask characters (``\\u2022``)
    so partial or ambiguous bullet placeholders can never corrupt or mis-delete real keys.
    """
    assert_no_bullet_mask_secrets(new_val)

    if isinstance(new_val, dict) and isinstance(existing_val, dict):
        existing_by_lower: dict[str, Any] = {}
        for existing_key, existing_entry in existing_val.items():
            norm_key = str(existing_key or "").strip().casefold()
            if norm_key and norm_key not in existing_by_lower:
                existing_by_lower[norm_key] = existing_entry

        result: dict[str, Any] = {}
        for k, v in new_val.items():
            if k in existing_val:
                result[k] = unmask_preserved_secrets(v, existing_val[k])
            else:
                norm_k = str(k or "").strip().casefold()
                if norm_k in existing_by_lower:
                    result[k] = unmask_preserved_secrets(v, existing_by_lower[norm_k])
                else:
                    result[k] = v
        return result

    if isinstance(new_val, list) and isinstance(existing_val, list):
        return _unmask_secret_list(new_val, existing_val)

    if isinstance(new_val, str) and isinstance(existing_val, list):
        return _unmask_secret_list(_split_secret_pool_tokens(new_val), existing_val)

    if isinstance(new_val, list) and isinstance(existing_val, str):
        return _unmask_secret_list(new_val, _split_secret_pool_tokens(existing_val))

    if isinstance(new_val, str) and isinstance(existing_val, str):
        if "\n" in new_val or "," in new_val or "\n" in existing_val or "," in existing_val:
            old_tokens = _split_secret_pool_tokens(existing_val)
            old_masks = [mask_secret_value(old) for old in old_tokens]
            used_old_indices: set[int] = set()
            token_idx = 0

            def _resolve_token(stripped_tok: str) -> str:
                nonlocal token_idx
                if not stripped_tok:
                    return ""
                resolved = stripped_tok
                if (
                    token_idx < len(old_tokens)
                    and token_idx not in used_old_indices
                    and stripped_tok == old_masks[token_idx]
                ):
                    used_old_indices.add(token_idx)
                    resolved = old_tokens[token_idx]
                elif stripped_tok != "****":
                    match_idx = next(
                        (
                            j
                            for j, masked in enumerate(old_masks)
                            if j not in used_old_indices and masked == stripped_tok
                        ),
                        None,
                    )
                    if match_idx is not None:
                        used_old_indices.add(match_idx)
                        resolved = old_tokens[match_idx]
                token_idx += 1
                return resolved

            merged_lines: list[str] = []
            for line in new_val.splitlines():
                if not line.strip():
                    merged_lines.append(line)
                elif "," in line:
                    resolved_parts = [
                        res
                        for part in line.split(",")
                        if part.strip()
                        for res in (_resolve_token(part.strip()),)
                        if res
                    ]
                    if resolved_parts:
                        merged_lines.append(", ".join(resolved_parts))
                else:
                    resolved_line = _resolve_token(line.strip())
                    if resolved_line:
                        merged_lines.append(resolved_line)
            return "\n".join(merged_lines)

        if new_val.strip() and new_val.strip() == mask_secret_value(existing_val):
            return existing_val
        return new_val

    return new_val


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if getattr(ip_obj, "ipv4_mapped", None) is not None:
        ip_obj = ip_obj.ipv4_mapped
    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    ):
        return True
    return bool(isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in _CGNAT_NETWORK)


def _normalize_hostname_ascii(hostname: str) -> str:
    """Normalize a hostname or IP literal to canonical lowercase ASCII/IDNA form."""
    host = (hostname or "").strip()
    if not host:
        return ""
    if host.startswith("[") and host.endswith("]"):
        host = host[1:-1]
    if "%" in host:
        host = host.split("%", 1)[0]
    if not host:
        return ""
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 or ch == "\\" for ch in host):
        raise SSRFBlockedError(f"Invalid hostname characters in {hostname!r}.")

    if ":" in host:
        try:
            ip = ipaddress.ip_address(host)
        except ValueError as exc:
            raise SSRFBlockedError(f"Invalid IPv6 hostname {hostname!r}: {exc}") from exc
        return str(ip).lower()

    try:
        return host.encode("idna").decode("ascii").lower().strip()
    except UnicodeError as exc:
        raise SSRFBlockedError(f"Invalid IDNA hostname {hostname!r}: {exc}") from exc


def is_blocked_hostname(hostname: str) -> bool:
    """Return True when a hostname or IP literal targets loopback, link-local, metadata, or private ranges."""
    try:
        normalized = _normalize_hostname_ascii(hostname)
    except ValueError:
        return True

    host = normalized.rstrip(".")
    if not host:
        return True
    if host in ("localhost", "127.0.0.1", "0.0.0.0", "::1", "::", "metadata", "metadata.google.internal"):
        return True
    if host.endswith(".local") or host.endswith(".internal") or host.endswith(".localhost"):
        return True

    try:
        ip = ipaddress.ip_address(host)
        return _is_blocked_ip(ip)
    except ValueError:
        pass

    # Reject non-canonical numeric/hex/octal IPv4 literals (e.g. 2130706433, 0x7f000001, 0177.0.0.1, 127.1)
    labels = host.split(".")
    return bool(labels and all(_NON_CANONICAL_NUMERIC_LABEL_RE.match(label) for label in labels))


def resolve_and_validate_host_ips(
    hostname: str,
    port: int,
    *,
    allow_local_llm: bool = False,
) -> list[str]:
    """Resolve and validate every returned IP for ``hostname:port``, returning unique safe IP strings."""
    host_ascii = _normalize_hostname_ascii(hostname)
    host_cmp = host_ascii.rstrip(".")

    if is_blocked_hostname(host_cmp):
        if allow_local_llm and host_cmp in ("localhost", "127.0.0.1", "::1") and port in LOCAL_LLM_ALLOWED_PORTS:
            if host_cmp in ("127.0.0.1", "::1"):
                return [host_cmp]
            infos = socket.getaddrinfo("localhost", port, type=socket.SOCK_STREAM)
            local_ips: list[str] = []
            for info in infos:
                addr = info[4][0]
                if "%" in addr:
                    addr = addr.split("%", 1)[0]
                try:
                    ip = ipaddress.ip_address(addr)
                except ValueError:
                    continue
                if getattr(ip, "ipv4_mapped", None) is not None:
                    ip = ip.ipv4_mapped
                if not ip.is_loopback:
                    raise SSRFBlockedError(
                        f"Blocked base_url host '{host_ascii}': resolved IP '{addr}' is not loopback."
                    )
                ip_str = str(ip)
                if ip_str not in local_ips:
                    local_ips.append(ip_str)
            if not local_ips:
                raise OSError(f"No loopback IP addresses resolved for host '{host_ascii}'")
            return local_ips

        raise SSRFBlockedError(
            f"Blocked base_url host '{host_cmp}': private, link-local, metadata, and unauthorized loopback addresses are rejected."
        )

    try:
        ip = ipaddress.ip_address(host_cmp)
        return [str(ip)]
    except ValueError:
        pass

    infos = socket.getaddrinfo(host_ascii, port, type=socket.SOCK_STREAM)
    resolved_ips: list[str] = []
    for info in infos:
        addr = info[4][0]
        if "%" in addr:
            addr = addr.split("%", 1)[0]
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            continue
        if _is_blocked_ip(ip):
            raise SSRFBlockedError(
                f"Blocked base_url host '{host_ascii}': resolved IP '{addr}' is private or restricted."
            )
        ip_str = str(ip)
        if ip_str not in resolved_ips:
            resolved_ips.append(ip_str)

    if not resolved_ips:
        raise OSError(f"No IP addresses resolved for host '{host_ascii}'")
    return resolved_ips


def _validate_resolved_dns(hostname: str, port: int) -> None:
    try:
        resolve_and_validate_host_ips(hostname, port, allow_local_llm=False)
    except SSRFBlockedError:
        raise
    except OSError as exc:
        raise ValueError(f"Failed to resolve host '{hostname}': {exc}") from exc


def validate_ai_base_url(
    base_url: str,
    *,
    allow_local_llm: bool = True,
    resolve_dns: bool = False,
) -> str:
    """Validate an OpenAI-compatible or download URL against scheme and SSRF restrictions.

    Raises:
        ValueError: When scheme, userinfo, port, hostname, or resolved IP is unsafe.
    """
    cleaned = (base_url or "").strip()
    if not cleaned:
        raise ValueError("base_url cannot be empty.")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        raise SSRFBlockedError("base_url cannot contain whitespace or control characters.")

    parsed = urlparse(cleaned)
    try:
        hx_url = httpx.URL(cleaned)
    except httpx.InvalidURL as exc:
        raise SSRFBlockedError(f"Invalid URL syntax: {exc}") from exc

    scheme = (parsed.scheme or "").lower()
    hx_scheme = (hx_url.scheme or "").lower()
    if scheme not in ("http", "https") or scheme != hx_scheme:
        raise ValueError(f"Unsupported URL scheme '{scheme}'. Only http and https are allowed.")

    if parsed.username or parsed.password or hx_url.username or hx_url.password:
        raise ValueError("URL credentials (user:pass@) are not allowed.")

    parsed_host_raw = (parsed.hostname or "").strip()
    hx_raw_host = hx_url.raw_host.decode("ascii", errors="strict").strip()
    if not parsed_host_raw or not hx_raw_host:
        raise ValueError("base_url must contain a valid hostname.")

    try:
        explicit_port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid URL port: {exc}") from exc
    if explicit_port is not None and not (1 <= explicit_port <= 65535):
        raise SSRFBlockedError(f"Invalid URL port: {explicit_port}")

    default_port = 443 if scheme == "https" else 80
    parsed_eff_port = explicit_port if explicit_port is not None else default_port
    hx_eff_port = hx_url.port if hx_url.port is not None else default_port
    if parsed_eff_port != hx_eff_port:
        raise SSRFBlockedError("URL port mismatch detected across URL parsers.")

    parsed_host_ascii = _normalize_hostname_ascii(parsed_host_raw)
    hx_host_ascii = _normalize_hostname_ascii(hx_raw_host)
    if parsed_host_ascii != hx_host_ascii:
        raise SSRFBlockedError(
            f"Blocked base_url host '{parsed_host_raw}': hostname normalization mismatch."
        )

    if is_blocked_hostname(hx_host_ascii):
        raw_lower = parsed_host_raw.lower()
        if raw_lower.startswith("[") and raw_lower.endswith("]"):
            raw_lower = raw_lower[1:-1]
        is_explicit_loopback = (
            raw_lower in ("localhost", "127.0.0.1", "::1")
            and hx_host_ascii in ("localhost", "127.0.0.1", "::1")
        )
        if allow_local_llm and is_explicit_loopback and explicit_port in LOCAL_LLM_ALLOWED_PORTS:
            return cleaned
        raise SSRFBlockedError(
            f"Blocked base_url host '{hx_host_ascii}': private, link-local, metadata, and unauthorized loopback addresses are rejected."
        )

    if resolve_dns:
        _validate_resolved_dns(hx_host_ascii, parsed_eff_port)

    return cleaned


def is_allowed_local_llm_url(base_url: str) -> bool:
    """Return True if ``base_url`` targets an explicit local LLM loopback port (11434/1234)."""
    try:
        validate_ai_base_url(base_url, allow_local_llm=True, resolve_dns=False)
    except ValueError:
        return False
    try:
        validate_ai_base_url(base_url, allow_local_llm=False, resolve_dns=False)
    except ValueError:
        return True
    return False


class PinnedSafeAsyncNetworkBackend(httpcore.AsyncNetworkBackend):
    """Async network backend that validates DNS results and pins TCP sockets to verified IPs."""

    def __init__(
        self,
        *,
        allow_local_llm: bool = False,
        inner: httpcore.AsyncNetworkBackend | None = None,
    ) -> None:
        self._allow_local_llm = bool(allow_local_llm)
        self._inner = inner or httpcore.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        try:
            validated_ips = await asyncio.to_thread(
                resolve_and_validate_host_ips,
                host,
                port,
                allow_local_llm=self._allow_local_llm,
            )
        except SSRFBlockedError:
            raise
        except ValueError as exc:
            raise SSRFBlockedError(str(exc)) from exc
        except OSError as exc:
            raise httpcore.ConnectError(f"Failed to resolve host '{host}': {exc}") from exc

        last_exc: BaseException | None = None
        for ip_str in validated_ips:
            try:
                return await self._inner.connect_tcp(
                    host=ip_str,
                    port=port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout, OSError) as exc:
                last_exc = exc
        if last_exc is not None:
            raise last_exc
        raise httpcore.ConnectError(f"Failed to connect to resolved IPs for '{host}'")

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        raise SSRFBlockedError("Unix domain sockets are disabled for outbound HTTP requests.")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


class SafePinnedAsyncHTTPTransport(httpx.AsyncHTTPTransport):
    """HTTPX async transport enforcing resolved-IP pinning without TOCTOU DNS rebinding."""

    def __init__(
        self,
        *,
        allow_local_llm: bool = False,
        verify: ssl.SSLContext | str | bool = True,
        cert: Any = None,
        trust_env: bool = True,
        http1: bool = True,
        http2: bool = False,
        limits: httpx.Limits | None = None,
        retries: int = 0,
        local_address: str | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
        network_backend: httpcore.AsyncNetworkBackend | None = None,
    ) -> None:
        effective_limits = limits or httpx.Limits(max_connections=100, max_keepalive_connections=20)
        ssl_context = httpx.create_ssl_context(verify=verify, cert=cert, trust_env=trust_env)
        self._pinned_backend = PinnedSafeAsyncNetworkBackend(
            allow_local_llm=allow_local_llm,
            inner=network_backend,
        )
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=ssl_context,
            max_connections=effective_limits.max_connections,
            max_keepalive_connections=effective_limits.max_keepalive_connections,
            keepalive_expiry=effective_limits.keepalive_expiry,
            http1=http1,
            http2=http2,
            retries=retries,
            local_address=local_address,
            network_backend=self._pinned_backend,
            socket_options=socket_options,
        )


def validate_redirect_url(
    current_url: str,
    location: str,
    *,
    allow_local_llm: bool = True,
    resolve_dns: bool = False,
) -> str:
    """Validate an HTTP redirect target against SSRF rules and HTTPS->HTTP downgrades."""
    loc = (location or "").strip()
    if not loc:
        raise ValueError("Empty HTTP redirect Location header.")

    target = urljoin(current_url, loc)
    src_scheme = (urlparse(current_url).scheme or "").lower()
    dst_scheme = (urlparse(target).scheme or "").lower()
    if src_scheme == "https" and dst_scheme == "http":
        raise ValueError("Blocked unsafe redirect downgrading HTTPS to HTTP.")

    return validate_ai_base_url(
        target,
        allow_local_llm=allow_local_llm,
        resolve_dns=resolve_dns,
    )


def assert_safe_redirect(
    response: Any,
    *,
    allow_local_llm: bool = True,
    resolve_dns: bool = False,
) -> str | None:
    """Check an httpx response for a redirect and validate its Location target if present."""
    status = getattr(response, "status_code", 0)
    if status not in (301, 302, 303, 307, 308):
        return None
    headers = getattr(response, "headers", {}) or {}
    location = headers.get("location") or headers.get("Location") or ""
    request_url = str(getattr(response, "url", "") or getattr(getattr(response, "request", None), "url", "") or "")
    return validate_redirect_url(
        request_url,
        location,
        allow_local_llm=allow_local_llm,
        resolve_dns=resolve_dns,
    )


async def validate_ai_base_url_async(
    base_url: str,
    *,
    allow_local_llm: bool = True,
    resolve_dns: bool = False,
) -> str:
    """Validate an OpenAI-compatible or download URL without blocking the asyncio loop on DNS."""
    if not resolve_dns:
        return validate_ai_base_url(
            base_url,
            allow_local_llm=allow_local_llm,
            resolve_dns=False,
        )
    return await asyncio.to_thread(
        validate_ai_base_url,
        base_url,
        allow_local_llm=allow_local_llm,
        resolve_dns=True,
    )


async def assert_safe_redirect_async(
    response: Any,
    *,
    allow_local_llm: bool = True,
    resolve_dns: bool = False,
) -> str | None:
    """Async redirect SSRF check offloading blocking DNS resolution off the event loop."""
    status = getattr(response, "status_code", 0)
    if status not in (301, 302, 303, 307, 308):
        return None
    if not resolve_dns:
        return assert_safe_redirect(
            response,
            allow_local_llm=allow_local_llm,
            resolve_dns=False,
        )
    return await asyncio.to_thread(
        assert_safe_redirect,
        response,
        allow_local_llm=allow_local_llm,
        resolve_dns=True,
    )

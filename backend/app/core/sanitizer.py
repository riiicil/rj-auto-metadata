"""LLM JSON extraction, case-insensitive normalization, smart clamping, and metadata sanitizers."""

from __future__ import annotations

import json
import re
import unicodedata
from typing import Any

PLATFORM_KEYWORD_LIMITS: dict[str, int] = {
    "adobestock": 49,
    "shutterstock": 50,
    "123rf": 50,
    "vecteezy": 50,
    "depositphotos": 50,
    "miricanvas": 25,
    "default": 50,
}

BANNED_TRADEMARK_KEYWORDS: tuple[str, ...] = (
    "apple",
    "iphone",
    "ipad",
    "nike",
    "adidas",
    "disney",
    "lego",
    "coca-cola",
    "coca cola",
    "pepsi",
    "google",
    "microsoft",
)

BANNED_GENERAL_KEYWORDS: tuple[str, ...] = (
    "isolated",
    "white background",
    "no people",
    "copy space",
    "copyspace",
    "best",
    "top",
    "high quality",
    "trademark",
    "brand",
)

BANNED_FILETYPE_KEYWORDS: tuple[str, ...] = (
    "vector",
    "vectors",
    "eps",
    "svg",
    "jpg",
    "jpeg",
    "png",
    "video",
    "footage",
    "photo",
    "image",
    "images",
    "clipart",
    "illustration",
)

def _compile_word_boundary_pattern(term: str, *, hyphen_or_space: bool = False) -> re.Pattern[str]:
    escaped = re.escape(term)
    if hyphen_or_space:
        escaped = escaped.replace(r"\-", r"[-\s]")
    else:
        escaped = escaped.replace(r"\ ", r"\s*")
    return re.compile(rf"\b{escaped}\b", re.IGNORECASE)


_TRADEMARK_PATTERNS: tuple[re.Pattern[str], ...] = tuple(
    _compile_word_boundary_pattern(brand, hyphen_or_space=True)
    for brand in BANNED_TRADEMARK_KEYWORDS
)
_GENERAL_BANNED_PATTERNS: tuple[re.Pattern[str], ...] = tuple(
    _compile_word_boundary_pattern(term)
    for term in BANNED_GENERAL_KEYWORDS
)
_FILETYPE_BANNED_PATTERNS: tuple[re.Pattern[str], ...] = tuple(
    _compile_word_boundary_pattern(ft)
    for ft in BANNED_FILETYPE_KEYWORDS
)

_REASONING_BLOCK_RE = re.compile(
    r"<(?:think|reasoning)\b[^>]*>[\s\S]*?</(?:think|reasoning)>",
    re.IGNORECASE,
)
_FENCE_OPEN_RE = re.compile(r"^\s*```(?:json|JSON)?\s*\r?\n?")
_FENCE_CLOSE_RE = re.compile(r"\r?\n?\s*```\s*$")
_ABBREVIATIONS: frozenset[str] = frozenset(
    {
        "dr",
        "mr",
        "mrs",
        "ms",
        "prof",
        "sr",
        "jr",
        "st",
        "no",
        "vs",
        "inc",
        "ltd",
        "co",
        "corp",
        "fig",
        "vol",
        "approx",
        "etc",
        "e.g",
        "i.e",
    }
)

_WINDOWS_RESERVED_STEMS: frozenset[str] = frozenset(
    {"con", "prn", "aux", "nul"}
    | {f"com{i}" for i in range(1, 10)}
    | {f"lpt{i}" for i in range(1, 10)}
)

_KEY_ALIAS_MAP: dict[str, tuple[str, int]] = {
    "title": ("title", 0),
    "headline": ("title", 1),
    "objectname": ("title", 2),
    "description": ("description", 0),
    "caption": ("description", 1),
    "desc": ("description", 2),
    "keywords": ("keywords", 0),
    "tags": ("keywords", 1),
    "tag_list": ("keywords", 2),
    "adobe_stock_category": ("adobe_stock_category", 0),
    "as_category": ("adobe_stock_category", 1),
    "adobestock_category": ("adobe_stock_category", 2),
    "category": ("adobe_stock_category", 3),
    "shutterstock_category": ("shutterstock_category", 0),
    "ss_category": ("shutterstock_category", 1),
    "category_1": ("shutterstock_category", 2),
    "is_mature_content": ("is_mature_content", 0),
    "mature_content": ("is_mature_content", 1),
    "shutterstock_mature": ("is_mature_content", 2),
    "is_mature": ("is_mature_content", 3),
    "is_nudity": ("is_nudity", 0),
    "nudity": ("is_nudity", 1),
    "depositphotos_nudity": ("is_nudity", 2),
}

_PARTIAL_STR_FIELD_RE = re.compile(
    r'"(?P<key>title|headline|description|caption|desc|adobe_stock_category|as_category|adobestock_category|category|shutterstock_category|ss_category|category_1)"'
    r'\s*:\s*"(?P<val>(?:\\.|[^"\\])*)"',
    re.IGNORECASE,
)
_PARTIAL_BOOL_FIELD_RE = re.compile(
    r'"(?P<key>is_mature_content|mature_content|shutterstock_mature|is_mature|is_nudity|nudity|depositphotos_nudity)"'
    r'\s*:\s*(?P<val>true|false|"true"|"false"|"yes"|"no"|1|0)',
    re.IGNORECASE,
)
_PARTIAL_KW_START_RE = re.compile(
    r'"(?:keywords|tags|tag_list)"\s*:\s*\[',
    re.IGNORECASE,
)
_PARTIAL_QUOTED_ITEM_RE = re.compile(r'"((?:\\.|[^"\\])*)"')


class MalformedJsonError(ValueError):
    """Structured JSON extraction error matching ``MALFORMED_JSON_RESPONSE``."""

    def __init__(self, message: str, snippet: str = "") -> None:
        super().__init__(message)
        self.code = "MALFORMED_JSON_RESPONSE"
        self.snippet = snippet


def strip_reasoning_tags(raw_text: str) -> str:
    """Remove closed ``<think>`` and ``<reasoning>`` blocks before JSON extraction."""
    return _REASONING_BLOCK_RE.sub("", str(raw_text or "")).strip()


def strip_markdown_fences(raw_text: str) -> str:
    """Remove surrounding markdown code fences while leaving JSON intact."""
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = _FENCE_OPEN_RE.sub("", text, count=1)
        text = _FENCE_CLOSE_RE.sub("", text, count=1)
        return text.strip()
    fence_match = re.search(r"```(?:json|JSON)?\s*\r?\n([\s\S]*?)\r?\n?\s*```", text)
    if fence_match:
        return fence_match.group(1).strip()
    return text


def _remove_trailing_commas(snippet: str) -> str:
    """Strip trailing commas before ``}`` or ``]`` outside JSON string literals."""
    out: list[str] = []
    in_string = False
    escape = False
    n = len(snippet)
    i = 0
    while i < n:
        ch = snippet[i]
        if in_string:
            out.append(ch)
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_string = False
            i += 1
            continue

        if ch == '"':
            in_string = True
            out.append(ch)
            i += 1
            continue

        if ch == ",":
            j = i + 1
            while j < n and snippet[j] in " \t\r\n":
                j += 1
            if j < n and snippet[j] in ("}", "]"):
                i += 1
                continue

        out.append(ch)
        i += 1
    return "".join(out)


def _iter_balanced_json_objects(text: str):
    n = len(text)
    i = 0
    while i < n:
        if text[i] != "{":
            i += 1
            continue
        depth = 1
        in_string = False
        escape = False
        matched_end = -1
        for idx in range(i + 1, n):
            ch = text[idx]
            if in_string:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_string = False
                continue
            if ch == '"':
                in_string = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    matched_end = idx
                    break
        if matched_end != -1:
            yield text[i : matched_end + 1]
            i = matched_end + 1
        else:
            i += 1


def _decode_json_string_literal(escaped: str) -> str:
    try:
        return str(json.loads(f'"{escaped}"'))
    except ValueError:
        return escaped


def _salvage_partial_metadata(raw_text: str) -> dict[str, Any] | None:
    salvaged: dict[str, Any] = {}
    for match in _PARTIAL_STR_FIELD_RE.finditer(raw_text):
        key = match.group("key")
        val = _decode_json_string_literal(match.group("val"))
        if key not in salvaged:
            salvaged[key] = val

    for match in _PARTIAL_BOOL_FIELD_RE.finditer(raw_text):
        key = match.group("key")
        if key not in salvaged:
            salvaged[key] = _coerce_bool(match.group("val").strip('"'))

    kw_match = _PARTIAL_KW_START_RE.search(raw_text)
    if kw_match:
        tail = raw_text[kw_match.end() :]
        closing_bracket = tail.find("]")
        arr_body = tail[:closing_bracket] if closing_bracket != -1 else tail
        kws = [_decode_json_string_literal(m.group(1)) for m in _PARTIAL_QUOTED_ITEM_RE.finditer(arr_body)]
        if kws:
            salvaged["keywords"] = kws

    if not salvaged:
        return None
    return salvaged


def extract_and_parse_json(raw_text: str, *, allow_partial: bool = False) -> dict[str, Any]:
    """Extract and parse a JSON metadata object from raw LLM output."""
    if not isinstance(raw_text, str) or not raw_text.strip():
        raise MalformedJsonError(
            "MALFORMED_JSON_RESPONSE: Empty or non-string response",
            str(raw_text or ""),
        )

    cleaned = strip_markdown_fences(strip_reasoning_tags(raw_text))

    for candidate in (cleaned, _remove_trailing_commas(cleaned)):
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass

    parsed_objects: list[dict[str, Any]] = []
    last_error: Exception | None = None
    last_snippet = ""
    for span in _iter_balanced_json_objects(cleaned):
        repaired = _remove_trailing_commas(span)
        try:
            obj = json.loads(repaired)
            if isinstance(obj, dict):
                parsed_objects.append(obj)
                lowered_keys = {str(k).strip().lower() for k in obj}
                if lowered_keys & {"title", "description", "keywords", "tags"}:
                    return obj
        except json.JSONDecodeError as exc:
            last_error = exc
            last_snippet = repaired[:300]

    if parsed_objects:
        return parsed_objects[0]

    if allow_partial:
        salvaged = _salvage_partial_metadata(cleaned)
        if salvaged is not None:
            return salvaged

    if last_error is not None:
        raise MalformedJsonError(
            f"MALFORMED_JSON_RESPONSE: {last_error}",
            last_snippet,
        ) from last_error

    raise MalformedJsonError(
        "MALFORMED_JSON_RESPONSE: No valid JSON object found in response",
        cleaned[:200],
    )


def normalize_llm_metadata_keys(raw_obj: dict[str, Any]) -> dict[str, Any]:
    """Normalize arbitrary key casing and aliases into canonical metadata keys."""
    if not isinstance(raw_obj, dict):
        return {}

    priorities: dict[str, int] = {}
    normalized: dict[str, Any] = {}

    for raw_key, raw_val in raw_obj.items():
        lk = str(raw_key or "").strip().lower()
        if not lk:
            continue
        mapping = _KEY_ALIAS_MAP.get(lk)
        if mapping is not None:
            canon_key, rank = mapping
            if canon_key not in priorities or rank < priorities[canon_key]:
                priorities[canon_key] = rank
                normalized[canon_key] = raw_val
        elif lk not in normalized:
            normalized[lk] = raw_val

    return normalized


def _is_abbreviation_boundary(text: str, punct_index: int) -> bool:
    if punct_index < 0 or punct_index >= len(text) or text[punct_index] != ".":
        return False
    prefix = text[:punct_index]
    token_match = re.search(r"([A-Za-z][A-Za-z.]*)$", prefix)
    if not token_match:
        return False
    token = token_match.group(1).lower()
    if len(token) == 1:
        return True
    return token in _ABBREVIATIONS


def smart_clamp(
    text: str,
    max_limit: int,
    *,
    ensure_trailing_period: bool = True,
    min_sentence_ratio: float = 0.6,
) -> str:
    """Clamp text at a valid sentence or word boundary without mid-word or early-period cuts."""
    cleaned = re.sub(r"\s+", " ", str(text or "")).strip()
    if not cleaned or max_limit <= 0:
        return ""

    if ensure_trailing_period:
        if cleaned.endswith("."):
            if len(cleaned) <= max_limit:
                return cleaned
        elif len(cleaned) + 1 <= max_limit:
            return f"{cleaned}."
    elif len(cleaned) <= max_limit:
        return cleaned

    best_sentence = ""
    for match in re.finditer(r"[.!?](?=\s)", cleaned):
        end_pos = match.end()
        candidate = cleaned[:end_pos].strip()
        if len(candidate) > max_limit:
            break
        if _is_abbreviation_boundary(cleaned, match.start()):
            continue
        if len(candidate) >= max_limit * min_sentence_ratio:
            best_sentence = candidate

    if best_sentence:
        if ensure_trailing_period and not best_sentence.endswith("."):
            if len(best_sentence) + 1 <= max_limit:
                return f"{best_sentence}."
        else:
            return best_sentence

    reserve = 1 if ensure_trailing_period else 0
    budget = max(1, max_limit - reserve)

    if len(cleaned) > budget:
        slice_part = cleaned[:budget]
        if cleaned[budget : budget + 1] not in ("", " "):
            last_ws = slice_part.rfind(" ")
            if last_ws > 0:
                slice_part = slice_part[:last_ws]
        slice_part = slice_part.rstrip(" ,;:-.")
        if not slice_part:
            slice_part = cleaned[:budget].rstrip(" ,;:-.") or cleaned[:budget]
    else:
        slice_part = cleaned.rstrip(" ,;:-.")

    if ensure_trailing_period:
        if max_limit == 1:
            return "."
        trimmed = slice_part[: max_limit - 1].rstrip(" ,;:-.")
        return f"{trimmed}." if trimmed else "."

    return slice_part[:max_limit].strip()


def _filter_allowed_text(text: str, allowed_punct: frozenset[str]) -> str:
    normalized = unicodedata.normalize("NFC", str(text or ""))
    out = [
        ch if (ch.isalnum() or ch.isspace() or ch in allowed_punct) else " "
        for ch in normalized
    ]
    return re.sub(r"\s+", " ", "".join(out)).strip()


def sanitize_title(
    raw_title: str,
    *,
    max_chars: int = 200,
    keep_colon: bool = False,
    ensure_trailing_period: bool = True,
) -> str:
    """Normalize Unicode title text, strip disallowed characters, and smart-clamp."""
    text = str(raw_title or "")
    if not text.strip():
        return ""
    if not keep_colon:
        text = text.replace(":", " -")
    allowed = frozenset({",", ".", "-"} | ({":"} if keep_colon else set()))
    cleaned = _filter_allowed_text(text, allowed)
    if not cleaned:
        return ""
    return smart_clamp(cleaned, max_chars, ensure_trailing_period=ensure_trailing_period)


def sanitize_description(
    raw_description: str,
    *,
    max_chars: int = 250,
    ensure_trailing_period: bool = True,
) -> str:
    """Normalize Unicode description text and smart-clamp to ``max_chars``."""
    text = str(raw_description or "")
    if not text.strip():
        return ""
    cleaned = _filter_allowed_text(text, frozenset({",", ".", "-", ":"}))
    if not cleaned:
        return ""
    return smart_clamp(cleaned, max_chars, ensure_trailing_period=ensure_trailing_period)


def _split_keyword_candidates(raw_keywords: Any) -> list[str]:
    if raw_keywords is None:
        return []
    if isinstance(raw_keywords, (list, tuple, set)):
        items: list[str] = []
        for entry in raw_keywords:
            if entry is None:
                continue
            items.extend(re.split(r"[,;\r\n]+", str(entry)))
        return items
    if isinstance(raw_keywords, str):
        return re.split(r"[,;\r\n]+", raw_keywords)
    return []


def _clean_single_keyword(
    raw_tag: str,
    *,
    is_vecteezy: bool,
    max_words: int,
) -> str | None:
    normalized = unicodedata.normalize("NFC", str(raw_tag or "")).strip()
    if not normalized:
        return None

    chars = [ch if (ch.isalnum() or ch.isspace() or ch == "-") else " " for ch in normalized]
    tag = re.sub(r"\s+", " ", "".join(chars)).strip(" -")
    if len(tag) < 2:
        return None

    words = [w for w in tag.split(" ") if w]
    if not words or len(words) > max_words:
        return None

    if any(pat.search(tag) for pat in _TRADEMARK_PATTERNS):
        return None
    if any(pat.search(tag) for pat in _GENERAL_BANNED_PATTERNS):
        return None
    if is_vecteezy and any(pat.search(tag) for pat in _FILETYPE_BANNED_PATTERNS):
        return None

    return tag


def _normalize_single_manual_keyword(
    raw_tag: str,
    *,
    strip_filetype_keywords: bool = False,
) -> str | None:
    """Normalize whitespace/punctuation for a manual keyword without AI blocklists or word caps."""
    normalized = unicodedata.normalize("NFC", str(raw_tag or "")).strip()
    if not normalized:
        return None

    chars = [ch if (ch.isalnum() or ch.isspace() or ch == "-") else " " for ch in normalized]
    tag = re.sub(r"\s+", " ", "".join(chars)).strip(" -")
    if not tag:
        return None

    if strip_filetype_keywords and any(pat.search(tag) for pat in _FILETYPE_BANNED_PATTERNS):
        return None

    return tag


def sanitize_manual_keywords(
    raw_keywords: Any,
    *,
    target_count: int = 50,
    platform: str = "default",
    strip_filetype_keywords: bool = False,
) -> list[str]:
    """Normalize explicit user-edited keywords, deduplicate case-insensitively, and clamp count.

    Preserves legitimate stock/Editorial keywords (including brand names, general stock phrases
    such as ``white background`` or ``copy space``, and multi-word phrases) that AI-output
    sanitization filters out.
    """
    norm_platform = str(platform or "default").strip().lower()
    platform_cap = PLATFORM_KEYWORD_LIMITS.get(norm_platform, PLATFORM_KEYWORD_LIMITS["default"])
    effective_limit = min(max(1, int(target_count or 50)), platform_cap)

    seen_lower: set[str] = set()
    final_tags: list[str] = []

    for raw_item in _split_keyword_candidates(raw_keywords):
        cleaned = _normalize_single_manual_keyword(
            raw_item,
            strip_filetype_keywords=strip_filetype_keywords,
        )
        if not cleaned:
            continue
        key = cleaned.casefold()
        if key in seen_lower:
            continue
        seen_lower.add(key)
        final_tags.append(cleaned)
        if len(final_tags) >= effective_limit:
            break

    return final_tags


def sanitize_keywords(
    raw_keywords: Any,
    *,
    target_count: int = 49,
    inject_keywords: str | list[str] | None = None,
    platform: str = "default",
    max_words: int = 2,
) -> list[str]:
    """Prepend lightly normalized ``inject_keywords``, filter AI tags, dedup case-insensitively, and clamp."""
    norm_platform = str(platform or "default").strip().lower()
    is_vecteezy = norm_platform == "vecteezy"
    platform_cap = PLATFORM_KEYWORD_LIMITS.get(norm_platform, PLATFORM_KEYWORD_LIMITS["default"])
    effective_limit = min(max(1, int(target_count or 49)), platform_cap)

    injected_candidates = _split_keyword_candidates(inject_keywords)
    raw_candidates = _split_keyword_candidates(raw_keywords)

    seen_lower: set[str] = set()
    final_tags: list[str] = []

    for raw_item in injected_candidates:
        if len(final_tags) >= effective_limit:
            break
        cleaned = _normalize_single_manual_keyword(
            raw_item,
            strip_filetype_keywords=is_vecteezy,
        )
        if not cleaned:
            continue
        key = cleaned.casefold()
        if key in seen_lower:
            continue
        seen_lower.add(key)
        final_tags.append(cleaned)

    for raw_item in raw_candidates:
        if len(final_tags) >= effective_limit:
            break
        cleaned = _clean_single_keyword(
            raw_item,
            is_vecteezy=is_vecteezy,
            max_words=max_words,
        )
        if not cleaned:
            continue
        key = cleaned.casefold()
        if key in seen_lower:
            continue
        seen_lower.add(key)
        final_tags.append(cleaned)

    return final_tags


def sanitize_filename(
    raw_name: str,
    *,
    max_length: int = 120,
    fallback: str = "untitled",
) -> str:
    """Sanitize a filesystem stem preserving Unicode while blocking illegal chars & Windows device names."""
    text = unicodedata.normalize("NFC", str(raw_name or ""))
    text = text.replace("_", " ")
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", text)
    text = re.sub(r"\s+", " ", text).strip(" .")

    if not text:
        text = fallback

    if max_length > 0 and len(text) > max_length:
        cut = text[:max_length]
        last_ws = cut.rfind(" ")
        if last_ws > 0:
            cut = cut[:last_ws]
        text = cut.strip(" .-") or text[:max_length].strip(" .-")

    if not text:
        text = fallback

    if "." in text:
        stem, rest = text.split(".", 1)
        dot_ext = f".{rest}"
    else:
        stem, dot_ext = text, ""

    if stem.strip().lower() in _WINDOWS_RESERVED_STEMS:
        suffix = "_file"
        max_stem_len = max(1, max_length - len(suffix) - len(dot_ext))
        safe_stem = stem.strip()[:max_stem_len] + suffix
        text = f"{safe_stem}{dot_ext}"

    return text[:max_length].strip(" .") or fallback


def _coerce_bool(value: Any, default: bool = False) -> bool:
    """Parse flexible JSON/text boolean representations safely."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        token = value.strip().lower()
        if token in {"true", "yes", "1", "y", "on"}:
            return True
        if token in {"false", "no", "0", "n", "off", ""}:
            return False
    return default


def _normalize_shutterstock_category(raw_cat: Any) -> str:
    cleaned = str(raw_cat or "").strip()
    if not cleaned:
        return ""
    lower = cleaned.lower()
    if lower == "sports/recreaction":
        return "Sports/Recreation"
    return cleaned


def sanitize_metadata(
    raw_metadata: str | dict[str, Any],
    *,
    title_max_chars: int = 200,
    desc_max_chars: int = 250,
    keyword_count: int = 49,
    inject_keywords: str | list[str] | None = None,
    platform: str = "default",
    allow_partial: bool = False,
    require_essential: bool = True,
) -> dict[str, Any]:
    """Parse, normalize keys, sanitize text/tags, and apply pre-EXIF keyword injection."""
    if isinstance(raw_metadata, str):
        parsed = extract_and_parse_json(raw_metadata, allow_partial=allow_partial)
    elif isinstance(raw_metadata, dict):
        parsed = dict(raw_metadata)
    else:
        raise MalformedJsonError("MALFORMED_JSON_RESPONSE: Unsupported metadata payload type.")

    normalized = normalize_llm_metadata_keys(parsed)
    title = sanitize_title(
        str(normalized.get("title") or ""),
        max_chars=title_max_chars,
    )
    description = sanitize_description(
        str(normalized.get("description") or ""),
        max_chars=desc_max_chars,
    )

    if require_essential and not title and not description:
        raise MalformedJsonError(
            "MALFORMED_JSON_RESPONSE: AI returned empty title and description.",
            json.dumps(normalized)[:200],
        )

    keywords = sanitize_keywords(
        normalized.get("keywords"),
        target_count=keyword_count,
        inject_keywords=inject_keywords,
        platform=platform,
    )

    return {
        "title": title,
        "description": description,
        "keywords": keywords,
        "adobe_stock_category": str(normalized.get("adobe_stock_category") or "").strip(),
        "shutterstock_category": _normalize_shutterstock_category(
            normalized.get("shutterstock_category")
        ),
        "is_mature_content": _coerce_bool(normalized.get("is_mature_content"), False),
        "is_nudity": _coerce_bool(normalized.get("is_nudity"), False),
    }

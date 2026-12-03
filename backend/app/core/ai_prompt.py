"""Stateless microstock prompt engine with full Advanced parameter wiring."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

PRIORITY_PRESETS: dict[str, dict[str, int]] = {
    "Detailed": {
        "title_min_words": 6,
        "title_max_chars": 180,
        "desc_min_words": 6,
        "desc_max_chars": 180,
    },
    "Balanced": {
        "title_min_words": 5,
        "title_max_chars": 165,
        "desc_min_words": 5,
        "desc_max_chars": 165,
    },
    "Less": {
        "title_min_words": 4,
        "title_max_chars": 150,
        "desc_min_words": 4,
        "desc_max_chars": 150,
    },
}

_PRIORITY_ALIASES: dict[str, str] = {
    "detailed": "Detailed",
    "details": "Detailed",
    "kualitas": "Detailed",
    "balanced": "Balanced",
    "less": "Less",
    "fast": "Less",
    "custom": "Custom",
}

CUSTOM_BOUNDS_FIELD_PAIRS: tuple[tuple[str, str], ...] = (
    ("title_min_words", "custom_title_min"),
    ("title_max_chars", "custom_title_max"),
    ("desc_min_words", "custom_desc_min"),
    ("desc_max_chars", "custom_desc_max"),
)

# Authoritative Adobe Stock CSV category IDs (1..21; never 10001..10988 web DOM IDs).
ADOBE_STOCK_CATEGORIES: dict[str, str] = {
    "1": "Animals",
    "2": "Buildings and Architecture",
    "3": "Business",
    "4": "Drinks",
    "5": "The Environment",
    "6": "States of Mind",
    "7": "Food",
    "8": "Graphic Resources",
    "9": "Hobbies and Leisure",
    "10": "Industry",
    "11": "Landscapes",
    "12": "Lifestyle",
    "13": "People",
    "14": "Plants and Flowers",
    "15": "Culture and Religion",
    "16": "Science",
    "17": "Social Issues",
    "18": "Sports",
    "19": "Technology",
    "20": "Transport",
    "21": "Travel",
}

# Authoritative Shutterstock categories (26 Image vs 19 Video, aligned with RJ_AIO_Metadata).
SHUTTERSTOCK_IMAGE_CATEGORIES: tuple[str, ...] = (
    "Abstract",
    "Animals/Wildlife",
    "Arts",
    "Backgrounds/Textures",
    "Beauty/Fashion",
    "Buildings/Landmarks",
    "Business/Finance",
    "Celebrities",
    "Education",
    "Food and drink",
    "Healthcare/Medical",
    "Holidays",
    "Industrial",
    "Interiors",
    "Miscellaneous",
    "Nature",
    "Objects",
    "Parks/Outdoor",
    "People",
    "Religion",
    "Science",
    "Signs/Symbols",
    "Sports/Recreation",
    "Technology",
    "Transportation",
    "Vintage",
)

SHUTTERSTOCK_VIDEO_CATEGORIES: tuple[str, ...] = (
    "Animals/Wildlife",
    "Arts",
    "Backgrounds/Textures",
    "Buildings/Landmarks",
    "Business/Finance",
    "Education",
    "Food and drink",
    "Healthcare/Medical",
    "Holidays",
    "Industrial",
    "Nature",
    "Objects",
    "People",
    "Religion",
    "Science",
    "Signs/Symbols",
    "Sports/Recreation",
    "Technology",
    "Transportation",
)

FORBIDDEN_KEYWORDS: tuple[str, ...] = (
    "best",
    "top",
    "isolated",
    "white background",
    "no people",
    "copy space",
    "copyspace",
    "trademark",
    "brand",
)


@dataclass(frozen=True)
class PromptConfig:
    """Immutable configuration controlling prompt generation per job/asset."""

    priority: str = "Detailed"
    title_min_words: int = 0
    title_max_chars: int = 0
    desc_min_words: int = 0
    desc_max_chars: int = 0
    keyword_count: int = 49
    hint: str = ""
    custom_instruction: str = ""
    inject_keywords: str = ""
    is_png: bool = False
    is_video: bool = False
    is_vector: bool = False
    auto_category: bool = True
    auto_detect_mature_nudity: bool = False
    language: str = "en"


def normalize_priority(priority: str) -> str:
    """Normalize priority label or legacy alias into a canonical v4 priority key."""
    return _PRIORITY_ALIASES.get(str(priority or "").strip().lower(), "Detailed")


def resolve_prompt_bounds(config: PromptConfig) -> dict[str, int]:
    """Resolve independent title and description bounds from preset + explicit overrides."""
    norm = normalize_priority(config.priority)
    base = PRIORITY_PRESETS.get(norm, PRIORITY_PRESETS["Detailed"])

    def _pick(explicit: int, default_val: int) -> int:
        return int(explicit) if int(explicit or 0) > 0 else int(default_val)

    return {
        "title_min_words": _pick(config.title_min_words, base["title_min_words"]),
        "title_max_chars": _pick(config.title_max_chars, base["title_max_chars"]),
        "desc_min_words": _pick(config.desc_min_words, base["desc_min_words"]),
        "desc_max_chars": _pick(config.desc_max_chars, base["desc_max_chars"]),
    }


def _to_positive_int(val: Any) -> int:
    try:
        num = int(val)
        return num if num > 0 else 0
    except (TypeError, ValueError):
        return 0


def sync_custom_bounds_override(
    target: dict[str, Any],
    overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Synchronize ``title_*``/``desc_*`` and ``custom_*`` bounds when priority is ``Custom``."""
    if normalize_priority(str(target.get("priority") or "Detailed")) != "Custom":
        return target
    if not overrides:
        return target

    for base_key, custom_key in CUSTOM_BOUNDS_FIELD_PAIRS:
        has_base = overrides.get(base_key) is not None
        has_custom = overrides.get(custom_key) is not None
        if has_base and not has_custom:
            target[custom_key] = overrides[base_key]
        elif has_custom and not has_base:
            target[base_key] = overrides[custom_key]
    return target


def build_prompt_config_from_settings(
    settings: dict[str, Any],
    *,
    overrides: dict[str, Any] | None = None,
    is_png: bool = False,
    is_video: bool = False,
    is_vector: bool = False,
) -> PromptConfig:
    """Construct an immutable ``PromptConfig`` from persisted application settings."""
    merged = dict(settings or {})
    if overrides:
        for key, val in overrides.items():
            if val is not None:
                merged[key] = val
        sync_custom_bounds_override(merged, overrides)

    priority = normalize_priority(str(merged.get("priority") or "Detailed"))

    if priority == "Custom":
        detailed_defaults = PRIORITY_PRESETS["Detailed"]

        def _pick_custom_bound(base_key: str, custom_key: str, detailed_default: int) -> int:
            custom_val = _to_positive_int(merged.get(custom_key))
            base_val = _to_positive_int(merged.get(base_key))
            if custom_val > 0 and base_val > 0 and custom_val != base_val:
                if custom_val == detailed_default and base_val != detailed_default:
                    return base_val
                return custom_val
            return custom_val or base_val

        t_min = _pick_custom_bound(
            "title_min_words", "custom_title_min", detailed_defaults["title_min_words"]
        )
        t_max = _pick_custom_bound(
            "title_max_chars", "custom_title_max", detailed_defaults["title_max_chars"]
        )
        d_min = _pick_custom_bound(
            "desc_min_words", "custom_desc_min", detailed_defaults["desc_min_words"]
        )
        d_max = _pick_custom_bound(
            "desc_max_chars", "custom_desc_max", detailed_defaults["desc_max_chars"]
        )
    else:
        t_min = 0
        t_max = 0
        d_min = 0
        d_max = 0

    kw_count = _to_positive_int(merged.get("keyword_count")) or 49
    auto_cat = merged.get("auto_kategori")
    if auto_cat is None:
        auto_cat = merged.get("auto_category", True)

    return PromptConfig(
        priority=priority,
        title_min_words=t_min,
        title_max_chars=t_max,
        desc_min_words=d_min,
        desc_max_chars=d_max,
        keyword_count=max(5, min(50, kw_count)),
        hint=str(merged.get("hint") or "").strip(),
        custom_instruction=str(merged.get("custom_instruction") or "").strip(),
        inject_keywords=str(merged.get("inject_keywords") or "").strip(),
        is_png=is_png,
        is_video=is_video,
        is_vector=is_vector,
        auto_category=bool(auto_cat),
        auto_detect_mature_nudity=bool(merged.get("auto_detect_mature_nudity", False)),
        language=str(merged.get("language") or "en").strip() or "en",
    )


def build_metadata_prompt(config: PromptConfig) -> tuple[str, str]:
    """Build ``(system_prompt, user_prompt)`` with all Advanced controls wired end-to-end."""
    bounds = resolve_prompt_bounds(config)
    target_kw = max(5, min(50, int(config.keyword_count or 49)))
    request_kw = target_kw + 5

    forbidden_list = ", ".join(f'"{term}"' for term in FORBIDDEN_KEYWORDS)
    lang = (config.language or "en").strip()
    lang_rule = (
        f"\n6. TARGET LANGUAGE: Generate title, description, and keywords strictly in language '{lang}'."
        if lang.lower() != "en"
        else ""
    )

    system_prompt = (
        "You are a world-class microstock contributor SEO specialist and commercial metadata optimizer.\n"
        "Your objective is to generate accurate, commercially viable, and high-converting stock metadata.\n\n"
        "Universal Microstock Rules:\n"
        "1. COMMERCIAL VIABILITY: Focus on commercial buyers, searchable concepts, and precise visual details.\n"
        f"2. KEYWORDS COUNT: Generate approximately {request_kw} unique tags (aim for at least {target_kw} distinct usable keywords), "
        "ordered strictly from most specific primary subject to broader contextual and conceptual tags.\n"
        "3. KEYWORD DIVERSITY & BALANCE: Provide a balanced mix of single-word keywords and concise 2-word phrases "
        '(e.g. "railway station", "hot beverage"). No tag may exceed 2 words, and avoid punctuation or symbols inside tags.\n'
        f"4. FORBIDDEN KEYWORDS: NEVER include spammy or prohibited terms such as {forbidden_list}, "
        "or registered trademarks and brand names.\n"
        "5. FORMATTING: Return strictly valid JSON matching the requested schema. "
        "Do not wrap the response in markdown code fences or include explanatory prose."
        f"{lang_rule}"
    )

    if config.is_video:
        asset_label = "VIDEO"
        intro = "Analyze all provided video frames comprehensively as a continuous scene and produce commercial video metadata."
        ss_categories = SHUTTERSTOCK_VIDEO_CATEGORIES
    elif config.is_png:
        asset_label = "PNG"
        intro = "Analyze ONLY the main isolated subject of this image (ignore the plain or transparent background)."
        ss_categories = SHUTTERSTOCK_IMAGE_CATEGORIES
    elif config.is_vector:
        asset_label = "VECTOR"
        intro = "Analyze this vector artwork/illustration and produce commercial microstock metadata describing subject, style, and concept."
        ss_categories = SHUTTERSTOCK_IMAGE_CATEGORIES
    else:
        asset_label = "IMAGE"
        intro = "Analyze the entire image accurately and produce production-ready commercial stock metadata."
        ss_categories = SHUTTERSTOCK_IMAGE_CATEGORIES

    custom_text = (config.custom_instruction or "").strip()
    legacy_hint = (config.hint or "").strip()
    if custom_text and legacy_hint and legacy_hint.lower() not in custom_text.lower():
        combined_guidance = f"{custom_text}\n{legacy_hint}"
    else:
        combined_guidance = custom_text or legacy_hint
    inject_text = (config.inject_keywords or "").strip()

    guidance_parts: list[str] = []
    if combined_guidance:
        guidance_parts.append(
            f"AI Guidance (prioritize user context and instructions while keeping the JSON schema intact):\n\"{combined_guidance}\""
        )
    if inject_text:
        guidance_parts.append(
            f"Contributor priority keywords (align concept and avoid redundant variants of these): {inject_text}"
        )
    guidance_section = ("\n\n" + "\n\n".join(guidance_parts)) if guidance_parts else ""

    total_title_note = ""
    if combined_guidance:
        total_title_note = (
            f" The TOTAL final title (including any additions from AI guidance) "
            f"must not exceed {bounds['title_max_chars']} characters."
        )

    if config.auto_category:
        adobe_list = ", ".join(f"{cid}. {label}" for cid, label in ADOBE_STOCK_CATEGORIES.items())
        ss_list = ", ".join(f"'{cat}'" for cat in ss_categories)
        category_section = (
            f"Official Adobe Stock Categories (CSV IDs 1..21; pick one): {adobe_list}\n"
            f"Official Shutterstock Categories for {asset_label} (pick one exact label): {ss_list}"
        )
    else:
        category_section = (
            "Auto-categorization is disabled for this batch; set both "
            '"adobe_stock_category" and "shutterstock_category" to "".'
        )

    schema_obj: dict[str, Any] = {
        "title": (
            f"string, minimum {bounds['title_min_words']} words, "
            f"maximum {bounds['title_max_chars']} characters, descriptive, no special characters"
        ),
        "description": (
            f"string, minimum {bounds['desc_min_words']} words, "
            f"maximum {bounds['desc_max_chars']} characters, detailed commercial description"
        ),
        "keywords": [
            f"array of {request_kw} single-word or 2-word microstock tags ordered by relevance"
        ],
        "adobe_stock_category": "string (CSV ID or exact category name from Adobe Stock list)"
        if config.auto_category
        else "empty string",
        "shutterstock_category": f"string (exact label from Shutterstock {asset_label} list)"
        if config.auto_category
        else "empty string",
    }

    compliance_requirements = ""
    if config.auto_detect_mature_nudity:
        schema_obj["is_mature_content"] = (
            "boolean (true if mature content under Shutterstock rules, else false)"
        )
        schema_obj["is_nudity"] = (
            "boolean (true ONLY if nudity or sexually revealing anatomy under Depositphotos rules, else false)"
        )
        compliance_requirements = (
            "\n- Content Compliance Flags (classify BOTH booleans independently):\n"
            '  * "is_mature_content" (Shutterstock Mature standard): true for nudity/sensual themes, '
            "violence/gore, weapons, drugs/smoking, horror, or adult-oriented themes; otherwise false.\n"
            '  * "is_nudity" (Depositphotos Nudity standard): true ONLY for artistic, editorial, or erotic '
            "nudity, exposed intimate anatomy, or sexually suggestive/revealing content (keep false for "
            "non-sexual violence, weapons, horror, or ordinary swimwear/fitness)."
        )

    user_prompt = (
        f"{intro}{guidance_section}\n\n"
        "Output requirements:\n"
        f"- Title: minimum {bounds['title_min_words']} words, maximum {bounds['title_max_chars']} characters.{total_title_note}\n"
        f"- Description: minimum {bounds['desc_min_words']} words, maximum {bounds['desc_max_chars']} characters.\n"
        f"- Keywords: provide {request_kw} tags (single-word and 2-word phrases allowed), aiming for at least {target_kw} clean unique tags.\n"
        f"- {category_section}{compliance_requirements}\n\n"
        "Required JSON Output Schema:\n"
        f"{json.dumps(schema_obj, indent=2)}\n\n"
        "Return ONLY the valid JSON object matching the schema above."
    )
    return system_prompt, user_prompt

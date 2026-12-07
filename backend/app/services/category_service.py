"""AI-first Adobe Stock & Shutterstock category resolver with weighted keyword fallback."""

from __future__ import annotations

import re
from collections.abc import Sequence

from app.core.ai_prompt import (
    ADOBE_STOCK_CATEGORIES,
    SHUTTERSTOCK_IMAGE_CATEGORIES,
    SHUTTERSTOCK_VIDEO_CATEGORIES,
)

# Mapping from RJ_AIO_Metadata web DOM IDs (10001..10988) to official Adobe Stock CSV IDs (1..21).
ADOBE_STOCK_DOM_TO_CSV_ID: dict[str, str] = {
    "10001": "1",
    "10092": "2",
    "10162": "3",
    "10209": "4",
    "10235": "5",
    "10255": "6",
    "10283": "7",
    "10432": "8",
    "10486": "9",
    "10556": "10",
    "10584": "11",
    "10631": "12",
    "10683": "13",
    "10733": "14",
    "10778": "15",
    "10797": "16",
    "10834": "17",
    "10868": "18",
    "10927": "19",
    "10958": "20",
    "10988": "21",
}

ADOBE_STOCK_SEED_TERMS: dict[str, frozenset[str]] = {
    "1": frozenset({"animal", "wildlife", "pet", "dog", "cat", "bird", "zoo", "fish", "insect"}),
    "2": frozenset(
        {"building", "architecture", "house", "skyscraper", "tower", "bridge", "construction"}
    ),
    "3": frozenset(
        {"business", "office", "work", "professional", "corporate", "meeting", "finance"}
    ),
    "4": frozenset({"drink", "beverage", "cocktail", "coffee", "tea", "wine", "beer", "juice"}),
    "5": frozenset({"environment", "nature", "ecology", "green", "sustainability", "climate"}),
    "6": frozenset(
        {"mind", "emotion", "feeling", "psychology", "mental", "mood", "expression"}
    ),
    "7": frozenset({"food", "meal", "cuisine", "dish", "cooking", "restaurant", "kitchen", "chef"}),
    "8": frozenset(
        {"graphic", "design", "abstract", "pattern", "texture", "background", "wallpaper"}
    ),
    "9": frozenset(
        {"hobby", "leisure", "recreation", "entertainment", "fun", "game", "activity"}
    ),
    "10": frozenset(
        {"industry", "factory", "manufacturing", "production", "machinery", "industrial"}
    ),
    "11": frozenset({"landscape", "scenery", "vista", "panorama", "mountain", "sea", "beach", "sky"}),
    "12": frozenset({"lifestyle", "living", "daily", "routine", "home", "family", "domestic"}),
    "13": frozenset({"people", "person", "human", "man", "woman", "child", "portrait", "face"}),
    "14": frozenset({"plant", "flower", "tree", "garden", "botanical", "floral", "leaf", "forest"}),
    "15": frozenset({"culture", "religion", "tradition", "ritual", "ceremony", "belief", "faith"}),
    "16": frozenset(
        {"science", "research", "laboratory", "experiment", "technology", "innovation"}
    ),
    "17": frozenset({"social", "issue", "problem", "society", "community", "political", "protest"}),
    "18": frozenset({"sport", "athletic", "game", "competition", "match", "fitness", "exercise"}),
    "19": frozenset(
        {"technology", "digital", "computer", "electronic", "device", "gadget", "tech"}
    ),
    "20": frozenset(
        {"transport", "vehicle", "car", "train", "airplane", "ship", "traffic", "travel"}
    ),
    "21": frozenset({"travel", "tourism", "vacation", "holiday", "trip", "journey", "destination"}),
}

SHUTTERSTOCK_SEED_TERMS: dict[str, frozenset[str]] = {
    "Abstract": frozenset(
        {"abstract", "pattern", "texture", "design", "geometric", "shape", "minimal"}
    ),
    "Animals/Wildlife": frozenset(
        {"animal", "wildlife", "pet", "dog", "cat", "bird", "zoo", "fish", "insect"}
    ),
    "Arts": frozenset(
        {"art", "painting", "drawing", "sculpture", "artistic", "creative", "canvas"}
    ),
    "Backgrounds/Textures": frozenset(
        {"background", "texture", "pattern", "surface", "wallpaper", "backdrop"}
    ),
    "Beauty/Fashion": frozenset(
        {"beauty", "fashion", "cosmetic", "makeup", "model", "style", "glamour"}
    ),
    "Buildings/Landmarks": frozenset(
        {"building", "landmark", "architecture", "monument", "skyscraper", "tower"}
    ),
    "Business/Finance": frozenset(
        {"business", "finance", "office", "corporate", "professional", "meeting"}
    ),
    "Celebrities": frozenset(
        {"celebrity", "famous", "star", "actor", "actress", "singer", "performer"}
    ),
    "Education": frozenset(
        {"education", "school", "classroom", "student", "teacher", "learning", "study"}
    ),
    "Food and drink": frozenset(
        {"food", "drink", "meal", "beverage", "cuisine", "restaurant", "cooking"}
    ),
    "Healthcare/Medical": frozenset(
        {"health", "medical", "doctor", "hospital", "medicine", "healthcare"}
    ),
    "Holidays": frozenset(
        {"holiday", "celebration", "festival", "christmas", "party", "event", "decoration"}
    ),
    "Industrial": frozenset(
        {"industrial", "industry", "factory", "manufacturing", "machinery", "construction"}
    ),
    "Interiors": frozenset(
        {"interior", "room", "furniture", "home", "decoration", "house", "apartment"}
    ),
    "Miscellaneous": frozenset(
        {"miscellaneous", "various", "assorted", "diverse", "mixed", "random"}
    ),
    "Nature": frozenset(
        {"nature", "natural", "outdoor", "environment", "landscape", "scenic", "wilderness"}
    ),
    "Objects": frozenset({"object", "item", "thing", "product", "tool", "device", "equipment"}),
    "Parks/Outdoor": frozenset(
        {"park", "outdoor", "garden", "playground", "recreation", "field", "lawn"}
    ),
    "People": frozenset({"people", "person", "human", "man", "woman", "child", "portrait", "face"}),
    "Religion": frozenset(
        {"religion", "religious", "faith", "spiritual", "belief", "worship", "ceremony"}
    ),
    "Science": frozenset(
        {"science", "scientific", "research", "laboratory", "experiment", "chemistry"}
    ),
    "Signs/Symbols": frozenset({"sign", "symbol", "icon", "logo", "emblem", "mark", "badge"}),
    "Sports/Recreation": frozenset(
        {"sport", "recreation", "game", "fitness", "exercise", "competition", "athlete"}
    ),
    "Technology": frozenset(
        {"technology", "tech", "digital", "computer", "electronic", "device", "gadget"}
    ),
    "Transportation": frozenset(
        {"transportation", "vehicle", "car", "train", "airplane", "bus", "traffic"}
    ),
    "Vintage": frozenset({"vintage", "retro", "old", "antique", "classic", "nostalgic", "historical"}),
}

_ADOBE_LABEL_TO_ID: dict[str, str] = {
    label.lower(): cid for cid, label in ADOBE_STOCK_CATEGORIES.items()
}
_ADOBE_LABEL_TO_ID.update(
    {label.lower().replace(" and ", " & "): cid for cid, label in ADOBE_STOCK_CATEGORIES.items()}
)
_LEADING_NUMBER_RE = re.compile(r"^(\d{1,5})(?:\s*[.\-:\s].*)?$")

_SHUTTERSTOCK_IMAGE_LOOKUP: dict[str, str] = {
    cat.lower(): cat for cat in SHUTTERSTOCK_IMAGE_CATEGORIES
}
_SHUTTERSTOCK_VIDEO_LOOKUP: dict[str, str] = {
    cat.lower(): cat for cat in SHUTTERSTOCK_VIDEO_CATEGORIES
}
_SHUTTERSTOCK_ALIASES: dict[str, str] = {
    "sports/recreaction": "Sports/Recreation",
}


def _normalize_keywords_input(keywords: Sequence[str] | str | None) -> list[str]:
    if not keywords:
        return []
    if isinstance(keywords, str):
        return [part.strip().lower() for part in keywords.split(",") if part.strip()]
    return [str(tag).strip().lower() for tag in keywords if str(tag).strip()]


def _score_weighted_categories(
    candidates: dict[str, frozenset[str]],
    title: str,
    description: str,
    keywords: Sequence[str] | str | None,
    *,
    empty_fallback: str = "",
) -> str:
    kw_list = _normalize_keywords_input(keywords)
    title_lower = str(title or "").lower()
    desc_lower = str(description or "").lower()

    scores = {cat: 0 for cat in candidates}
    for cat, seed_terms in candidates.items():
        for kw in kw_list:
            if any(term in kw for term in seed_terms):
                scores[cat] += 3
        if any(term in title_lower for term in seed_terms):
            scores[cat] += 5
        if any(term in desc_lower for term in seed_terms):
            scores[cat] += 1

    best_cat, best_score = max(scores.items(), key=lambda pair: pair[1])
    if best_score <= 0:
        return empty_fallback
    return best_cat


def normalize_adobe_stock_ai_category(raw_category: str | int | None) -> str:
    """Normalize an AI-returned Adobe Stock CSV ID, DOM ID, or label into ``1..21`` (or ``""``)."""
    text = str(raw_category or "").strip()
    if not text:
        return ""

    if text in ADOBE_STOCK_CATEGORIES:
        return text
    if text in ADOBE_STOCK_DOM_TO_CSV_ID:
        return ADOBE_STOCK_DOM_TO_CSV_ID[text]

    lower = text.lower()
    if lower in _ADOBE_LABEL_TO_ID:
        return _ADOBE_LABEL_TO_ID[lower]

    num_match = _LEADING_NUMBER_RE.match(text)
    if num_match:
        num = num_match.group(1)
        if num in ADOBE_STOCK_CATEGORIES:
            return num
        if num in ADOBE_STOCK_DOM_TO_CSV_ID:
            return ADOBE_STOCK_DOM_TO_CSV_ID[num]

    return ""


def normalize_shutterstock_ai_category(
    raw_category: str | None,
    *,
    is_video: bool = False,
) -> str:
    """Normalize an AI-returned Shutterstock label against the active Image (26) or Video (19) set."""
    text = str(raw_category or "").strip()
    if not text:
        return ""

    canonical = _SHUTTERSTOCK_ALIASES.get(text.lower(), text)
    lookup = _SHUTTERSTOCK_VIDEO_LOOKUP if is_video else _SHUTTERSTOCK_IMAGE_LOOKUP
    return lookup.get(canonical.lower(), "")


def resolve_adobe_stock_category(
    ai_category: str | int | None,
    title: str = "",
    description: str = "",
    keywords: Sequence[str] | str | None = (),
    *,
    auto_category: bool = True,
) -> str:
    """Resolve Adobe Stock CSV ID (``1..21``) honoring explicit values first, then optional weighted fallback."""
    explicit_resolved = normalize_adobe_stock_ai_category(ai_category)
    if explicit_resolved:
        return explicit_resolved
    if not auto_category:
        return ""
    return _score_weighted_categories(
        ADOBE_STOCK_SEED_TERMS,
        title,
        description,
        keywords,
        empty_fallback="",
    )


def resolve_shutterstock_category(
    ai_category: str | None,
    title: str = "",
    description: str = "",
    keywords: Sequence[str] | str | None = (),
    *,
    is_video: bool = False,
    auto_category: bool = True,
) -> str:
    """Resolve Shutterstock category honoring explicit values first, then optional weighted fallback."""
    explicit_resolved = normalize_shutterstock_ai_category(ai_category, is_video=is_video)
    if explicit_resolved:
        return explicit_resolved
    if not auto_category:
        return ""

    allowed_keys = SHUTTERSTOCK_VIDEO_CATEGORIES if is_video else SHUTTERSTOCK_IMAGE_CATEGORIES
    candidates = {cat: SHUTTERSTOCK_SEED_TERMS[cat] for cat in allowed_keys}
    return _score_weighted_categories(
        candidates,
        title,
        description,
        keywords,
        empty_fallback="Nature" if is_video else "",
    )


def resolve_categories(
    *,
    ai_adobe_category: str | int | None = "",
    ai_shutterstock_category: str | None = "",
    title: str = "",
    description: str = "",
    keywords: Sequence[str] | str | None = (),
    is_video: bool = False,
    auto_category: bool = True,
) -> tuple[str, str]:
    """Resolve ``(adobe_stock_id, shutterstock_category)`` consistently for an asset."""
    as_cat = resolve_adobe_stock_category(
        ai_adobe_category,
        title,
        description,
        keywords,
        auto_category=auto_category,
    )
    ss_cat = resolve_shutterstock_category(
        ai_shutterstock_category,
        title,
        description,
        keywords,
        is_video=is_video,
        auto_category=auto_category,
    )
    return as_cat, ss_cat

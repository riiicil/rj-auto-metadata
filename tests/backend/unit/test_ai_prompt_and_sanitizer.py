"""Unit tests for Sub-Phase 2.2: stateless prompt engine, JSON normalizer, and sanitizers."""

from __future__ import annotations

import pytest

from app.core.ai_prompt import (
    ADOBE_STOCK_CATEGORIES,
    SHUTTERSTOCK_IMAGE_CATEGORIES,
    SHUTTERSTOCK_VIDEO_CATEGORIES,
    PromptConfig,
    build_metadata_prompt,
    build_prompt_config_from_settings,
    resolve_prompt_bounds,
    sync_custom_bounds_override,
)
from app.core.sanitizer import (
    MalformedJsonError,
    extract_and_parse_json,
    normalize_llm_metadata_keys,
    sanitize_description,
    sanitize_filename,
    sanitize_keywords,
    sanitize_manual_keywords,
    sanitize_metadata,
    sanitize_title,
    smart_clamp,
)


def test_prompt_engine_wires_all_advanced_controls_and_categories() -> None:
    assert len(ADOBE_STOCK_CATEGORIES) == 21
    assert set(ADOBE_STOCK_CATEGORIES.keys()) == {str(i) for i in range(1, 22)}
    assert len(SHUTTERSTOCK_IMAGE_CATEGORIES) == 26
    assert len(SHUTTERSTOCK_VIDEO_CATEGORIES) == 19
    assert "Sports/Recreation" in SHUTTERSTOCK_IMAGE_CATEGORIES
    assert "Sports/Recreation" in SHUTTERSTOCK_VIDEO_CATEGORIES
    assert "Sports/Recreaction" not in SHUTTERSTOCK_IMAGE_CATEGORIES
    assert "Arts" in SHUTTERSTOCK_IMAGE_CATEGORIES
    assert "Arts" in SHUTTERSTOCK_VIDEO_CATEGORIES
    assert "The Arts" not in SHUTTERSTOCK_IMAGE_CATEGORIES
    assert "The Arts" not in SHUTTERSTOCK_VIDEO_CATEGORIES

    cfg = PromptConfig(
        priority="Custom",
        title_min_words=8,
        title_max_chars=140,
        desc_min_words=15,
        desc_max_chars=320,
        keyword_count=30,
        hint="Golden hour alpine railway bridge",
        custom_instruction="Include Swiss Alps context naturally",
        inject_keywords="train, alpine",
        is_video=True,
        auto_category=True,
    )
    bounds = resolve_prompt_bounds(cfg)
    assert bounds == {
        "title_min_words": 8,
        "title_max_chars": 140,
        "desc_min_words": 15,
        "desc_max_chars": 320,
    }
    sys_prompt, user_prompt = build_metadata_prompt(cfg)
    assert "35 unique tags" in sys_prompt
    assert "60 unique keywords" not in sys_prompt
    assert "Single-word" in sys_prompt or "2-word phrases" in sys_prompt
    assert "Golden hour alpine railway bridge" in user_prompt
    assert "Include Swiss Alps context naturally" in user_prompt
    assert "train, alpine" in user_prompt
    assert "minimum 8 words, maximum 140 characters" in user_prompt
    assert "minimum 15 words, maximum 320 characters" in user_prompt
    assert "Sports/Recreation" in user_prompt
    assert "Abstract" not in user_prompt  # video mode excludes 7 image-only categories

    # Disabled auto_category disables category selection in prompt
    no_cat_cfg = PromptConfig(priority="Less", is_png=True, auto_category=False, keyword_count=20)
    _, no_cat_user = build_metadata_prompt(no_cat_cfg)
    assert "Auto-categorization is disabled" in no_cat_user
    assert "main isolated subject" in no_cat_user

    # build_prompt_config_from_settings preserves Balanced preset even when defaults exist
    from_settings = build_prompt_config_from_settings(
        {
            "priority": "Balanced",
            "title_min_words": 6,
            "title_max_chars": 180,
            "desc_min_words": 6,
            "desc_max_chars": 180,
            "keyword_count": 25,
            "auto_kategori": False,
        }
    )
    assert resolve_prompt_bounds(from_settings) == {
        "title_min_words": 5,
        "title_max_chars": 165,
        "desc_min_words": 5,
        "desc_max_chars": 165,
    }


def test_json_extraction_repair_reasoning_and_case_insensitive_keys() -> None:
    raw = (
        "<think>Let me analyze this {not: json}.</think>\n"
        "Here is your output:\n"
        "```json\n"
        "{\n"
        '  "Title": "Calm forest lake at sunrise",\n'
        '  "DESCRIPTION": "Misty pine trees around a calm mountain lake at sunrise.",\n'
        '  "Keywords": ["forest lake", "sunrise", "mist",],\n'
        '  "Adobe_Stock_Category": "11",\n'
        '  "SS_Category": "Sports/Recreaction",\n'
        "}\n"
        "```"
    )
    parsed = extract_and_parse_json(raw)
    normalized = normalize_llm_metadata_keys(parsed)
    assert normalized["title"] == "Calm forest lake at sunrise"
    assert normalized["adobe_stock_category"] == "11"
    assert normalized["shutterstock_category"] == "Sports/Recreaction"

    # Partial salvage on truncated JSON response (finish_reason == length)
    truncated = (
        '{"Title": "Autumn mountain trail", '
        '"Description": "Hiking trail lined with golden trees.", '
        '"Keywords": ["autumn", "mountain trail", "hik'
    )
    salvaged = extract_and_parse_json(truncated, allow_partial=True)
    assert salvaged["Title"] == "Autumn mountain trail"
    assert salvaged["keywords"] == ["autumn", "mountain trail"]

    with pytest.raises(MalformedJsonError) as exc_bad:
        extract_and_parse_json("I cannot fulfill this request.")
    assert exc_bad.value.code == "MALFORMED_JSON_RESPONSE"


def test_smart_clamp_prevents_early_abbreviation_cut_and_clamps_giant_tokens() -> None:
    dr_text = "Dr. Smith examines modern laboratory equipment with glowing sample vials on desk"
    clamped_dr = smart_clamp(dr_text, 55, ensure_trailing_period=True)
    assert len(clamped_dr) <= 55
    assert clamped_dr != "Dr."
    assert clamped_dr.endswith(".")
    assert clamped_dr.startswith("Dr. Smith examines")

    no_text = "No. 1 scenic mountain overlook with vibrant sunrise light across valley"
    clamped_no = smart_clamp(no_text, 50, ensure_trailing_period=True)
    assert len(clamped_no) <= 50
    assert clamped_no != "No."
    assert clamped_no.startswith("No. 1 scenic")

    two_sentences = (
        "Sunlight illuminates snow-capped alpine peaks above the quiet green valley. "
        "Hikers follow the winding stone trail toward the distant summit ridge."
    )
    clamped_sent = smart_clamp(two_sentences, 85, ensure_trailing_period=True)
    assert clamped_sent == "Sunlight illuminates snow-capped alpine peaks above the quiet green valley."

    giant_token = "Supercalifragilistic" * 15
    clamped_giant = smart_clamp(giant_token, 50, ensure_trailing_period=True)
    assert len(clamped_giant) == 50
    assert clamped_giant.endswith(".")


def test_sanitize_keywords_filters_dedups_and_injects() -> None:
    tags = sanitize_keywords(
        [
            "Apple",
            "iPhone",
            "Coca-Cola",
            "isolated",
            "white background",
            "copyspace",
            "Best",
            "vector",
            "vectorized",
            "eigenvector",
            "Railway Station",
            "railway station",
            "very long three word phrase",
            "Sunset",
        ],
        target_count=49,
        inject_keywords="Custom Tag, railway station",
        platform="vecteezy",
    )
    assert tags[0] == "Custom Tag"
    assert tags[1] == "railway station"
    assert "Railway Station" not in tags  # case-insensitive dedup keeps first-seen casing
    assert "Apple" not in tags
    assert "iPhone" not in tags
    assert "Coca-Cola" not in tags
    assert "isolated" not in tags
    assert "white background" not in tags
    assert "copyspace" not in tags
    assert "Best" not in tags
    assert "vector" not in tags  # stripped only on Vecteezy
    assert "vectorized" in tags  # word-boundary guard preserves vectorized
    assert "eigenvector" in tags
    assert "very long three word phrase" not in tags
    assert "Sunset" in tags

    # Non-Vecteezy platforms keep "vector" and respect Miri Canvas 25-tag cap
    miri_tags = sanitize_keywords(
        ["vector"] + [f"tag{i}" for i in range(40)],
        target_count=49,
        platform="miricanvas",
    )
    assert "vector" in miri_tags
    assert len(miri_tags) == 25

    adobe_tags = sanitize_keywords([f"tag{i}" for i in range(60)], target_count=50, platform="adobestock")
    assert len(adobe_tags) == 49


@pytest.mark.parametrize(
    ("raw_name", "expected"),
    [
        ("CON", "CON_file"),
        ("prn", "prn_file"),
        ("AUX", "AUX_file"),
        ("nul.txt", "nul_file.txt"),
        ("COM1", "COM1_file"),
        ("com9.jpg", "com9_file.jpg"),
        ("LPT1", "LPT1_file"),
        ("lpt9", "lpt9_file"),
        ("Café_Morning: Sunset? <2026>", "Café Morning Sunset 2026"),
        ("   ...   ", "untitled"),
    ],
)
def test_sanitize_filename_unicode_and_windows_reserved_names(
    raw_name: str, expected: str
) -> None:
    result = sanitize_filename(raw_name, max_length=120)
    assert result == expected
    assert len(result) <= 120


def test_sanitize_metadata_facade_end_to_end() -> None:
    clean_title = sanitize_title("Sunset: Alpine Peak!", max_chars=100, keep_colon=False)
    assert clean_title == "Sunset - Alpine Peak."

    clean_desc = sanitize_description("Morning fog over valley: peaceful nature", max_chars=120)
    assert clean_desc == "Morning fog over valley: peaceful nature."

    sanitized = sanitize_metadata(
        '{"TITLE": "Fresh coffee cup", "Description": "Steaming ceramic mug on wooden table", '
        '"Keywords": ["coffee", "mug", "best"], "Adobe_Stock_Category": "4", '
        '"Shutterstock_Category": "Arts"}',
        inject_keywords="artisan espresso",
        keyword_count=10,
    )
    assert sanitized["title"] == "Fresh coffee cup."
    assert sanitized["description"] == "Steaming ceramic mug on wooden table."
    assert sanitized["keywords"][0] == "artisan espresso"
    assert "best" not in sanitized["keywords"]
    assert sanitized["adobe_stock_category"] == "4"
    assert sanitized["shutterstock_category"] == "Arts"
    assert sanitized["is_mature_content"] is False
    assert sanitized["is_nudity"] is False

    with pytest.raises(MalformedJsonError):
        sanitize_metadata('{"title": "", "description": "", "keywords": ["a"]}')


def test_prompt_presets_custom_bounds_override_sync_and_sanitizer_end_to_end() -> None:
    # 1. Presets Detailed / Balanced / Less ignore stale custom_* and title_*/desc_* fields
    stale_base = {
        "title_min_words": 12,
        "title_max_chars": 99,
        "desc_min_words": 15,
        "desc_max_chars": 120,
        "custom_title_min": 14,
        "custom_title_max": 110,
        "custom_desc_min": 16,
        "custom_desc_max": 130,
        "keyword_count": 32,
        "hint": "wooden cabin",
        "inject_keywords": "forest cabin, pine trees",
        "custom_instruction": "Focus on warm autumn mood",
    }
    for prio, expected in (
        ("Detailed", {"title_min_words": 6, "title_max_chars": 180, "desc_min_words": 6, "desc_max_chars": 180}),
        ("Balanced", {"title_min_words": 5, "title_max_chars": 165, "desc_min_words": 5, "desc_max_chars": 165}),
        ("Less", {"title_min_words": 4, "title_max_chars": 150, "desc_min_words": 4, "desc_max_chars": 150}),
    ):
        cfg = build_prompt_config_from_settings({**stale_base, "priority": prio})
        assert resolve_prompt_bounds(cfg) == expected

    # 2. Custom override race: stored SQLite has stale custom_* defaults while UI sends only title_*/desc_*
    stored_custom = {
        "priority": "Custom",
        "title_min_words": 6,
        "title_max_chars": 180,
        "desc_min_words": 6,
        "desc_max_chars": 180,
        "custom_title_min": 6,
        "custom_title_max": 180,
        "custom_desc_min": 6,
        "custom_desc_max": 180,
        "keyword_count": 12,
        "hint": "alpine sunrise",
        "inject_keywords": "sunrise, ridge trail",
        "custom_instruction": "Avoid generic adjectives",
    }
    ui_override = {
        "priority": "Custom",
        "title_min_words": 9,
        "title_max_chars": 95,
        "desc_min_words": 10,
        "desc_max_chars": 135,
    }
    cfg_override = build_prompt_config_from_settings(stored_custom, overrides=ui_override)
    assert resolve_prompt_bounds(cfg_override) == {
        "title_min_words": 9,
        "title_max_chars": 95,
        "desc_min_words": 10,
        "desc_max_chars": 135,
    }

    # Even when stored_custom had non-default custom_* values, explicit base overrides win via sync_custom_bounds_override
    stored_non_default = {**stored_custom, "custom_title_min": 4, "custom_title_max": 140}
    synced_dict = sync_custom_bounds_override(
        {**stored_non_default, **ui_override},
        ui_override,
    )
    assert synced_dict["custom_title_min"] == 9
    assert synced_dict["custom_title_max"] == 95
    assert synced_dict["custom_desc_min"] == 10
    assert synced_dict["custom_desc_max"] == 135

    # Also handles direct flat dict mutations where custom_* stayed at Detailed defaults (6/180)
    flat_mutated = {
        **stored_custom,
        "title_min_words": 8,
        "title_max_chars": 88,
        "desc_min_words": 9,
        "desc_max_chars": 122,
    }
    assert resolve_prompt_bounds(build_prompt_config_from_settings(flat_mutated)) == {
        "title_min_words": 8,
        "title_max_chars": 88,
        "desc_min_words": 9,
        "desc_max_chars": 122,
    }

    # 3. Verify prompt generation + sanitizer honor resolved Custom bounds, keyword_count, hint, inject_keywords, custom_instruction
    sys_p, user_p = build_metadata_prompt(cfg_override)
    assert "17 unique tags" in sys_p
    assert "minimum 9 words, maximum 95 characters" in user_p
    assert "minimum 10 words, maximum 135 characters" in user_p
    assert "alpine sunrise" in user_p
    assert "sunrise, ridge trail" in user_p
    assert "Avoid generic adjectives" in user_p

    bounds = resolve_prompt_bounds(cfg_override)
    long_title = "Golden Alpine Mountain Ridge Panorama Glowing Above Quiet Misty Pine Forest Valley During Early Dawn"
    long_desc = "Detailed commercial landscape photograph capturing glowing golden morning sunlight illuminating alpine mountain peaks above pine forest valley and winding hiking trail."
    san = sanitize_metadata(
        {
            "title": long_title,
            "description": long_desc,
            "keywords": ["mountain", "Ridge Trail", "valley", "mist", "pine", "peak", "dawn", "nature", "scenic", "outdoor", "hiking", "horizon", "wilderness"],
        },
        title_max_chars=bounds["title_max_chars"],
        desc_max_chars=bounds["desc_max_chars"],
        keyword_count=cfg_override.keyword_count,
        inject_keywords=cfg_override.inject_keywords,
    )
    assert len(san["title"]) <= 95
    assert len(san["description"]) <= 135
    assert len(san["keywords"]) == 12
    assert san["keywords"][:2] == ["sunrise", "ridge trail"]
    assert [k.lower() for k in san["keywords"]].count("ridge trail") == 1


def test_addendum8_ai_guidance_and_mature_nudity_classification() -> None:
    # Default auto_detect_mature_nudity=False omits compliance keys from prompt/schema
    default_cfg = PromptConfig(custom_instruction="Editorial street tone", hint="Legacy hint text")
    _, default_user = build_metadata_prompt(default_cfg)
    assert "AI Guidance (" in default_user
    assert "Editorial street tone\nLegacy hint text" in default_user
    assert "User context / ground-truth hint" not in default_user
    assert "is_mature_content" not in default_user
    assert "is_nudity" not in default_user

    # Enabled auto_detect_mature_nudity=True emits distinct Shutterstock vs Depositphotos rules
    mature_cfg = build_prompt_config_from_settings({"auto_detect_mature_nudity": True})
    assert mature_cfg.auto_detect_mature_nudity is True
    _, mature_user = build_metadata_prompt(mature_cfg)
    assert '"is_mature_content"' in mature_user
    assert '"is_nudity"' in mature_user
    assert "Shutterstock Mature standard" in mature_user
    assert "Depositphotos Nudity standard" in mature_user

    # Sanitizer distinguishes non-nudity mature violence from strict nudity, incl. partial JSON salvage
    mature_only = sanitize_metadata(
        {
            "title": "Action movie prop weapon on dark stage",
            "description": "Dramatic film prop firearm resting beside theater spotlight.",
            "keywords": ["weapon", "prop", "cinema", "drama", "stage"],
            "adobe_stock_category": "8",
            "shutterstock_category": "Arts",
            "is_mature_content": True,
            "is_nudity": False,
        }
    )
    assert mature_only["shutterstock_category"] == "Arts"
    assert mature_only["is_mature_content"] is True
    assert mature_only["is_nudity"] is False

    truncated_nudity = sanitize_metadata(
        '{"title": "Fine art figure silhouette", '
        '"description": "Artistic studio silhouette against backdrop", '
        '"mature_content": "yes", "is_nudity": true, '
        '"keywords": ["silhouette", "figure", "art"]',
        allow_partial=True,
    )
    assert truncated_nudity["is_mature_content"] is True
    assert truncated_nudity["is_nudity"] is True


def test_sanitize_manual_keywords_preserves_editorial_general_and_multiword_tags() -> None:
    raw_manual = [
        "  Apple!  ",
        "apple",
        "white   background",
        "copy space",
        "isolated",
        "Nike Air Max 90",
        "Coca-Cola",
        "New York City skyline at dusk",
        "  ---  ",
        "vector",
        "vectorized",
    ]
    cleaned = sanitize_manual_keywords(raw_manual, target_count=50, platform="default")
    assert cleaned == [
        "Apple",
        "white background",
        "copy space",
        "isolated",
        "Nike Air Max 90",
        "Coca-Cola",
        "New York City skyline at dusk",
        "vector",
        "vectorized",
    ]

    # Vecteezy CSV helper strips standalone filetype words without dropping manual brands/phrases
    vz_cleaned = sanitize_manual_keywords(
        raw_manual,
        target_count=50,
        platform="vecteezy",
        strip_filetype_keywords=True,
    )
    assert "Apple" in vz_cleaned
    assert "white background" in vz_cleaned
    assert "New York City skyline at dusk" in vz_cleaned
    assert "vector" not in vz_cleaned
    assert "vectorized" in vz_cleaned

    # Enforces 50-tag default cap and platform caps (49 Adobe Stock, 25 Miri Canvas)
    sixty = [f"custom tag {i:02d}" for i in range(60)]
    assert len(sanitize_manual_keywords(sixty, target_count=50)) == 50
    assert len(sanitize_manual_keywords(sixty, target_count=50, platform="adobestock")) == 49
    assert len(sanitize_manual_keywords(sixty, target_count=50, platform="miricanvas")) == 25

    # Empty manual edits clear keywords cleanly
    assert sanitize_manual_keywords([], target_count=50) == []
    assert sanitize_manual_keywords(" , ; ", target_count=50) == []


def test_inject_keywords_exempt_from_ai_blocklists_and_prepended() -> None:
    tags = sanitize_keywords(
        [
            "white background",  # duplicate of injected (AI blocklist would also drop)
            "Apple",  # duplicate of injected (trademark blocklist would also drop)
            "Nike",  # AI-generated trademark -> must still be stripped
            "best",  # AI-generated spam -> must still be stripped
            "very long three word ai phrase",  # AI-generated 3+ words -> must still be stripped
            "mountain",
            "sunset",
            "alpine lake",
        ],
        target_count=7,
        inject_keywords="  white   background!, copy space, isolated, Apple, three word custom phrase, vector  ",
        platform="default",
    )
    # Injected keywords are preserved with lightweight normalization and prepended ahead of AI tags;
    # target_count=7 trims trailing AI tags ("sunset", "alpine lake") instead of user-injected tags.
    assert tags == [
        "white background",
        "copy space",
        "isolated",
        "Apple",
        "three word custom phrase",
        "vector",
        "mountain",
    ]

    # When platform="vecteezy", filetype keywords ("vector") are stripped while manual phrases stay intact
    vz_tags = sanitize_keywords(
        ["sunset", "vector", "best"],
        target_count=10,
        inject_keywords="white background, copy space, vector, three word custom phrase",
        platform="vecteezy",
    )
    assert vz_tags == ["white background", "copy space", "three word custom phrase", "sunset"]

    # End-to-end sanitize_metadata preserves injected phrases alongside sanitized AI tags
    sanitized = sanitize_metadata(
        '{"title": "Studio Product Shot", "description": "Clean minimalist composition", '
        '"keywords": ["best", "iPhone", "minimal", "studio", "lighting"]}',
        inject_keywords="white background, copy space, isolated, Apple, three word custom phrase",
        keyword_count=6,
    )
    assert sanitized["keywords"] == [
        "white background",
        "copy space",
        "isolated",
        "Apple",
        "three word custom phrase",
        "minimal",
    ]

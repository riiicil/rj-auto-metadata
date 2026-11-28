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
)
from app.core.sanitizer import (
    MalformedJsonError,
    extract_and_parse_json,
    normalize_llm_metadata_keys,
    sanitize_description,
    sanitize_filename,
    sanitize_keywords,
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
    assert "The Arts" in SHUTTERSTOCK_IMAGE_CATEGORIES
    assert "The Arts" in SHUTTERSTOCK_VIDEO_CATEGORIES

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
    assert sanitized["shutterstock_category"] == "The Arts"

    with pytest.raises(MalformedJsonError):
        sanitize_metadata('{"title": "", "description": "", "keywords": ["a"]}')

"""Golden-master characterization tests for title, keyword, filename, and EXIF sanitizers."""

from __future__ import annotations

import threading

from src.api import ilabs_api, provider_manager
from src.metadata import csv_exporter, exif_writer
from src.utils import file_utils


def test_csv_smart_truncate_title_and_description() -> None:
    short = "Short clean title."
    assert csv_exporter.smart_truncate_title(short, 200) == short
    assert csv_exporter.smart_truncate_description(short, 200) == short

    # Period inside max_length window cuts at last period
    sentence_text = ("word " * 30).strip() + ". " + ("tail " * 20).strip()
    truncated = csv_exporter.smart_truncate_title(sentence_text, 200)
    assert len(truncated) <= 200
    assert truncated.endswith(".")

    # No period inside max_length window falls back to hard cut + '.' at 200 chars
    no_period = ("alpha " * 45).strip()
    assert len(no_period) > 200
    hard_cut = csv_exporter.smart_truncate_description(no_period, 200)
    assert len(hard_cut) == 200
    assert hard_cut.endswith(".")


def test_csv_platform_title_and_keyword_sanitizers() -> None:
    adobe_title = csv_exporter.sanitize_adobe_stock_title("Sunset: Alpine Peak")
    assert adobe_title == "Sunset: Alpine Peak."

    vz_title = csv_exporter.sanitize_vecteezy_title("Sunset: Alpine Peak")
    assert vz_title == "Sunset - Alpine Peak."

    adobe_kw = csv_exporter.sanitize_adobe_stock_keywords(["railway station", "co-working", "sky!"])
    assert adobe_kw == "railway station, co-working, sky"

    vz_kw = csv_exporter.sanitize_vecteezy_keywords(["Vector", "Blue Sky", "vectorized"])
    # Characterizes current v3.12.3 list behavior (word + legacy substring 'vector' strip).
    assert vz_kw == "blue sky, ized"


def test_file_utils_sanitizers() -> None:
    assert file_utils.sanitize_csv_field("a/b\nc\t  d") == "a-b c d"

    assert file_utils.sanitize_filename("my_photo_01 (final)!") == "my photo 01 final"
    assert len(file_utils.sanitize_filename("x" * 250)) == 200

    empty_fallback = file_utils.sanitize_filename("!!!")
    assert empty_fallback.startswith("untitled_")
    assert empty_fallback.removeprefix("untitled_").isdigit()


def test_provider_manager_title_length_and_keyword_fill() -> None:
    within = {"title": "Short title under limit"}
    assert provider_manager._sanitize_title_length(dict(within)) == within

    over = {"title": ("word " * 45).strip()}
    assert len(over["title"]) > 200
    clamped = provider_manager._sanitize_title_length(over)["title"]
    assert len(clamped) <= 200
    assert clamped.endswith("word")

    mock_payload = {
        "title": "Steam Locomotive At Station",
        "description": "Historic passenger train waiting beside mountain platform",
        "tags": ["Railway Station", "railway station", "Steam-Engine", "train!"],
        "as_category": "20",
        "ss_category": "Transportation",
    }
    orig_get = ilabs_api.get_ilabs_metadata
    ilabs_api.get_ilabs_metadata = lambda *args, **kwargs: dict(mock_payload)
    try:
        result = provider_manager.get_metadata(
            provider=provider_manager.PROVIDER_ILABS,
            image_path="C:/fake/train.jpg",
            api_key="sk-test",
            stop_event=threading.Event(),
            selected_model="example-vision-model",
            keyword_count="6",
        )
    finally:
        ilabs_api.get_ilabs_metadata = orig_get

    tags = result["tags"]
    assert len(tags) == 6
    # Spaces & hyphens retained; case-insensitive dedup preserves first occurrence
    assert tags[0] == "Railway Station"
    assert tags[1] == "Steam-Engine"
    assert tags[2] == "train"
    # Remaining slots filled from title/description words >= 3 chars without duplicates
    assert all(len(t) >= 3 for t in tags[3:])
    assert len({t.lower() for t in tags}) == 6


def test_exif_writer_text_sanitizers_and_format_support_matrix() -> None:
    assert exif_writer.smart_truncate_title_for_metadata("Title: Test") == "Title - Test."
    assert len(exif_writer.sanitize_metadata_text("a: " + ("x" * 250), max_length=200)) <= 200

    assert exif_writer.sanitize_keyword("railway station!") == "railway station"
    assert len(exif_writer.sanitize_keyword("k" * 80)) == 64
    assert exif_writer.sanitize_keyword("") == ""
    assert exif_writer.sanitize_keyword("!!!") is None

    jpg = exif_writer.get_file_format_metadata_support("photo.JPG")
    assert jpg["strategy"] == "xmp_first"
    assert "xmp" in jpg["tags"] and "iptc" in jpg["tags"]

    ai = exif_writer.get_file_format_metadata_support("art.ai")
    assert ai["strategy"] == "xmp_only"
    assert "xmp" in ai["tags"]

    eps = exif_writer.get_file_format_metadata_support("art.eps")
    assert eps["strategy"] == "eps_simple"

    svg = exif_writer.get_file_format_metadata_support("art.svg")
    assert svg["strategy"] == "not_supported"

    png = exif_writer.get_file_format_metadata_support("image.png")
    assert png["strategy"] == "not_supported"

    mp4 = exif_writer.get_file_format_metadata_support("clip.mp4")
    assert mp4["strategy"] == "xmp_only" and mp4["xmp"] is True

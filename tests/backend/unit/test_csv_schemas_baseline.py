"""Golden-master characterization tests for the 6 platform CSV schemas and writers."""

from __future__ import annotations

import csv
from pathlib import Path

from src.metadata import csv_exporter


def _read_csv_rows(path: Path) -> list[list[str]]:
    with path.open("r", encoding="utf-8", newline="") as handle:
        return list(csv.reader(handle))


def test_all_six_platform_csvs_schema_and_values_for_image(tmp_path: Path) -> None:
    # Legacy bug characterization: write_to_platform_csvs_safe comments out its return statement.
    ret = csv_exporter.write_to_platform_csvs_safe(
        str(tmp_path),
        "mountain_landscape.jpg",
        "Scenic Mountain Landscape.",
        "Natural mountain landscape at dawn over calm alpine lake.",
        ["landscape", "railway station", "nature"],
        auto_kategori_enabled=True,
        is_vector=False,
        max_keywords=49,
        is_video=False,
    )
    assert ret is None

    adobe_rows = _read_csv_rows(tmp_path / "adobe_stock_export.csv")
    assert adobe_rows[0] == ["Filename", "Title", "Keywords", "Category", "Releases"]
    assert adobe_rows[1] == [
        "mountain_landscape.jpg",
        "Scenic Mountain Landscape.",
        "landscape, railway station, nature",
        "11",
        "",
    ]

    ss_rows = _read_csv_rows(tmp_path / "shutterstock_export.csv")
    assert ss_rows[0] == [
        "Filename",
        "Description",
        "Keywords",
        "Categories",
        "Editorial",
        "Mature content",
        "illustration",
    ]
    assert ss_rows[1] == [
        "mountain_landscape.jpg",
        "Natural mountain landscape at dawn over calm alpine lake.",
        "landscape, railway station, nature",
        "Nature",
        "no",
        "",
        "",
    ]

    rf_raw_lines = (tmp_path / "123rf_export.csv").read_text(encoding="utf-8").splitlines()
    assert rf_raw_lines[0] == 'oldfilename,"123rf_filename","description","keywords","country"'
    rf_rows = _read_csv_rows(tmp_path / "123rf_export.csv")
    assert rf_rows[1] == [
        "mountain_landscape.jpg",
        "",
        "Natural mountain landscape at dawn over calm alpine lake.",
        "landscape, railway station, nature",
        "ID",
    ]

    vz_raw_lines = (tmp_path / "vecteezy_export.csv").read_text(encoding="utf-8").splitlines()
    assert vz_raw_lines[0] == "Filename,Title,Description,Keywords,License,Id"
    vz_rows = _read_csv_rows(tmp_path / "vecteezy_export.csv")
    assert vz_rows[1] == [
        "mountain_landscape.jpg",
        "Scenic Mountain Landscape.",
        "Natural mountain landscape at dawn over calm alpine lake.",
        "landscape, railway station, nature",
        "pro",
        "",
    ]

    dp_rows = _read_csv_rows(tmp_path / "depositphotos_export.csv")
    assert dp_rows[0] == ["Filename", "description", "Keywords", "Nudity", "Editorial"]
    assert dp_rows[1] == [
        "mountain_landscape.jpg",
        "Natural mountain landscape at dawn over calm alpine lake.",
        "landscape, railway station, nature",
        "no",
        "no",
    ]

    mc_raw_lines = (tmp_path / "miri_canvas_export.csv").read_text(encoding="utf-8").splitlines()
    assert (
        mc_raw_lines[0]
        == 'fileName,"uniqueId","elementName","keywords","tier","contentType"'
    )
    mc_rows = _read_csv_rows(tmp_path / "miri_canvas_export.csv")
    assert mc_rows[1] == [
        "mountain_landscape",
        "",
        "Scenic Mountain Landscape",
        "landscape, railway station, nature",
        "Premium",
        "",
    ]


def test_vector_illustration_flag_and_vecteezy_rules(tmp_path: Path) -> None:
    csv_exporter.write_to_platform_csvs_safe(
        str(tmp_path),
        "icon_design.eps",
        "Vector: Abstract Icon.",
        "Minimal geometric pattern design.",
        ["vector", "abstract", "icon", "geometric"],
        auto_kategori_enabled=True,
        is_vector=True,
        max_keywords=49,
        is_video=False,
    )

    adobe_rows = _read_csv_rows(tmp_path / "adobe_stock_export.csv")
    # Adobe Stock preserves colon in title
    assert adobe_rows[1][1] == "Vector: Abstract Icon."
    assert adobe_rows[1][3] == "8"

    ss_rows = _read_csv_rows(tmp_path / "shutterstock_export.csv")
    assert ss_rows[1][6] == "yes"

    vz_rows = _read_csv_rows(tmp_path / "vecteezy_export.csv")
    # Vecteezy replaces colon with ' -' and removes 'vector' keyword
    assert vz_rows[1][1] == "Vector - Abstract Icon."
    assert vz_rows[1][3] == "abstract, icon, geometric"

    mc_rows = _read_csv_rows(tmp_path / "miri_canvas_export.csv")
    assert mc_rows[1][0] == "icon_design"


def test_video_mode_and_auto_category_inactive_characterization(tmp_path: Path) -> None:
    csv_exporter.write_to_platform_csvs_safe(
        str(tmp_path),
        "unmatched_clip.mp4",
        "Zzz Clip",
        "Qqq clip description",
        ["alpha"],
        auto_kategori_enabled=False,
        is_vector=False,
        max_keywords=49,
        is_video=True,
    )

    adobe_rows = _read_csv_rows(tmp_path / "adobe_stock_export.csv")
    assert adobe_rows[1][3] == ""

    # Legacy behavior characterization: Shutterstock still assigns video fallback "Nature"
    # even when auto_kategori_enabled=False.
    ss_rows = _read_csv_rows(tmp_path / "shutterstock_export.csv")
    assert ss_rows[1][3] == "Nature"
    assert ss_rows[1][6] == ""


def test_keyword_caps_enforce_max_keywords_and_miri_canvas_25_limit(tmp_path: Path) -> None:
    tags = [f"tag{idx:02d}" for idx in range(1, 41)]
    csv_exporter.write_to_platform_csvs_safe(
        str(tmp_path),
        "cap_test.jpg",
        "Cap Test Title",
        "Cap test description.",
        tags,
        auto_kategori_enabled=True,
        is_vector=False,
        max_keywords=30,
        is_video=False,
    )

    adobe_rows = _read_csv_rows(tmp_path / "adobe_stock_export.csv")
    adobe_tags = [item.strip() for item in adobe_rows[1][2].split(",") if item.strip()]
    assert len(adobe_tags) == 30

    mc_rows = _read_csv_rows(tmp_path / "miri_canvas_export.csv")
    mc_tags = [item.strip() for item in mc_rows[1][3].split(",") if item.strip()]
    assert len(mc_tags) == 25


def test_write_to_platform_csvs_wrapper_characterizes_legacy_false_return(tmp_path: Path) -> None:
    # Because write_to_platform_csvs_safe() returns None, write_to_platform_csvs() catches
    # TypeError and returns False even when CSV files were written successfully.
    result = csv_exporter.write_to_platform_csvs(
        str(tmp_path),
        "wrapper.jpg",
        "Wrapper Title.",
        "Wrapper description.",
        ["alpha", "beta"],
    )
    assert result is False
    assert (tmp_path / "adobe_stock_export.csv").exists()
    assert (tmp_path / "shutterstock_export.csv").exists()
    assert (tmp_path / "123rf_export.csv").exists()
    assert (tmp_path / "vecteezy_export.csv").exists()
    assert (tmp_path / "depositphotos_export.csv").exists()
    assert (tmp_path / "miri_canvas_export.csv").exists()

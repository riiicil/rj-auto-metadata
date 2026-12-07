"""Unit tests for Sub-Phase 3.3: AI-first category resolver and 6-platform CSV exporter."""

from __future__ import annotations

import csv
import json
import os
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.ai_prompt import (
    ADOBE_STOCK_CATEGORIES,
    SHUTTERSTOCK_IMAGE_CATEGORIES,
    SHUTTERSTOCK_VIDEO_CATEGORIES,
)
from app.db.database import get_engine, init_db, reset_engine
from app.db.models import ItemStatus, Job, JobItem, JobStatus
from app.schemas.schemas import AppSettingsSchema
from app.services.category_service import (
    ADOBE_STOCK_DOM_TO_CSV_ID,
    resolve_adobe_stock_category,
    resolve_shutterstock_category,
)
from app.services.csv_service import (
    DEFAULT_CSV_SUBDIR,
    MIRICANVAS_CONTENT_TYPES,
    PLATFORM_FILENAMES,
    PLATFORM_SUPPORTED_EXTENSIONS,
    SUPPORTED_PLATFORMS,
    CsvExportItem,
    detect_miricanvas_content_type,
    export_items_to_csvs,
    export_job_csvs,
    filter_items_for_platform,
    format_editorial_date_label,
    format_shutterstock_editorial_description,
    mark_job_csvs_dirty,
    resolve_csv_output_dir,
    strip_shutterstock_editorial_prefix,
)


def _read_csv(path: Path) -> list[list[str]]:
    with path.open("r", encoding="utf-8", newline="") as handle:
        return list(csv.reader(handle))


def test_adobe_stock_and_shutterstock_ai_first_category_resolution() -> None:
    assert len(ADOBE_STOCK_CATEGORIES) == 21
    assert len(ADOBE_STOCK_DOM_TO_CSV_ID) == 21
    assert len(SHUTTERSTOCK_IMAGE_CATEGORIES) == 26
    assert len(SHUTTERSTOCK_VIDEO_CATEGORIES) == 19

    # AI-first CSV ID, Web DOM ID, formatted prefix, and label name
    assert resolve_adobe_stock_category("11", "Coffee cup", "", ["coffee"]) == "11"
    assert resolve_adobe_stock_category("10584", "Coffee cup", "", ["coffee"]) == "11"
    assert resolve_adobe_stock_category("11. Landscapes", "Coffee cup", "", []) == "11"
    assert resolve_adobe_stock_category("Buildings and Architecture", "", "", []) == "2"

    # Weighted keyword fallback when AI category is invalid or empty
    assert resolve_adobe_stock_category("invalid-cat", "Fresh coffee cup", "", ["mountain"]) == "4"
    assert (
        resolve_adobe_stock_category("", "Fresh coffee cup", "", ["mountain", "landscape"]) == "11"
    )
    assert resolve_adobe_stock_category("", "zzz", "qqq", ["xxx"]) == ""
    # auto_category=False preserves explicit/persisted categories while skipping keyword fallback
    assert resolve_adobe_stock_category("11", "Mountain", "", ["nature"], auto_category=False) == "11"
    assert resolve_adobe_stock_category("10584", "Mountain", "", ["nature"], auto_category=False) == "11"
    assert resolve_adobe_stock_category("", "Mountain", "", ["nature"], auto_category=False) == ""
    assert resolve_adobe_stock_category("invalid", "Mountain", "", ["nature"], auto_category=False) == ""

    # Shutterstock AI-first resolution + pure "Arts" label + typo fix
    assert resolve_shutterstock_category("Arts", "zzz", "", [], is_video=False) == "Arts"
    assert resolve_shutterstock_category("The Arts", "oil painting canvas", "", ["art"], is_video=False) == "Arts"
    assert (
        resolve_shutterstock_category("sports/recreaction", "zzz", "", [], is_video=True)
        == "Sports/Recreation"
    )
    assert (
        resolve_shutterstock_category("Celebrities", "zzz", "", [], is_video=False)
        == "Celebrities"
    )

    # Image-only categories rejected on video mode -> falls back to video scorer ("Nature")
    for img_only in (
        "Abstract",
        "Beauty/Fashion",
        "Celebrities",
        "Interiors",
        "Miscellaneous",
        "Parks/Outdoor",
        "Vintage",
    ):
        assert resolve_shutterstock_category(img_only, "zzz", "qqq", ["xxx"], is_video=True) == "Nature"

    # auto_category=False preserves explicit Shutterstock categories (image & video) while skipping fallback
    assert (
        resolve_shutterstock_category("Nature", "Mountain", "", ["nature"], is_video=False, auto_category=False)
        == "Nature"
    )
    assert (
        resolve_shutterstock_category("Nature", "Mountain", "", ["nature"], is_video=True, auto_category=False)
        == "Nature"
    )
    assert (
        resolve_shutterstock_category("", "Mountain", "", ["nature"], is_video=False, auto_category=False)
        == ""
    )
    assert (
        resolve_shutterstock_category("", "Mountain", "", ["nature"], is_video=True, auto_category=False)
        == ""
    )
    assert (
        resolve_shutterstock_category("Celebrities", "Mountain", "", ["nature"], is_video=True, auto_category=False)
        == ""
    )


def test_six_platform_csv_schemas_quoting_sanitizers_and_limits(tmp_path: Path) -> None:
    items = [
        CsvExportItem(
            filename='sunset, "golden" (1).jpg',
            title="Sunset: Golden Valley Overlook.",
            description="Sunlight over misty valley: golden hour landscape",
            keywords=(
                "Railway Station",
                "railway station",
                "Vector",
                "vectorized",
                "eigenvector",
                "alpine lake",
                *(f"tag{i:02d}" for i in range(1, 35)),
            ),
            adobe_category="11",
            shutterstock_category="Arts",
            is_vector=False,
            is_video=False,
        ),
        CsvExportItem(
            filename="abstract_icon.eps",
            title="Vector: Minimal Geometry.",
            description="Clean minimal geometric shapes",
            keywords=("vector", "vectors", "vectorized", "abstract", "minimal"),
            adobe_category="10432",
            shutterstock_category="Abstract",
            is_vector=True,
            is_video=False,
        ),
    ]

    result = export_items_to_csvs(
        tmp_path,
        items,
        auto_category=True,
        max_keywords=49,
        country_123rf="US",
    )
    assert result.ok is True
    assert result.failed_platforms == ()
    assert set(result.exported_files.keys()) == set(SUPPORTED_PLATFORMS)

    # 1. Adobe Stock
    as_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["adobe_stock"])
    assert as_rows[0] == ["Filename", "Title", "Keywords", "Category", "Releases"]
    assert as_rows[1][0] == 'sunset, "golden" (1).jpg'
    # CSV title keeps colon and is decoupled from filename collision suffix " (1)"
    assert as_rows[1][1] == "Sunset: Golden Valley Overlook."
    assert "(1)" not in as_rows[1][1]
    assert as_rows[1][3] == "11"
    as_tags_row1 = [t.strip() for t in as_rows[1][2].split(",")]
    assert "Railway Station" in as_tags_row1
    assert [t.lower() for t in as_tags_row1].count("railway station") == 1
    assert as_rows[2][3] == "8"

    # 2. Shutterstock (defaults: Editorial=no, Mature content=no, illustration=yes for vectors else no)
    ss_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["shutterstock"])
    assert ss_rows[0] == [
        "Filename",
        "Description",
        "Keywords",
        "Categories",
        "Editorial",
        "Mature content",
        "illustration",
    ]
    assert ss_rows[1][3:] == ["Arts", "no", "no", "no"]
    assert ss_rows[2][3:] == ["Abstract", "no", "no", "yes"]

    # 3. 123RF (properly CSV-quoted filename + configurable country; .eps & .jpg both supported)
    rf_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["123rf"])
    assert rf_rows[0] == ["oldfilename", "123rf_filename", "description", "keywords", "country"]
    assert rf_rows[1][0] == 'sunset, "golden" (1).jpg'
    assert rf_rows[1][4] == "US"
    assert len(rf_rows) == 3

    # 4. Vecteezy (physical 6 columns including empty Id, colon -> ' -', standalone 'vector'/'vectors' stripped)
    vz_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["vecteezy"])
    assert vz_rows[0] == ["Filename", "Title", "Description", "Keywords", "License", "Id"]
    assert len(vz_rows[1]) == 6
    assert vz_rows[1][0] == 'sunset, "golden" (1).jpg'
    assert vz_rows[1][1] == "Sunset - Golden Valley Overlook."
    assert vz_rows[1][4] == "pro"
    assert vz_rows[1][5] == ""
    vz_tags_1 = [t.strip() for t in vz_rows[1][3].split(",")]
    assert "vector" not in vz_tags_1
    assert "vectorized" in vz_tags_1
    assert "eigenvector" in vz_tags_1
    vz_tags_2 = [t.strip() for t in vz_rows[2][3].split(",")]
    assert "vector" not in vz_tags_2 and "vectors" not in vz_tags_2
    assert "vectorized" in vz_tags_2

    # 5. Depositphotos (exact 5 columns)
    dp_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["depositphotos"])
    assert dp_rows[0] == ["Filename", "description", "Keywords", "Nudity", "Editorial"]
    assert dp_rows[1][3:] == ["no", "no"]

    # 6. Miri Canvas (stem without ext, .eps excluded, ', ' joined keywords, 25-tag cap, tier/contentType)
    mc_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["miricanvas"])
    assert mc_rows[0] == ["fileName", "uniqueId", "elementName", "keywords", "tier", "contentType"]
    assert len(mc_rows) == 2
    assert mc_rows[1][0] == 'sunset, "golden" (1)'
    assert mc_rows[1][1] == ""
    assert mc_rows[1][2] == "Sunset - Golden Valley Overlook"
    assert ", " in mc_rows[1][3]
    mc_tags_1 = mc_rows[1][3].split(", ")
    assert len(mc_tags_1) == 25
    assert "vector" in [t.lower() for t in mc_tags_1]
    assert mc_rows[1][4] == "Premium"
    assert mc_rows[1][5] == "Photo"

    # Settings schema validates configurable country_123rf
    cfg = AppSettingsSchema(country_123rf="jp")
    assert cfg.country_123rf == "JP"
    assert AppSettingsSchema(country_123rf="").country_123rf == "ID"


def test_resolve_csv_output_dir_defaults_and_overrides(tmp_path: Path) -> None:
    base_dir = tmp_path / "batch_output"
    assert resolve_csv_output_dir(base_dir) == base_dir / DEFAULT_CSV_SUBDIR
    assert resolve_csv_output_dir(str(base_dir / DEFAULT_CSV_SUBDIR)) == base_dir / DEFAULT_CSV_SUBDIR
    custom_dir = tmp_path / "custom_csv_dest"
    assert resolve_csv_output_dir(base_dir, override_dir=custom_dir) == custom_dir
    assert resolve_csv_output_dir(base_dir, override_dir="   ") == base_dir / DEFAULT_CSV_SUBDIR
    assert resolve_csv_output_dir("") == Path("")


def test_platform_meta_overrides_and_miricanvas_content_type_detection(tmp_path: Path) -> None:
    assert "Video" in MIRICANVAS_CONTENT_TYPES
    assert detect_miricanvas_content_type(".jpg") == "Photo"
    assert detect_miricanvas_content_type(".JPEG") == "Photo"
    assert detect_miricanvas_content_type(".png") == "PNG element"
    assert detect_miricanvas_content_type(".svg") == "SVG element"
    assert detect_miricanvas_content_type(".eps") == "SVG element"
    assert detect_miricanvas_content_type(".ai") == "SVG element"
    assert detect_miricanvas_content_type(".mp4") == "Video"
    assert detect_miricanvas_content_type(".mov") == "Video"
    assert detect_miricanvas_content_type(".gif") == "None"

    items = [
        CsvExportItem(
            filename="portrait.jpg",
            title="Editorial Portrait Scene.",
            description="Street portrait at dusk.",
            keywords=("portrait", "street", "dusk"),
            adobe_category="13",
            shutterstock_category="People",
            platform_meta={
                "adobe_releases": "Model Release 01, Model Release 02",
                "shutterstock_editorial": "yes",
                "shutterstock_mature": "yes",
                "shutterstock_illustration": "yes",
                "country_123rf": "jp",
                "vecteezy_license": "editorial",
                "depositphotos_nudity": "yes",
                "depositphotos_editorial": "yes",
                "miricanvas_tier": "Standard",
                "miricanvas_content_type": "Photo (cut-out)",
            },
        ),
        CsvExportItem(
            filename="badge.svg",
            title="Minimal Geometric Badge",
            description="Clean vector emblem.",
            keywords=("badge", "minimal"),
            adobe_category="8",
            shutterstock_category="Abstract",
            is_vector=True,
            platform_meta={
                "vecteezy_license": "free",
                "miricanvas_tier": "invalid-tier",
                "miricanvas_content_type": "Background",
            },
        ),
        CsvExportItem(
            filename="cutout.png",
            title="Isolated Plant Cutout",
            description="Botanical leaf cutout.",
            keywords=("plant", "leaf"),
            platform_meta={
                "vecteezy_license": "invalid-license",
            },
        ),
        CsvExportItem(
            filename="vector_override.eps",
            title="Technical Diagram",
            description="Clean vector schematic.",
            keywords=("diagram", "schematic"),
            is_vector=True,
            platform_meta={
                "shutterstock_illustration": "no",
            },
        ),
    ]

    result = export_items_to_csvs(tmp_path, items, country_123rf="ID")
    assert result.ok is True

    as_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["adobe_stock"])
    assert as_rows[1][4] == "Model Release 01, Model Release 02"
    assert as_rows[2][4] == ""

    ss_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["shutterstock"])
    assert [r[0] for r in ss_rows[1:]] == ["portrait.jpg", "vector_override.eps"]
    assert ss_rows[1][4:] == ["yes", "yes", "yes"]
    assert ss_rows[2][4:] == ["no", "no", "no"]

    rf_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["123rf"])
    assert [r[0] for r in rf_rows[1:]] == ["portrait.jpg", "vector_override.eps"]
    assert rf_rows[1][4] == "JP"
    assert rf_rows[2][4] == "ID"

    vz_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["vecteezy"])
    assert [r[0] for r in vz_rows[1:]] == ["portrait.jpg", "cutout.png", "vector_override.eps"]
    assert [r[4:] for r in vz_rows[1:]] == [["editorial", ""], ["pro", ""], ["pro", ""]]

    dp_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["depositphotos"])
    assert dp_rows[1][3:] == ["yes", "yes"]
    assert dp_rows[2][3:] == ["no", "no"]

    mc_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["miricanvas"])
    assert [r[0] for r in mc_rows[1:]] == ["portrait", "badge", "cutout"]
    assert mc_rows[1][1] == ""
    assert mc_rows[1][4:] == ["Standard", "Photo (cut-out)"]
    assert mc_rows[2][4:] == ["Premium", "Background"]
    assert mc_rows[3][4:] == ["Premium", "PNG element"]


def test_per_platform_format_filtering_and_zero_compatible_skip(tmp_path: Path) -> None:
    mixed_items = [
        CsvExportItem(filename=f"asset_{ext.lstrip('.')}{ext}", title=f"Asset {ext}", description="Desc", keywords=("art",))
        for ext in (
            ".jpg",
            ".png",
            ".tiff",
            ".tif",
            ".psd",
            ".svg",
            ".eps",
            ".ai",
            ".mp4",
            ".mov",
            ".mpg",
            ".mpeg",
            ".avi",
            ".wmv",
            ".asf",
            ".dv",
            ".flv",
            ".m2ts",
            ".gif",
            ".mkv",
        )
    ]

    mixed_dir = tmp_path / "mixed"
    res_mixed = export_items_to_csvs(mixed_dir, mixed_items)
    assert res_mixed.ok is True
    assert set(res_mixed.exported_files.keys()) == set(SUPPORTED_PLATFORMS)

    expected_by_platform: dict[str, set[str]] = {
        "shutterstock": {"asset_jpg.jpg", "asset_tiff.tiff", "asset_tif.tif", "asset_eps.eps", "asset_mp4.mp4", "asset_mov.mov"},
        "adobe_stock": {"asset_jpg.jpg", "asset_png.png", "asset_svg.svg", "asset_eps.eps", "asset_ai.ai", "asset_mp4.mp4", "asset_mov.mov", "asset_mpg.mpg", "asset_mpeg.mpeg"},
        "vecteezy": {"asset_jpg.jpg", "asset_png.png", "asset_psd.psd", "asset_eps.eps", "asset_mp4.mp4", "asset_mov.mov"},
        "depositphotos": {"asset_jpg.jpg", "asset_png.png", "asset_eps.eps", "asset_ai.ai", "asset_mp4.mp4", "asset_mov.mov", "asset_mpg.mpg", "asset_mpeg.mpeg", "asset_avi.avi", "asset_wmv.wmv", "asset_asf.asf", "asset_dv.dv", "asset_flv.flv"},
        "123rf": {"asset_jpg.jpg", "asset_eps.eps", "asset_mp4.mp4", "asset_mov.mov", "asset_avi.avi", "asset_wmv.wmv", "asset_m2ts.m2ts"},
        "miricanvas": {"asset_jpg.jpg", "asset_png.png", "asset_svg.svg", "asset_mp4.mp4", "asset_gif.gif"},
    }
    for plat, expected_names in expected_by_platform.items():
        filtered = filter_items_for_platform(plat, mixed_items)
        assert {it.filename for it in filtered} == expected_names
        assert ".mkv" not in PLATFORM_SUPPORTED_EXTENSIONS[plat]
        rows = _read_csv(mixed_dir / PLATFORM_FILENAMES[plat])
        assert len(rows) - 1 == len(expected_names)
        assert res_mixed.outcomes[plat].row_count == len(expected_names)
        assert res_mixed.outcomes[plat].skipped is False

    # Depositphotos includes .mp4 and excludes .svg
    dp_names = {r[0] for r in _read_csv(mixed_dir / PLATFORM_FILENAMES["depositphotos"])[1:]}
    assert "asset_mp4.mp4" in dp_names
    assert "asset_svg.svg" not in dp_names

    # Zero-compatible platform skip: PNG-only batch skips shutterstock and 123rf cleanly without writing empty files
    png_only_dir = tmp_path / "png_only"
    png_item = CsvExportItem(filename="icon.png", title="PNG Icon", description="Transparent icon", keywords=("icon",))
    res_png = export_items_to_csvs(png_only_dir, [png_item])
    assert res_png.ok is True
    for skipped_plat in ("shutterstock", "123rf"):
        assert skipped_plat not in res_png.exported_files
        assert res_png.outcomes[skipped_plat].ok is True
        assert res_png.outcomes[skipped_plat].skipped is True
        assert res_png.outcomes[skipped_plat].row_count == 0
        assert not (png_only_dir / PLATFORM_FILENAMES[skipped_plat]).exists()
    for written_plat in ("adobe_stock", "vecteezy", "depositphotos", "miricanvas"):
        assert written_plat in res_png.exported_files
        assert res_png.outcomes[written_plat].skipped is False
        assert res_png.outcomes[written_plat].row_count == 1
        assert (png_only_dir / PLATFORM_FILENAMES[written_plat]).is_file()

    # Unsupported-only batch skips all 6 platforms cleanly
    mkv_dir = tmp_path / "mkv_only"
    res_mkv = export_items_to_csvs(
        mkv_dir,
        [CsvExportItem(filename="raw.mkv", title="Raw Clip", description="Unsupported clip", keywords=("raw",))],
    )
    assert res_mkv.ok is True
    assert res_mkv.exported_files == {}
    assert all(out.skipped and out.ok and out.row_count == 0 for out in res_mkv.outcomes.values())
    assert not any((mkv_dir / fname).exists() for fname in PLATFORM_FILENAMES.values())


def test_export_job_csvs_from_sqlite_and_surface_permission_error(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "db_root"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    reset_engine()
    init_db()

    try:
        with Session(get_engine()) as session:
            job = Job(job_uid="csv-job-1", label="csv-export", status=JobStatus.COMPLETED)
            session.add(job)
            session.commit()
            session.refresh(job)
            assert job.id is not None

            session.add(
                JobItem(
                    job_id=job.id,
                    source_path="C:/in/mountain.jpg",
                    output_path=str(tmp_path / "out" / "Renamed Photo (1).jpg"),
                    filename="mountain.jpg",
                    extension=".jpg",
                    media_type="image",
                    status=ItemStatus.COMPLETED,
                    title="Alpine Dawn Peak",
                    description="Morning fog over mountain ridge.",
                    keywords_json=json.dumps(["alpine peak", "mountain", "dawn"]),
                    adobe_category_id="11",
                    shutterstock_category="Nature",
                    platform_meta_json=json.dumps(
                        {
                            "adobe_releases": "Property Release 99",
                            "country_123rf": "DE",
                            "vecteezy_license": "free",
                            "miricanvas_tier": "Standard",
                        }
                    ),
                )
            )
            session.add(
                JobItem(
                    job_id=job.id,
                    source_path="C:/in/failed.jpg",
                    filename="failed.jpg",
                    extension=".jpg",
                    status=ItemStatus.FAILED,
                    title="Should Not Export",
                )
            )
            session.commit()

            export_dir = tmp_path / "csv_out"
            res = export_job_csvs(session, job.id, export_dir)
            assert res.ok is True
            as_rows = _read_csv(export_dir / PLATFORM_FILENAMES["adobe_stock"])
            assert len(as_rows) == 2
            assert as_rows[1][0] == "Renamed Photo (1).jpg"
            assert as_rows[1][1] == "Alpine Dawn Peak."
            assert as_rows[1][4] == "Property Release 99"
            rf_rows = _read_csv(export_dir / PLATFORM_FILENAMES["123rf"])
            assert rf_rows[1][4] == "DE"
            vz_rows = _read_csv(export_dir / PLATFORM_FILENAMES["vecteezy"])
            assert vz_rows[1][4:] == ["free", ""]
            mc_rows = _read_csv(export_dir / PLATFORM_FILENAMES["miricanvas"])
            assert mc_rows[1][4:] == ["Standard", "Photo"]

        # Surface PermissionError when target CSV is locked (e.g. open in Excel)
        real_replace = os.replace

        def locked_replace(src, dst) -> None:
            if Path(dst).name == PLATFORM_FILENAMES["adobe_stock"]:
                raise PermissionError("File locked by Excel")
            real_replace(src, dst)

        monkeypatch.setattr(os, "replace", locked_replace)
        item = CsvExportItem(
            filename="locked.jpg",
            title="Locked test",
            description="Testing locked file surfacing",
            keywords=("test",),
        )
        partial = export_items_to_csvs(tmp_path / "csv_locked", [item])
        assert partial.ok is False
        assert partial.failed_platforms == ("adobe_stock",)
        assert partial.outcomes["adobe_stock"].error_type == "PermissionError"
        assert "File locked by Excel" in (partial.outcomes["adobe_stock"].error or "")
        assert partial.outcomes["shutterstock"].ok is True

        with pytest.raises(PermissionError, match="File locked by Excel"):
            export_items_to_csvs(tmp_path / "csv_locked_raise", [item], raise_on_error=True)
    finally:
        reset_engine()


def test_shutterstock_editorial_dateline_formatting_and_miri_video_csv(tmp_path: Path) -> None:
    assert format_editorial_date_label("2026-12-01") == "December 1 2026"
    assert format_editorial_date_label("2026-02-09") == "February 9 2026"
    assert format_editorial_date_label("invalid-date") == ""

    formatted_once = format_shutterstock_editorial_description(
        "Commuters boarding rapid transit train at dusk",
        editorial="yes",
        location="Jakarta, Indonesia",
        editorial_date="2026-12-01",
    )
    assert (
        formatted_once
        == "Jakarta, Indonesia - December 1 2026: Commuters boarding rapid transit train at dusk."
    )
    # Must be idempotent when re-applied
    assert (
        format_shutterstock_editorial_description(
            formatted_once,
            editorial="yes",
            location="Jakarta, Indonesia",
            editorial_date="2026-12-01",
        )
        == formatted_once
    )
    # Toggling editorial off removes the dateline cleanly without changing raw body
    assert (
        format_shutterstock_editorial_description(
            formatted_once,
            editorial="no",
            location="Jakarta, Indonesia",
            editorial_date="2026-12-01",
        )
        == "Commuters boarding rapid transit train at dusk."
    )
    assert strip_shutterstock_editorial_prefix(formatted_once) == (
        "Commuters boarding rapid transit train at dusk."
    )

    items = [
        CsvExportItem(
            filename="station_clip.mp4",
            title="Jakarta Commuter Train Arrival",
            description="Passengers entering modern metro train during rush hour",
            keywords=("jakarta", "commuter train", "station"),
            adobe_category="20",
            shutterstock_category="Transportation",
            is_video=True,
            extension=".mp4",
            platform_meta={
                "shutterstock_editorial": "yes",
                "shutterstock_editorial_location": "Jakarta, Indonesia",
                "shutterstock_editorial_date": "2026-12-01",
                "depositphotos_editorial": "yes",
                "vecteezy_license": "editorial",
            },
        )
    ]
    out_dir = tmp_path / "editorial_csv"
    res = export_items_to_csvs(out_dir, items)
    assert res.ok is True

    ss_rows = _read_csv(out_dir / PLATFORM_FILENAMES["shutterstock"])
    assert (
        ss_rows[1][1]
        == "Jakarta, Indonesia - December 1 2026: Passengers entering modern metro train during rush hour."
    )
    assert ss_rows[1][4] == "yes"

    # Other platforms never receive Shutterstock's dateline prefix
    vz_rows = _read_csv(out_dir / PLATFORM_FILENAMES["vecteezy"])
    assert vz_rows[1][2] == "Passengers entering modern metro train during rush hour."
    assert vz_rows[1][4:] == ["editorial", ""]

    dp_rows = _read_csv(out_dir / PLATFORM_FILENAMES["depositphotos"])
    assert dp_rows[1][1] == "Passengers entering modern metro train during rush hour."
    assert dp_rows[1][4] == "yes"

    mc_rows = _read_csv(out_dir / PLATFORM_FILENAMES["miricanvas"])
    assert mc_rows[1][5] == "Video"


def test_mark_job_csvs_dirty_targeted_vs_all_and_empty(tmp_path: Path) -> None:
    out_dir = tmp_path / "dirty_scope"
    csv_dir = out_dir / DEFAULT_CSV_SUBDIR
    csv_dir.mkdir(parents=True, exist_ok=True)
    for plat in ("adobe_stock", "shutterstock", "miricanvas"):
        (csv_dir / PLATFORM_FILENAMES[plat]).write_text("col\nval\n", encoding="utf-8")

    initial_state = {
        "adobe_stock": {"exported_at": "2026-12-02T00:00:00Z", "needs_reexport": False},
        "shutterstock": {"exported_at": "2026-12-02T00:00:00Z", "needs_reexport": False},
    }
    job = Job(
        job_uid="dirty-scope-job",
        output_dir=str(out_dir),
        csv_export_state_json=json.dumps(initial_state),
    )

    # Empty collection -> no-op, nothing marked dirty
    assert mark_job_csvs_dirty(job, platforms=[]) is False
    assert json.loads(job.csv_export_state_json) == initial_state

    # Targeting miricanvas + non-exported vecteezy -> only on-disk miricanvas marked dirty
    assert mark_job_csvs_dirty(job, platforms=["miricanvas", "vecteezy"]) is True
    state_after_mc = json.loads(job.csv_export_state_json)
    assert state_after_mc["miricanvas"]["needs_reexport"] is True
    assert state_after_mc["adobe_stock"]["needs_reexport"] is False
    assert state_after_mc["shutterstock"]["needs_reexport"] is False
    assert "vecteezy" not in state_after_mc

    # Passing platforms=None -> marks remaining exported platforms dirty
    assert mark_job_csvs_dirty(job, platforms=None) is True
    state_all = json.loads(job.csv_export_state_json)
    assert state_all["adobe_stock"]["needs_reexport"] is True
    assert state_all["shutterstock"]["needs_reexport"] is True


def test_csv_export_preserves_manual_editorial_and_multiword_keywords(tmp_path: Path) -> None:
    item = CsvExportItem(
        filename="editorial_product.jpg",
        title="Fresh Apple and Editorial Sneakers",
        description="Studio shot on clean white background.",
        keywords=(
            "apple",
            "white background",
            "copy space",
            "Nike Air Max",
            "New York City skyline",
            "vector",
        ),
        adobe_category="7",
        shutterstock_category="Editorial",
    )
    res = export_items_to_csvs(tmp_path, [item])
    assert res.ok is True

    ss_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["shutterstock"])
    ss_tags = [t.strip() for t in ss_rows[1][2].split(",")]
    for expected in ("apple", "white background", "copy space", "Nike Air Max", "New York City skyline"):
        assert expected in ss_tags

    vz_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["vecteezy"])
    vz_tags = [t.strip() for t in vz_rows[1][3].split(",")]
    assert "apple" in vz_tags
    assert "white background" in vz_tags
    assert "new york city skyline" in vz_tags
    assert "vector" not in vz_tags


def test_csv_export_preserves_manual_categories_when_auto_category_off(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    items = [
        CsvExportItem(
            filename="manual_photo.jpg",
            title="Fresh Coffee Cup on Wooden Desk.",
            description="Hot espresso cup on table.",
            keywords=("coffee", "drink", "cafe"),
            adobe_category="7",
            shutterstock_category="Food and drink",
            is_video=False,
        ),
        CsvExportItem(
            filename="blank_photo.jpg",
            title="Fresh Coffee Cup on Wooden Desk.",
            description="Hot espresso cup on table.",
            keywords=("coffee", "drink", "cafe"),
            adobe_category="",
            shutterstock_category="",
            is_video=False,
        ),
        CsvExportItem(
            filename="manual_clip.mp4",
            title="Mountain River Aerial Clip.",
            description="Drone view over alpine river.",
            keywords=("mountain", "nature", "river"),
            adobe_category="21",
            shutterstock_category="Nature",
            is_video=True,
        ),
        CsvExportItem(
            filename="blank_clip.mp4",
            title="Mountain River Aerial Clip.",
            description="Drone view over alpine river.",
            keywords=("mountain", "nature", "river"),
            adobe_category="",
            shutterstock_category="",
            is_video=True,
        ),
    ]

    csv_dir = tmp_path / "direct_export"
    result = export_items_to_csvs(
        csv_dir,
        items,
        platforms=("adobe_stock", "shutterstock"),
        auto_category=False,
    )
    assert result.ok is True

    as_rows = _read_csv(csv_dir / PLATFORM_FILENAMES["adobe_stock"])
    assert [row[3] for row in as_rows[1:]] == ["7", "", "21", ""]

    ss_rows = _read_csv(csv_dir / PLATFORM_FILENAMES["shutterstock"])
    assert [row[3] for row in ss_rows[1:]] == ["Food and drink", "", "Nature", ""]

    # Also verify SQLite export_job_csvs() honors persisted manual categories when auto_category=False
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(tmp_path / "appdata"))
    reset_engine()
    try:
        init_db()
        db_csv_dir = tmp_path / "db_export"
        with Session(get_engine()) as session:
            job = Job(
                job_uid="manual-cat-job",
                status=JobStatus.COMPLETED,
                input_dir=str(tmp_path),
                output_dir=str(tmp_path),
            )
            session.add(job)
            session.commit()
            session.refresh(job)
            assert job.id is not None

            session.add(
                JobItem(
                    job_id=job.id,
                    source_path=str(tmp_path / "manual_photo.jpg"),
                    output_path=str(tmp_path / "manual_photo.jpg"),
                    filename="manual_photo.jpg",
                    media_type="image",
                    status=ItemStatus.COMPLETED,
                    title="Fresh Coffee Cup on Wooden Desk.",
                    description="Hot espresso cup on table.",
                    keywords_json=json.dumps(["coffee", "drink"]),
                    adobe_category_id="7",
                    shutterstock_category="Food and drink",
                )
            )
            session.add(
                JobItem(
                    job_id=job.id,
                    source_path=str(tmp_path / "blank_photo.jpg"),
                    output_path=str(tmp_path / "blank_photo.jpg"),
                    filename="blank_photo.jpg",
                    media_type="image",
                    status=ItemStatus.COMPLETED,
                    title="Fresh Coffee Cup on Wooden Desk.",
                    description="Hot espresso cup on table.",
                    keywords_json=json.dumps(["coffee", "drink"]),
                    adobe_category_id="",
                    shutterstock_category="",
                )
            )
            session.commit()

            db_res = export_job_csvs(
                session,
                job.id,
                db_csv_dir,
                platforms=("adobe_stock", "shutterstock"),
                auto_category=False,
            )
            assert db_res.ok is True

        db_as_rows = _read_csv(db_csv_dir / PLATFORM_FILENAMES["adobe_stock"])
        assert [row[3] for row in db_as_rows[1:]] == ["7", ""]
        db_ss_rows = _read_csv(db_csv_dir / PLATFORM_FILENAMES["shutterstock"])
        assert [row[3] for row in db_ss_rows[1:]] == ["Food and drink", ""]
    finally:
        reset_engine()

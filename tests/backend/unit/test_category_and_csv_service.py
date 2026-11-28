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
    PLATFORM_FILENAMES,
    SUPPORTED_PLATFORMS,
    CsvExportItem,
    export_items_to_csvs,
    export_job_csvs,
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
    assert resolve_adobe_stock_category("11", "Mountain", "", ["nature"], auto_category=False) == ""

    # Shutterstock AI-first resolution + legacy alias normalization ("Arts" -> "The Arts", typo fix)
    assert resolve_shutterstock_category("Arts", "zzz", "", [], is_video=False) == "The Arts"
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

    # auto_category=False disables BOTH image AND video Shutterstock categories consistently
    assert (
        resolve_shutterstock_category("Nature", "Mountain", "", ["nature"], is_video=False, auto_category=False)
        == ""
    )
    assert (
        resolve_shutterstock_category("Nature", "Mountain", "", ["nature"], is_video=True, auto_category=False)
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

    # 2. Shutterstock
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
    assert ss_rows[1][3] == "The Arts"
    assert ss_rows[1][6] == ""
    assert ss_rows[2][3] == "Abstract"
    assert ss_rows[2][6] == "yes"

    # 3. 123RF (properly CSV-quoted filename + configurable country)
    rf_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["123rf"])
    assert rf_rows[0] == ["oldfilename", "123rf_filename", "description", "keywords", "country"]
    assert rf_rows[1][0] == 'sunset, "golden" (1).jpg'
    assert rf_rows[1][4] == "US"

    # 4. Vecteezy (colon -> ' -', standalone 'vector'/'vectors' stripped, 'vectorized'/'eigenvector' intact)
    vz_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["vecteezy"])
    assert vz_rows[0] == ["Filename", "Title", "Description", "Keywords", "License", "Id"]
    assert vz_rows[1][0] == 'sunset, "golden" (1).jpg'
    assert vz_rows[1][1] == "Sunset - Golden Valley Overlook."
    assert vz_rows[1][4] == "pro"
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

    # 6. Miri Canvas (stem without ext, preserves 'vector', 25-tag cap, 100-char elementName)
    mc_rows = _read_csv(tmp_path / PLATFORM_FILENAMES["miricanvas"])
    assert mc_rows[0] == ["fileName", "uniqueId", "elementName", "keywords", "tier", "contentType"]
    assert mc_rows[1][0] == 'sunset, "golden" (1)'
    assert mc_rows[1][2] == "Sunset - Golden Valley Overlook"
    mc_tags_1 = mc_rows[1][3].split(",")
    assert len(mc_tags_1) == 25
    assert "vector" in [t.lower() for t in mc_tags_1]
    assert mc_rows[2][0] == "abstract_icon"
    assert "vector" in mc_rows[2][3].split(",")
    assert mc_rows[1][4] == "Premium"

    # Settings schema validates configurable country_123rf
    cfg = AppSettingsSchema(country_123rf="jp")
    assert cfg.country_123rf == "JP"
    assert AppSettingsSchema(country_123rf="").country_123rf == "ID"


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

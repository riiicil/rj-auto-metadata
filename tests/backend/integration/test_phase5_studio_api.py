"""Integration tests for Sub-Phase 5.6: multi-source, CSV lock 423, thumbnails, and EXIF re-embed."""

from __future__ import annotations

import csv
import json
import os
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session

from app.api import jobs as jobs_api
from app.core.config import get_settings, reset_settings_cache
from app.core.logger import (
    clear_event_history,
    clear_job_log_cache,
    emit_log,
    emit_system_log,
    flush_db_log_queue,
    get_recent_events,
)
from app.core.security import get_bridge_token
from app.db.database import get_engine, init_db, reset_engine
from app.db.models import ItemStatus, Job, JobItem, JobLog, JobStatus
from app.main import app
from app.services.csv_service import DEFAULT_CSV_SUBDIR, PLATFORM_FILENAMES, check_csv_files_locked
from app.services.exif_service import ExifStatus, ExifWriteResult
from app.services.media_prep_service import cleanup_stale_temp_dirs
from app.services.queue_service import get_queue_service, reset_queue_service
from app.services.thumbnail_service import get_or_create_thumbnail

if os.name == "nt":
    import msvcrt
else:
    msvcrt = None  # type: ignore[assignment]


def _isolated_studio_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    data_dir = tmp_path / "studio_data"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    monkeypatch.setenv("RJ_TOOLS_DIR", str(tmp_path / "tools"))
    monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "studio-56-safe-key")
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "studio-56-bridge-token")
    reset_settings_cache()
    reset_engine()
    clear_job_log_cache()
    clear_event_history()
    init_db()
    reset_queue_service()
    return data_dir


def _make_jpg(path: Path, color: tuple[int, int, int] = (20, 140, 130)) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (64, 48), color=color)
    try:
        img.save(path, format="JPEG", quality=90)
    finally:
        img.close()
    return path


def _make_png(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGBA", (80, 60), color=(7, 145, 131, 255))
    try:
        img.save(path, format="PNG")
    finally:
        img.close()
    return path


def _make_svg(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80">'
        '<rect width="120" height="80" fill="#14b8a6"/></svg>',
        encoding="utf-8",
    )
    return path


def _chat_ok(title: str) -> dict[str, Any]:
    body = {
        "title": title,
        "description": f"Commercial stock media showing {title.lower()}.",
        "keywords": ["minimal", "studio", "teal design"],
        "adobe_stock_category": "8",
        "shutterstock_category": "Backgrounds/Textures",
    }
    return {
        "id": "chatcmpl-56",
        "model": "test-vision-model",
        "choices": [
            {
                "index": 0,
                "finish_reason": "stop",
                "message": {"role": "assistant", "content": json.dumps(body)},
            }
        ],
    }


def _wait_terminal(tc: TestClient, job_id: int, timeout: float = 5.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        res = tc.get(f"/api/jobs/{job_id}")
        assert res.status_code == 200
        payload = res.json()
        if payload["status"] not in ("pending", "running", "stopping"):
            return payload
        time.sleep(0.02)
    raise AssertionError(f"Job {job_id} did not finish within {timeout}s")


def test_inspect_sources_multi_path_dedup_and_thumbnails(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)

    folder_a = tmp_path / "dir_alpha"
    folder_nested = folder_a / "nested"
    folder_b = tmp_path / "dir_beta"
    out_dir = tmp_path / "output"
    out_dir.mkdir(parents=True, exist_ok=True)

    f_jpg = _make_jpg(folder_a / "photo.jpg")
    f_nested_png = _make_png(folder_nested / "nested_icon.png")
    f_svg = _make_svg(folder_b / "badge.svg")
    f_unlisted = _make_png(tmp_path / "unlisted" / "secret.png")

    with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
        # 1) Mixed files + folder with recursive=False (ignores nested_icon.png, deduplicates f_jpg)
        resp_shallow = tc.post(
            "/api/folders/inspect-sources",
            json={
                "source_paths": [str(folder_a), str(f_jpg), str(f_svg)],
                "output_dir": "",
                "recursive": False,
            },
        )
        assert resp_shallow.status_code == 200
        shallow = resp_shallow.json()
        assert shallow["valid"] is True
        assert shallow["output_writable"] is False
        assert shallow["inventory"]["supported_files"] == 2
        assert shallow["inventory"]["images"] == 1
        assert shallow["inventory"]["vectors"] == 1
        assert {Path(f["path"]).name for f in shallow["files"]} == {"photo.jpg", "badge.svg"}

        # 2) Recursive=True discovers nested_icon.png too
        resp_rec = tc.post(
            "/api/folders/inspect-sources",
            json={
                "source_paths": [str(folder_a), str(f_svg)],
                "output_dir": str(out_dir),
                "recursive": True,
            },
        )
        assert resp_rec.status_code == 200
        rec = resp_rec.json()
        assert rec["valid"] is True
        assert rec["output_writable"] is True
        assert rec["inventory"]["supported_files"] == 3
        assert {Path(f["path"]).name for f in rec["files"]} == {
            "photo.jpg",
            "nested_icon.png",
            "badge.svg",
        }

        # 3) Allowlisted staged thumbnail returns JPEG bytes cleanly (image & SVG)
        thumb_png = tc.get("/api/folders/thumbnail", params={"path": str(f_nested_png), "size": 240})
        assert thumb_png.status_code == 200
        assert thumb_png.headers["content-type"].startswith("image/jpeg")
        assert len(thumb_png.content) > 100

        thumb_svg = tc.get("/api/folders/thumbnail", params={"path": str(f_svg), "size": 240})
        assert thumb_svg.status_code == 200
        assert thumb_svg.headers["content-type"].startswith("image/jpeg")
        assert len(thumb_svg.content) > 100

        # 4) Second request hits disk cache cleanly
        thumb_svg_cached = tc.get("/api/folders/thumbnail", params={"path": str(f_svg), "size": 240})
        assert thumb_svg_cached.status_code == 200
        assert thumb_svg_cached.content == thumb_svg.content

        # 5) Arbitrary unlisted path is blocked with HTTP 403
        blocked = tc.get("/api/folders/thumbnail", params={"path": str(f_unlisted), "size": 240})
        assert blocked.status_code == 403
        assert blocked.headers.get("X-Error-Code") == "THUMBNAIL_FORBIDDEN"


def test_multisource_job_auto_export_toggle_stale_sync_exif_reembed_and_csv_lock_423(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)

    dir_one = tmp_path / "src_one"
    dir_two = tmp_path / "src_two"
    out_dir = tmp_path / "exports_out"
    out_dir.mkdir(parents=True, exist_ok=True)

    img_one = _make_jpg(dir_one / "one.jpg")
    img_two = _make_png(dir_two / "two.png")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/chat/completions"):
            return httpx.Response(200, json=_chat_ok("Clean Geometric Studio Pattern"))
        return httpx.Response(404, json={"error": "unexpected"})

    queue = get_queue_service()
    queue._transport = httpx.MockTransport(handler)

    async def fake_embed_metadata(file_path: Path, metadata: Any, **kwargs: Any) -> ExifWriteResult:
        return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc", args_count=5)

    monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_metadata)
    monkeypatch.setattr(jobs_api, "embed_metadata", fake_embed_metadata)

    with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
        # 1) Configure provider, model, and disable auto_export_csv first
        save_cfg = tc.put(
            "/api/settings",
            json={
                "provider": "OpenAI",
                "model": "test-vision-model",
                "api_keys_by_provider": {"OpenAI": ["sk-studio-test-key"]},
                "auto_export_csv": False,
                "csv_export_platforms": ["adobe_stock", "shutterstock"],
            },
        )
        assert save_cfg.status_code == 200
        assert save_cfg.json()["settings"]["auto_export_csv"] is False
        assert save_cfg.json()["settings"]["csv_export_platforms"] == [
            "adobe_stock",
            "shutterstock",
        ]

        # 2) Run multi-source job with auto_export_csv=False -> zero CSVs generated automatically
        create_no_csv = tc.post(
            "/api/jobs",
            json={
                "source_paths": [str(img_one), str(img_two)],
                "output_dir": str(out_dir),
                "auto_start": True,
            },
        )
        assert create_no_csv.status_code == 201
        job1 = _wait_terminal(tc, create_no_csv.json()["job"]["id"])
        assert job1["status"] == "completed"
        assert job1["completed_items"] == 2
        assert len(job1["source_paths"]) == 2
        assert not (out_dir / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["adobe_stock"]).exists()
        assert not (out_dir / PLATFORM_FILENAMES["adobe_stock"]).exists()

        # 3) Enable auto_export_csv for selected 2 platforms and run another job (exports into output_csv/)
        out_dir_auto = tmp_path / "exports_auto"
        csv_dir_auto = out_dir_auto / DEFAULT_CSV_SUBDIR
        out_dir_auto.mkdir(parents=True, exist_ok=True)
        create_auto = tc.post(
            "/api/jobs",
            json={
                "source_paths": [str(img_one), str(dir_two)],
                "output_dir": str(out_dir_auto),
                "auto_start": True,
                "settings_override": {
                    "auto_export_csv": True,
                    "csv_export_platforms": ["adobe_stock", "vecteezy"],
                },
            },
        )
        assert create_auto.status_code == 201
        job2_id = create_auto.json()["job"]["id"]
        job2 = _wait_terminal(tc, job2_id)
        assert job2["status"] == "completed"
        assert (csv_dir_auto / PLATFORM_FILENAMES["adobe_stock"]).is_file()
        assert (csv_dir_auto / PLATFORM_FILENAMES["vecteezy"]).is_file()
        assert not (csv_dir_auto / PLATFORM_FILENAMES["shutterstock"]).exists()

        # Export status reports up-to-date (needs_reexport=False)
        exp_status = tc.get(f"/api/exports/{job2_id}").json()
        assert exp_status["output_dir"] == str(csv_dir_auto)
        by_plat = {f["platform"]: f for f in exp_status["files"]}
        assert by_plat["adobe_stock"]["exists"] is True
        assert by_plat["adobe_stock"]["needs_reexport"] is False
        assert by_plat["adobe_stock"]["exported_at"] is not None

        # 4) Patch asset WITHOUT re_embed_exif -> marks exported CSVs as needs_reexport=True without overwriting disk CSV
        items_res = tc.get(f"/api/jobs/{job2_id}/items").json()["items"]
        first_item = items_res[0]
        item_id = first_item["id"]
        original_csv_bytes = (csv_dir_auto / PLATFORM_FILENAMES["adobe_stock"]).read_bytes()

        patch_res = tc.patch(
            f"/api/assets/{item_id}",
            json={"title": "Updated Studio Composition Title"},
        )
        assert patch_res.status_code == 200
        assert patch_res.json()["title"] == "Updated Studio Composition Title"
        assert (csv_dir_auto / PLATFORM_FILENAMES["adobe_stock"]).read_bytes() == original_csv_bytes

        exp_dirty = tc.get(f"/api/exports/{job2_id}").json()
        dirty_map = {f["platform"]: f for f in exp_dirty["files"]}
        assert dirty_map["adobe_stock"]["needs_reexport"] is True
        assert dirty_map["vecteezy"]["needs_reexport"] is True

        # 5) Asset thumbnail endpoint serves cached JPEG
        asset_thumb = tc.get(f"/api/assets/{item_id}/thumbnail", params={"size": 256})
        assert asset_thumb.status_code == 200
        assert asset_thumb.headers["content-type"].startswith("image/jpeg")

        # 6) Optional EXIF re-embed via PATCH re_embed_exif=True and explicit POST /re-embed
        patch_reembed = tc.patch(
            f"/api/assets/{item_id}",
            json={"keywords": ["studio", "reembedded"], "re_embed_exif": True},
        )
        assert patch_reembed.status_code == 200
        assert patch_reembed.json()["exif_status"] == "exif_ok"

        post_reembed = tc.post(f"/api/assets/{item_id}/re-embed")
        assert post_reembed.status_code == 200
        assert post_reembed.json()["exif_ok"] is True
        assert post_reembed.json()["exif_status"] == "exif_ok"

        # 7) Lock one target CSV file and verify HTTP 423 CSV_FILE_LOCKED before any partial overwrite
        vecteezy_path = csv_dir_auto / PLATFORM_FILENAMES["vecteezy"]
        vecteezy_before = vecteezy_path.read_bytes()
        adobe_before = (csv_dir_auto / PLATFORM_FILENAMES["adobe_stock"]).read_bytes()

        locked_handle = vecteezy_path.open("r+b")
        try:
            if msvcrt is not None:
                locked_handle.seek(0)
                msvcrt.locking(locked_handle.fileno(), msvcrt.LK_NBLCK, 1)
                # Direct helper verification
                detected = check_csv_files_locked(csv_dir_auto, ["adobe_stock", "vecteezy"])
                assert [d.platform for d in detected] == ["vecteezy"]
            else:
                monkeypatch.setattr(
                    "app.api.exports.check_csv_files_locked",
                    lambda _dir, _plats: [
                        type(
                            "LockedStub",
                            (),
                            {
                                "platform": "vecteezy",
                                "filename": PLATFORM_FILENAMES["vecteezy"],
                                "path": vecteezy_path,
                                "reason": "Locked by test",
                            },
                        )()
                    ],
                )

            lock_resp = tc.post(
                f"/api/exports/{job2_id}",
                json={"platforms": ["adobe_stock", "vecteezy"]},
            )
            assert lock_resp.status_code == 423
            assert lock_resp.headers.get("X-Error-Code") == "CSV_FILE_LOCKED"
            lock_body = lock_resp.json()
            assert lock_body["code"] == "CSV_FILE_LOCKED"
            assert len(lock_body["locked_files"]) == 1
            assert lock_body["locked_files"][0]["platform"] == "vecteezy"
            # Neither CSV was overwritten when lock tripped
            assert (csv_dir_auto / PLATFORM_FILENAMES["adobe_stock"]).read_bytes() == adobe_before
        finally:
            if msvcrt is not None:
                try:
                    locked_handle.seek(0)
                    msvcrt.locking(locked_handle.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
            locked_handle.close()
        assert vecteezy_path.read_bytes() == vecteezy_before

        # 8) After unlocking, explicit re-export updates disk CSV and clears needs_reexport
        reexport_ok = tc.post(
            f"/api/exports/{job2_id}",
            json={"platforms": ["adobe_stock", "vecteezy"]},
        )
        assert reexport_ok.status_code == 200
        assert reexport_ok.json()["ok"] is True

        with (csv_dir_auto / PLATFORM_FILENAMES["adobe_stock"]).open("r", encoding="utf-8", newline="") as fh:
            rows = list(csv.reader(fh))
        assert any("Updated Studio Composition Title" in row[1] for row in rows[1:])

        exp_clean = tc.get(f"/api/exports/{job2_id}").json()
        clean_map = {f["platform"]: f for f in exp_clean["files"]}
        assert clean_map["adobe_stock"]["needs_reexport"] is False
        assert clean_map["vecteezy"]["needs_reexport"] is False


def test_additive_job_columns_migration_for_56(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    reset_engine()

    data_dir = tmp_path / "legacy_jobs_db"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    reset_settings_cache()

    try:
        engine = get_engine()
        with engine.begin() as conn:
            conn.exec_driver_sql(
                """
                CREATE TABLE jobs (
                    id INTEGER PRIMARY KEY,
                    job_uid VARCHAR NOT NULL UNIQUE,
                    label VARCHAR NOT NULL DEFAULT 'batch',
                    input_dir VARCHAR NOT NULL DEFAULT '',
                    output_dir VARCHAR NOT NULL DEFAULT '',
                    provider VARCHAR NOT NULL DEFAULT 'Gemini',
                    model VARCHAR NOT NULL DEFAULT '',
                    status VARCHAR NOT NULL DEFAULT 'pending',
                    total_items INTEGER NOT NULL DEFAULT 0,
                    completed_items INTEGER NOT NULL DEFAULT 0,
                    failed_items INTEGER NOT NULL DEFAULT 0,
                    skipped_items INTEGER NOT NULL DEFAULT 0,
                    cancelled_items INTEGER NOT NULL DEFAULT 0,
                    settings_snapshot_json TEXT NOT NULL DEFAULT '{}',
                    error_message TEXT,
                    started_at DATETIME,
                    finished_at DATETIME,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL
                )
                """
            )
        init_db(engine)
        with engine.connect() as conn:
            cols = {row[1] for row in conn.exec_driver_sql("PRAGMA table_info(jobs)").fetchall()}
        assert "source_paths_json" in cols
        assert "csv_export_state_json" in cols

        with Session(engine) as session:
            assert session is not None
    finally:
        reset_engine()
        reset_settings_cache()


def test_job_item_size_bytes_platform_meta_migration_and_asset_delete_api(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    reset_engine()

    # 1) Verify additive migration adds platform_meta_json onto pre-existing job_items table
    legacy_db_dir = tmp_path / "legacy_items_db"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(legacy_db_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(legacy_db_dir / "logs"))
    reset_settings_cache()
    try:
        engine = get_engine()
        with engine.begin() as conn:
            conn.exec_driver_sql(
                """
                CREATE TABLE jobs (
                    id INTEGER PRIMARY KEY,
                    job_uid VARCHAR NOT NULL UNIQUE,
                    label VARCHAR NOT NULL DEFAULT 'batch',
                    input_dir VARCHAR NOT NULL DEFAULT '',
                    output_dir VARCHAR NOT NULL DEFAULT '',
                    provider VARCHAR NOT NULL DEFAULT 'Gemini',
                    model VARCHAR NOT NULL DEFAULT '',
                    status VARCHAR NOT NULL DEFAULT 'pending',
                    total_items INTEGER NOT NULL DEFAULT 0,
                    completed_items INTEGER NOT NULL DEFAULT 0,
                    failed_items INTEGER NOT NULL DEFAULT 0,
                    skipped_items INTEGER NOT NULL DEFAULT 0,
                    cancelled_items INTEGER NOT NULL DEFAULT 0,
                    settings_snapshot_json TEXT NOT NULL DEFAULT '{}',
                    error_message TEXT,
                    started_at DATETIME,
                    finished_at DATETIME,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL
                )
                """
            )
            conn.exec_driver_sql(
                """
                CREATE TABLE job_items (
                    id INTEGER PRIMARY KEY,
                    job_id INTEGER NOT NULL,
                    source_path VARCHAR NOT NULL,
                    output_path VARCHAR,
                    filename VARCHAR NOT NULL,
                    extension VARCHAR NOT NULL DEFAULT '',
                    media_type VARCHAR NOT NULL DEFAULT 'image',
                    status VARCHAR NOT NULL DEFAULT 'pending',
                    title VARCHAR NOT NULL DEFAULT '',
                    description VARCHAR NOT NULL DEFAULT '',
                    keywords_json TEXT NOT NULL DEFAULT '[]',
                    adobe_category_id VARCHAR NOT NULL DEFAULT '',
                    shutterstock_category VARCHAR NOT NULL DEFAULT '',
                    exif_status VARCHAR NOT NULL DEFAULT 'pending',
                    retry_count INTEGER NOT NULL DEFAULT 0,
                    error_code VARCHAR,
                    error_message TEXT,
                    started_at DATETIME,
                    finished_at DATETIME,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL
                )
                """
            )
        init_db(engine)
        with engine.connect() as conn:
            item_cols = {
                row[1] for row in conn.exec_driver_sql("PRAGMA table_info(job_items)").fetchall()
            }
        assert "platform_meta_json" in item_cols
        assert "size_bytes" in item_cols
    finally:
        reset_engine()
        reset_settings_cache()

    # 2) Full REST check for size_bytes, platform_meta merge/delete, and single/bulk asset delete
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        src_dir = tmp_path / "delete_src"
        out_dir = tmp_path / "delete_out"
        out_dir.mkdir(parents=True, exist_ok=True)
        img_a = _make_jpg(src_dir / "alpha.jpg", color=(10, 100, 100))
        img_b = _make_png(src_dir / "beta.png")
        img_c = _make_svg(src_dir / "gamma.svg")

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/chat/completions"):
                return httpx.Response(200, json=_chat_ok("Studio Composition"), request=request)
            return httpx.Response(404, json={"error": "unexpected"}, request=request)

        queue = get_queue_service()
        queue._transport = httpx.MockTransport(handler)

        async def fake_embed(file_path: Path, metadata: Any, **kwargs: Any) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc", args_count=4)

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed)
        monkeypatch.setattr(jobs_api, "embed_metadata", fake_embed)

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "api_keys_by_provider": {"OpenAI": ["sk-studio-511-key"]},
                    "auto_export_csv": True,
                    "csv_export_platforms": ["adobe_stock"],
                },
            )

            # Create job without running first -> size_bytes falls back to source_path
            staged = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(img_a), str(img_b), str(img_c)],
                    "output_dir": str(out_dir),
                    "auto_start": False,
                },
            )
            assert staged.status_code == 201
            staged_items = staged.json()["items"]
            assert len(staged_items) == 3
            for it in staged_items:
                expected_src_size = Path(it["source_path"]).stat().st_size
                assert it["size_bytes"] == expected_src_size
                assert it["platform_meta"] == {}

            # Run a completed job
            created = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(img_a), str(img_b), str(img_c)],
                    "output_dir": str(out_dir),
                    "auto_start": True,
                },
            )
            assert created.status_code == 201
            job_id = created.json()["job"]["id"]
            done_job = _wait_terminal(tc, job_id)
            assert done_job["status"] == "completed"
            assert done_job["completed_items"] == 3

            items_list = tc.get(f"/api/jobs/{job_id}/items").json()["items"]
            first_item, second_item, third_item = items_list

            # size_bytes uses output_path when present, and returns 0 when both output and source are missing
            assert first_item["output_path"]
            assert first_item["size_bytes"] == Path(first_item["output_path"]).stat().st_size

            with Session(get_engine()) as session:
                db_item = session.get(JobItem, third_item["id"])
                assert db_item is not None
                saved_out = db_item.output_path
                saved_src = db_item.source_path
                saved_size = db_item.size_bytes
                db_item.output_path = str(tmp_path / "missing_out.svg")
                db_item.source_path = str(tmp_path / "missing_src.svg")
                session.add(db_item)
                session.commit()
            # Persisted size_bytes avoids disk stat() even if source/output moved; legacy size_bytes=0 falls back to 0 when missing
            persisted_get = tc.get(f"/api/assets/{third_item['id']}")
            assert persisted_get.status_code == 200
            assert persisted_get.json()["size_bytes"] == saved_size
            with Session(get_engine()) as session:
                db_item = session.get(JobItem, third_item["id"])
                assert db_item is not None
                db_item.size_bytes = 0
                session.add(db_item)
                session.commit()
            missing_get = tc.get(f"/api/assets/{third_item['id']}")
            assert missing_get.status_code == 200
            assert missing_get.json()["size_bytes"] == 0
            with Session(get_engine()) as session:
                db_item = session.get(JobItem, third_item["id"])
                assert db_item is not None
                db_item.output_path = saved_out
                db_item.source_path = saved_src
                db_item.size_bytes = saved_size
                session.add(db_item)
                session.commit()

            # Verify platform_meta merge, key removal on null, and CSV dirtying
            patch_meta = tc.patch(
                f"/api/assets/{first_item['id']}",
                json={
                    "platform_meta": {
                        "country_123rf": "JP",
                        "tier_miricanvas": "Standard",
                        "editorial_shutterstock": "yes",
                    }
                },
            )
            assert patch_meta.status_code == 200
            assert patch_meta.json()["platform_meta"] == {
                "country_123rf": "JP",
                "tier_miricanvas": "Standard",
                "editorial_shutterstock": "yes",
            }
            patch_del_key = tc.patch(
                f"/api/assets/{first_item['id']}",
                json={"platform_meta": {"editorial_shutterstock": None}},
            )
            assert patch_del_key.status_code == 200
            assert patch_del_key.json()["platform_meta"] == {
                "country_123rf": "JP",
                "tier_miricanvas": "Standard",
            }
            exp_clean_before_as = tc.get(f"/api/exports/{job_id}").json()["files"]
            assert any(
                f["platform"] == "adobe_stock" and f["needs_reexport"] is False
                for f in exp_clean_before_as
            )

            patch_as = tc.patch(
                f"/api/assets/{first_item['id']}",
                json={"platform_meta": {"adobe_releases": "Model Release #99"}},
            )
            assert patch_as.status_code == 200
            exp_dirty = tc.get(f"/api/exports/{job_id}").json()["files"]
            assert any(
                f["platform"] == "adobe_stock" and f["needs_reexport"] is True for f in exp_dirty
            )

            # Re-export cleanly so needs_reexport resets to False, then test DELETE single item
            assert tc.post(f"/api/exports/{job_id}", json={"platforms": ["adobe_stock"]}).status_code == 200
            assert tc.delete("/api/assets/999999").status_code == 404

            out_path_first = Path(first_item["output_path"])
            src_path_first = Path(first_item["source_path"])
            del_one = tc.delete(f"/api/assets/{first_item['id']}")
            assert del_one.status_code == 200
            del_body = del_one.json()
            assert del_body["deleted"] is True
            assert del_body["item_id"] == first_item["id"]
            assert del_body["job"]["total_items"] == 2
            assert del_body["job"]["completed_items"] == 2
            # Disk files remain untouched
            assert out_path_first.is_file()
            assert src_path_first.is_file()
            assert tc.get(f"/api/assets/{first_item['id']}").status_code == 404
            # Deleting item marks exported CSVs as needing re-export
            exp_after_del = tc.get(f"/api/exports/{job_id}").json()["files"]
            assert any(
                f["platform"] == "adobe_stock" and f["needs_reexport"] is True
                for f in exp_after_del
            )

            # Empty bulk delete returns 400
            empty_bulk = tc.post("/api/assets/bulk-delete", json={"item_ids": []})
            assert empty_bulk.status_code == 400
            assert empty_bulk.headers.get("X-Error-Code") == "EMPTY_ITEM_IDS"

            # Bulk delete removes valid IDs, reports missing IDs, and preserves disk files
            out_path_second = Path(second_item["output_path"])
            bulk_resp = tc.post(
                "/api/assets/bulk-delete",
                json={"item_ids": [second_item["id"], third_item["id"], 888888, second_item["id"]]},
            )
            assert bulk_resp.status_code == 200
            bulk_data = bulk_resp.json()
            assert bulk_data["deleted_ids"] == [second_item["id"], third_item["id"]]
            assert bulk_data["missing_ids"] == [888888]
            assert bulk_data["deleted_count"] == 2
            assert bulk_data["updated_jobs"][0]["total_items"] == 0
            assert out_path_second.is_file()

            # Verify 409 guard when parent job is running/stopping
            active_job_id = staged.json()["job"]["id"]
            with Session(get_engine()) as session:
                running_job = session.get(Job, active_job_id)
                assert running_job is not None
                running_job.status = JobStatus.RUNNING
                session.add(running_job)
                session.commit()

            try:
                conflict_single = tc.delete(f"/api/assets/{staged_items[0]['id']}")
                assert conflict_single.status_code == 409
                assert conflict_single.headers.get("X-Error-Code") == "JOB_ACTIVE"

                conflict_bulk = tc.post(
                    "/api/assets/bulk-delete",
                    json={"item_ids": [staged_items[0]["id"], staged_items[1]["id"]]},
                )
                assert conflict_bulk.status_code == 409
                assert conflict_bulk.headers.get("X-Error-Code") == "JOB_ACTIVE"
            finally:
                with Session(get_engine()) as session:
                    running_job = session.get(Job, active_job_id)
                    if running_job is not None:
                        running_job.status = JobStatus.STOPPED
                        session.add(running_job)
                        session.commit()
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_export_output_csv_override_format_filtering_zero_skip_and_platform_meta(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        src_dir = tmp_path / "mixed_512_src"
        out_dir = tmp_path / "mixed_512_out"
        custom_csv_dir = tmp_path / "custom_csv_override"
        out_dir.mkdir(parents=True, exist_ok=True)
        img_png = _make_png(src_dir / "sticker.png")
        img_svg = _make_svg(src_dir / "emblem.svg")

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/chat/completions"):
                return httpx.Response(200, json=_chat_ok("Teal Graphic Asset"), request=request)
            return httpx.Response(404, json={"error": "unexpected"}, request=request)

        queue = get_queue_service()
        queue._transport = httpx.MockTransport(handler)

        async def fake_embed(file_path: Path, metadata: Any, **kwargs: Any) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.SKIPPED_UNSUPPORTED, profile="unsupported")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed)

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "api_keys_by_provider": {"OpenAI": ["sk-studio-512-key"]},
                    "auto_export_csv": True,
                    "csv_export_platforms": [
                        "adobe_stock",
                        "shutterstock",
                        "123rf",
                        "vecteezy",
                        "depositphotos",
                        "miricanvas",
                    ],
                },
            )

            created = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(img_png), str(img_svg)],
                    "output_dir": str(out_dir),
                    "auto_start": True,
                },
            )
            assert created.status_code == 201
            job_id = created.json()["job"]["id"]
            done_job = _wait_terminal(tc, job_id)
            assert done_job["status"] == "completed"
            assert done_job["completed_items"] == 2

            # Auto-export creates output_csv/ and skips 0-compatible platforms (shutterstock, 123rf)
            csv_dir = out_dir / DEFAULT_CSV_SUBDIR
            assert not (csv_dir / PLATFORM_FILENAMES["shutterstock"]).exists()
            assert not (csv_dir / PLATFORM_FILENAMES["123rf"]).exists()
            assert (csv_dir / PLATFORM_FILENAMES["adobe_stock"]).is_file()
            assert (csv_dir / PLATFORM_FILENAMES["vecteezy"]).is_file()
            assert (csv_dir / PLATFORM_FILENAMES["depositphotos"]).is_file()
            assert (csv_dir / PLATFORM_FILENAMES["miricanvas"]).is_file()

            # Depositphotos receives only sticker.png (emblem.svg excluded)
            with (csv_dir / PLATFORM_FILENAMES["depositphotos"]).open("r", encoding="utf-8", newline="") as fh:
                dp_rows = list(csv.reader(fh))
            assert [r[0] for r in dp_rows[1:]] == ["sticker.png"]

            # GET /api/exports/{job_id} reports compatible_count, total_completed, and output_csv dir
            exp_status = tc.get(f"/api/exports/{job_id}")
            assert exp_status.status_code == 200
            status_body = exp_status.json()
            assert status_body["output_dir"] == str(csv_dir)
            by_plat = {entry["platform"]: entry for entry in status_body["files"]}
            assert by_plat["shutterstock"]["exists"] is False
            assert by_plat["shutterstock"]["compatible_count"] == 0
            assert by_plat["shutterstock"]["total_completed"] == 2
            assert by_plat["123rf"]["compatible_count"] == 0
            assert by_plat["depositphotos"]["compatible_count"] == 1
            assert by_plat["adobe_stock"]["compatible_count"] == 2

            # Patch platform_meta on sticker.png -> marks output_csv files dirty
            items = tc.get(f"/api/jobs/{job_id}/items").json()["items"]
            png_item = next(it for it in items if it["filename"] == "sticker.png")
            patch_meta = tc.patch(
                f"/api/assets/{png_item['id']}",
                json={
                    "platform_meta": {
                        "adobe_releases": "Model Release 42",
                        "depositphotos_nudity": "yes",
                        "depositphotos_editorial": "yes",
                        "vecteezy_license": "free",
                        "miricanvas_tier": "Standard",
                        "miricanvas_content_type": "Photo (cut-out)",
                    }
                },
            )
            assert patch_meta.status_code == 200
            dirty_status = tc.get(f"/api/exports/{job_id}").json()
            dirty_by_plat = {entry["platform"]: entry for entry in dirty_status["files"]}
            assert dirty_by_plat["depositphotos"]["needs_reexport"] is True

            # POST /api/exports/{job_id} with explicit override directory writes directly without double-nesting
            custom_exp = tc.post(
                f"/api/exports/{job_id}",
                json={
                    "output_dir": str(custom_csv_dir),
                    "platforms": ["shutterstock", "adobe_stock", "vecteezy", "depositphotos", "miricanvas"],
                },
            )
            assert custom_exp.status_code == 200
            exp_body = custom_exp.json()
            assert exp_body["ok"] is True
            assert exp_body["output_dir"] == str(custom_csv_dir)
            assert exp_body["outcomes"]["shutterstock"]["skipped"] is True
            assert exp_body["outcomes"]["shutterstock"]["row_count"] == 0
            assert not (custom_csv_dir / PLATFORM_FILENAMES["shutterstock"]).exists()
            assert not (custom_csv_dir / DEFAULT_CSV_SUBDIR).exists()

            with (custom_csv_dir / PLATFORM_FILENAMES["adobe_stock"]).open("r", encoding="utf-8", newline="") as fh:
                as_rows = list(csv.reader(fh))
            assert any(r[0] == "sticker.png" and r[4] == "Model Release 42" for r in as_rows[1:])

            with (custom_csv_dir / PLATFORM_FILENAMES["vecteezy"]).open("r", encoding="utf-8", newline="") as fh:
                vz_rows = list(csv.reader(fh))
            assert vz_rows[0] == ["Filename", "Title", "Description", "Keywords", "License", "Id"]
            assert any(r[0] == "sticker.png" and r[4:] == ["free", ""] for r in vz_rows[1:])

            with (custom_csv_dir / PLATFORM_FILENAMES["depositphotos"]).open("r", encoding="utf-8", newline="") as fh:
                dp_custom_rows = list(csv.reader(fh))
            assert dp_custom_rows[1] == ["sticker.png", dp_custom_rows[1][1], dp_custom_rows[1][2], "yes", "yes"]

            with (custom_csv_dir / PLATFORM_FILENAMES["miricanvas"]).open("r", encoding="utf-8", newline="") as fh:
                mc_rows = list(csv.reader(fh))
            assert any(r[0] == "sticker" and r[1] == "" and r[4:] == ["Standard", "Photo (cut-out)"] for r in mc_rows[1:])

            # GET /api/exports/{job_id}?output_dir=<custom> inspects override dir cleanly
            custom_status = tc.get(f"/api/exports/{job_id}", params={"output_dir": str(custom_csv_dir)})
            assert custom_status.status_code == 200
            assert custom_status.json()["output_dir"] == str(custom_csv_dir)
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_ws_streams_granular_pipeline_steps_and_size_bytes(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        src_dir = tmp_path / "ws_steps_src"
        out_dir = tmp_path / "ws_steps_out"
        out_dir.mkdir(parents=True, exist_ok=True)
        img_jpg = _make_jpg(src_dir / "alpine.jpg", color=(25, 160, 145))

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/chat/completions"):
                return httpx.Response(200, json=_chat_ok("Alpine Summit"), request=request)
            return httpx.Response(404, json={"error": "unexpected"}, request=request)

        queue = get_queue_service()
        queue._transport = httpx.MockTransport(handler)

        async def fake_embed(file_path: Path, metadata: Any, **kwargs: Any) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc", args_count=4)

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed)

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "api_keys_by_provider": {"OpenAI": ["sk-studio-516-ws"]},
                    "auto_export_csv": False,
                },
            )

            with tc.websocket_connect("/ws/jobs") as ws:
                hello = ws.receive_json()
                assert hello["type"] == "connected"

                created = tc.post(
                    "/api/jobs",
                    json={
                        "source_paths": [str(img_jpg)],
                        "output_dir": str(out_dir),
                        "auto_start": True,
                    },
                )
                assert created.status_code == 201
                job_id = created.json()["job"]["id"]

                item_updates: list[dict[str, Any]] = []
                while True:
                    evt = ws.receive_json()
                    if evt.get("type") == "item_update" and evt.get("job_id") == job_id:
                        item_updates.append(evt)
                    if evt.get("type") == "job_finished" and evt.get("job_id") == job_id:
                        break

                running_steps = [
                    evt.get("pipeline_step")
                    for evt in item_updates
                    if evt.get("status") == "running" and evt.get("pipeline_step")
                ]
                assert running_steps == [
                    "prepare_media",
                    "ai_completion",
                    "sanitize",
                    "copy_output",
                    "embed_exif",
                ]

                terminal_updates = [
                    evt for evt in item_updates if evt.get("status") == "completed"
                ]
                assert len(terminal_updates) >= 1
                last_terminal = terminal_updates[-1]
                assert last_terminal.get("pipeline_step") is None
                assert last_terminal.get("output_path")

                rest_items = tc.get(f"/api/jobs/{job_id}/items").json()["items"]
                assert len(rest_items) == 1
                assert rest_items[0]["size_bytes"] == Path(rest_items[0]["output_path"]).stat().st_size
                assert rest_items[0]["size_bytes"] > 0
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_api_custom_bounds_override_and_reembed_format_mismatch_diagnostic(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        src_dir = tmp_path / "api_517_src"
        out_dir = tmp_path / "api_517_out"
        out_dir.mkdir(parents=True, exist_ok=True)
        # Disguised WebP file renamed to .jpg triggers magic-byte mismatch detection on real embed_metadata
        fake_jpg = src_dir / "disguised.jpg"
        fake_jpg.parent.mkdir(parents=True, exist_ok=True)
        fake_jpg.write_bytes(b"RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00")
        real_jpg = _make_jpg(src_dir / "valid.jpg", color=(15, 130, 120))

        seen_prompts: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/chat/completions"):
                body = json.loads(request.content.decode("utf-8"))
                user_msg = body["messages"][1]["content"]
                text = " ".join(p.get("text", "") for p in user_msg if isinstance(p, dict))
                seen_prompts.append(text)
                return httpx.Response(200, json=_chat_ok("Studio Custom Bounds Verification"), request=request)
            return httpx.Response(404, json={"error": "unexpected"}, request=request)

        queue = get_queue_service()
        queue._transport = httpx.MockTransport(handler)

        async def fake_pipeline_embed(file_path: Path, metadata: Any, **kwargs: Any) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc", args_count=4)

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_pipeline_embed)

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "api_keys_by_provider": {"OpenAI": ["sk-studio-517-api"]},
                    "priority": "Custom",
                    "custom_title_min": 6,
                    "custom_title_max": 180,
                    "custom_desc_min": 6,
                    "custom_desc_max": 180,
                    "auto_export_csv": False,
                },
            )

            created = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(real_jpg)],
                    "output_dir": str(out_dir),
                    "auto_start": True,
                    "settings_override": {
                        "priority": "Custom",
                        "title_min_words": 7,
                        "title_max_chars": 92,
                        "desc_min_words": 10,
                        "desc_max_chars": 144,
                    },
                },
            )
            assert created.status_code == 201
            job_id = created.json()["job"]["id"]
            done_job = _wait_terminal(tc, job_id)
            assert done_job["status"] == "completed"
            assert any("minimum 7 words, maximum 92 characters" in p for p in seen_prompts)
            assert any("minimum 10 words, maximum 144 characters" in p for p in seen_prompts)

            with Session(get_engine()) as session:
                job_row = session.get(Job, job_id)
                assert job_row is not None
                snapshot = json.loads(job_row.settings_snapshot_json)
                assert snapshot["custom_title_min"] == 7
                assert snapshot["custom_title_max"] == 92
                assert snapshot["custom_desc_min"] == 10
                assert snapshot["custom_desc_max"] == 144

            # Point item output_path to disguised WebP .jpg and call real POST /api/assets/{id}/re-embed
            items = tc.get(f"/api/jobs/{job_id}/items").json()["items"]
            item_id = items[0]["id"]
            with Session(get_engine()) as session:
                db_item = session.get(JobItem, item_id)
                assert db_item is not None
                db_item.output_path = str(fake_jpg)
                session.add(db_item)
                session.commit()

            reembed_resp = tc.post(f"/api/assets/{item_id}/re-embed")
            assert reembed_resp.status_code == 200
            reembed_body = reembed_resp.json()
            assert reembed_body["exif_ok"] is False
            assert reembed_body["exif_status"] == "exif_failed"
            assert "Format mismatch" in (reembed_body["error"] or "")
            assert "WebP" in (reembed_body["error"] or "")
            assert reembed_body["item"]["error_code"] == "exif_failed"
            assert "Format mismatch" in (reembed_body["item"]["error_message"] or "")
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_ws_auto_csv_zero_platform_warning_and_auto_export_event_refresh(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        src_dir = tmp_path / "ws_522_src"
        out_dir_zero = tmp_path / "ws_522_out_zero"
        out_dir_exp = tmp_path / "ws_522_out_exp"
        out_dir_zero.mkdir(parents=True, exist_ok=True)
        out_dir_exp.mkdir(parents=True, exist_ok=True)
        img_jpg = _make_jpg(src_dir / "sample.jpg", color=(20, 130, 120))

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/chat/completions"):
                return httpx.Response(200, json=_chat_ok("Studio Export Verification"), request=request)
            return httpx.Response(404, json={"error": "unexpected"}, request=request)

        queue = get_queue_service()
        queue._transport = httpx.MockTransport(handler)

        async def fake_embed(file_path: Path, metadata: Any, **kwargs: Any) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc", args_count=4)

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed)

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            # Case A: Auto-export enabled with 0 platforms emits WARNING log & skipped csv_export WS event
            tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "api_keys_by_provider": {"OpenAI": ["sk-studio-522-ws"]},
                    "auto_export_csv": True,
                    "csv_export_platforms": [],
                },
            )

            with tc.websocket_connect("/ws/jobs") as ws:
                hello = ws.receive_json()
                assert hello["type"] == "connected"

                created_zero = tc.post(
                    "/api/jobs",
                    json={
                        "source_paths": [str(img_jpg)],
                        "output_dir": str(out_dir_zero),
                        "auto_start": True,
                    },
                )
                assert created_zero.status_code == 201
                job_id_zero = created_zero.json()["job"]["id"]
                job_uid_zero = created_zero.json()["job"]["job_uid"]

                events_zero: list[dict[str, Any]] = []
                while True:
                    evt = ws.receive_json()
                    if evt.get("job_id") in (job_id_zero, job_uid_zero):
                        events_zero.append(evt)
                    if evt.get("type") == "job_finished" and evt.get("job_id") == job_id_zero:
                        break

                warn_logs = [
                    e
                    for e in events_zero
                    if e.get("type") == "log"
                    and e.get("level") == "WARNING"
                    and "0 platforms" in str(e.get("message", ""))
                ]
                assert len(warn_logs) >= 1

                csv_skip_evts = [
                    e
                    for e in events_zero
                    if e.get("type") == "csv_export" and e.get("job_id") == job_id_zero
                ]
                assert len(csv_skip_evts) == 1
                assert csv_skip_evts[0]["skipped"] is True
                assert csv_skip_evts[0]["reason"] == "NO_PLATFORMS_SELECTED"
                assert csv_skip_evts[0]["exported_files"] == {}

            # Case B: Auto-export enabled with Adobe Stock + 123RF emits csv_export WS event & preserves extensions on disk
            tc.put(
                "/api/settings",
                json={"csv_export_platforms": ["adobe_stock", "123rf"]},
            )

            with tc.websocket_connect("/ws/jobs") as ws:
                hello = ws.receive_json()
                assert hello["type"] == "connected"

                created_exp = tc.post(
                    "/api/jobs",
                    json={
                        "source_paths": [str(img_jpg)],
                        "output_dir": str(out_dir_exp),
                        "auto_start": True,
                    },
                )
                assert created_exp.status_code == 201
                job_id_exp = created_exp.json()["job"]["id"]

                events_exp: list[dict[str, Any]] = []
                while True:
                    evt = ws.receive_json()
                    if evt.get("job_id") == job_id_exp:
                        events_exp.append(evt)
                    if evt.get("type") == "job_finished" and evt.get("job_id") == job_id_exp:
                        break

                csv_ok_evts = [e for e in events_exp if e.get("type") == "csv_export"]
                assert len(csv_ok_evts) == 1
                assert csv_ok_evts[0]["ok"] is True
                assert "adobe_stock" in csv_ok_evts[0]["exported_files"]
                assert "123rf" in csv_ok_evts[0]["exported_files"]

            exp_status = tc.get(f"/api/exports/{job_id_exp}")
            assert exp_status.status_code == 200
            by_plat = {entry["platform"]: entry for entry in exp_status.json()["files"]}
            assert by_plat["adobe_stock"]["exists"] is True
            assert by_plat["adobe_stock"]["needs_reexport"] is False
            assert by_plat["123rf"]["exists"] is True
            assert by_plat["123rf"]["needs_reexport"] is False

            rf_csv = out_dir_exp / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["123rf"]
            assert rf_csv.is_file()
            with rf_csv.open("r", encoding="utf-8", newline="") as fh:
                rf_rows = list(csv.reader(fh))
            assert rf_rows[0] == ["oldfilename", "123rf_filename", "description", "keywords", "country"]
            assert rf_rows[1][0] == "sample.jpg"
            assert rf_rows[1][1] == ""
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_api_reveal_keys_and_unfiltered_daily_disk_logs(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        with TestClient(app) as unauth_tc:
            unauth = unauth_tc.post("/api/settings/reveal-keys", json={"provider": "Gemini"})
            assert unauth.status_code == 401

        gemini_secret = "AIzaSyRevealTestKey987654321"
        openai_secret = "sk-openai-other-key-111111"

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            put_res = tc.put(
                "/api/settings",
                json={
                    "api_keys_by_provider": {
                        "Gemini": [gemini_secret],
                        "OpenAI": [openai_secret],
                    }
                },
            )
            assert put_res.status_code == 200

            get_res = tc.get("/api/settings")
            assert get_res.status_code == 200
            get_body = get_res.json()
            assert get_body["api_keys_by_provider"]["Gemini"] != [gemini_secret]
            assert gemini_secret not in json.dumps(get_body)

            reveal_res = tc.post("/api/settings/reveal-keys", json={"provider": "Gemini"})
            assert reveal_res.status_code == 200
            assert "no-store" in reveal_res.headers.get("cache-control", "").lower()
            reveal_body = reveal_res.json()
            assert reveal_body["provider"] == "Gemini"
            assert reveal_body["api_keys"] == [gemini_secret]
            assert reveal_body["count"] == 1
            assert openai_secret not in json.dumps(reveal_body)

            emit_system_log("Info heartbeat", level="INFO")
            emit_system_log("Warning rate limit", level="WARNING")
            emit_system_log(f"Error token {gemini_secret} failed", level="ERROR")

            logs_dir = get_settings().logs_dir
            sys_logs = list(logs_dir.rglob("system.log"))
            assert len(sys_logs) == 1
            sys_text = sys_logs[0].read_text(encoding="utf-8")
            assert "[INFO] Info heartbeat" in sys_text
            assert "[WARNING] Warning rate limit" in sys_text
            assert "[ERROR] Error token" in sys_text

            for log_file in logs_dir.rglob("*.log"):
                content = log_file.read_text(encoding="utf-8")
                assert gemini_secret not in content
                assert openai_secret not in content
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_addendum7_bulk_patch_bulk_reembed_large_limit_and_workers_100(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        out_dir = tmp_path / "bulk_out"
        out_dir.mkdir(parents=True, exist_ok=True)

        with TestClient(app, headers={"X-Bridge-Token": "studio-56-bridge-token"}) as tc:
            # 1. workers=100 is accepted while >100 fails schema validation
            put_100 = tc.put("/api/settings", json={"workers": 100})
            assert put_100.status_code == 200
            assert put_100.json()["settings"]["workers"] == 100

            put_101 = tc.put("/api/settings", json={"workers": 101})
            assert put_101.status_code == 422

            # 2. Seed >200 JobItems and verify limit=5000 returns all rows
            with Session(get_engine()) as session:
                job = Job(
                    job_uid="job-addendum7-bulk",
                    label="Bulk Test Job",
                    input_dir=str(tmp_path / "in_bulk"),
                    output_dir=str(out_dir),
                    provider="OpenAI",
                    model="test-vision-model",
                    status=JobStatus.COMPLETED,
                    total_items=205,
                    completed_items=205,
                    csv_export_state_json=json.dumps(
                        {
                            "adobe_stock": {
                                "exported_at": "2026-12-01T12:00:00Z",
                                "needs_reexport": False,
                            }
                        }
                    ),
                )
                session.add(job)
                session.commit()
                session.refresh(job)
                assert job.id is not None
                job_id = int(job.id)

                created_ids: list[int] = []
                for idx in range(205):
                    is_vid = idx == 1
                    fname = f"clip_{idx}.mp4" if is_vid else f"photo_{idx}.jpg"
                    out_file = out_dir / fname
                    if idx in (0, 1):
                        if is_vid:
                            out_file.write_bytes(b"fake-mp4")
                        else:
                            _make_jpg(out_file)
                    item = JobItem(
                        job_id=job_id,
                        source_path=str(tmp_path / "in_bulk" / fname),
                        output_path=str(out_file),
                        filename=fname,
                        media_type="video" if is_vid else "image",
                        status=ItemStatus.COMPLETED,
                        title=f"Title {idx}",
                        description=f"Original desc {idx}",
                        keywords_json=json.dumps(["common", f"item{idx}", "remove_me"]),
                        adobe_category_id="8",
                        shutterstock_category="Technology",
                        platform_meta_json=json.dumps({"miricanvas_content_type": "photo", "existing_flag": "yes"}),
                        exif_status="exif_ok",
                    )
                    session.add(item)
                    session.flush()
                    assert item.id is not None
                    created_ids.append(item.id)
                session.commit()

            items_5k = tc.get(f"/api/jobs/{job_id}/items?limit=5000")
            assert items_5k.status_code == 200
            assert items_5k.headers.get("x-total-count") == "205"
            assert len(items_5k.json()["items"]) == 205

            assets_5k = tc.get("/api/assets?limit=5000")
            assert assets_5k.status_code == 200
            assert len(assets_5k.json()["items"]) == 205

            # 3. Bulk patch validation + partial updates + pristine None preservation
            empty_patch = tc.post("/api/assets/bulk-patch", json={"item_ids": [], "patch": {"title": "X"}})
            assert empty_patch.status_code == 400
            assert empty_patch.headers.get("x-error-code") == "EMPTY_ITEM_IDS"

            target_ids = [created_ids[0], created_ids[1], 999999]
            clear_event_history()
            patch_res = tc.post(
                "/api/assets/bulk-patch",
                json={
                    "item_ids": target_ids,
                    "patch": {
                        "description": "Unified batch description",
                        "remove_keywords": ["REMOVE_ME"],
                        "add_keywords": ["fresh tag", "studio"],
                        "platform_meta": {"miricanvas_content_type": "illustration", "drop_me": None},
                    },
                },
            )
            assert patch_res.status_code == 200
            patch_body = patch_res.json()
            assert patch_body["updated_ids"] == [created_ids[0], created_ids[1]]
            assert patch_body["missing_ids"] == [999999]
            assert patch_body["updated_count"] == 2

            # Pristine title remained distinct across items while description & keywords updated
            by_id = {it["id"]: it for it in patch_body["items"]}
            assert by_id[created_ids[0]]["title"] == "Title 0"
            assert by_id[created_ids[1]]["title"] == "Title 1"
            assert by_id[created_ids[0]]["description"] == "Unified batch description"
            assert "remove_me" not in by_id[created_ids[0]]["keywords"]
            assert "fresh tag" in by_id[created_ids[0]]["keywords"]
            assert by_id[created_ids[0]]["platform_meta"] == {
                "miricanvas_content_type": "illustration",
                "existing_flag": "yes",
            }
            with Session(get_engine()) as session:
                refreshed_job = session.get(Job, job_id)
                assert refreshed_job is not None
                state_map = json.loads(refreshed_job.csv_export_state_json)
                assert state_map["adobe_stock"]["needs_reexport"] is True

            ws_updates = [evt for evt in get_recent_events("jobs") if evt.get("type") == "item_update"]
            assert {evt["item_id"] for evt in ws_updates} >= {created_ids[0], created_ids[1]}

            # 4. Bulk EXIF re-embed reuses one ExifToolWorker and closes it cleanly
            worker_instances: list[Any] = []
            seen_workers: list[Any] = []

            class FakeWorker:
                def __init__(self, exiftool_path: str | None = None) -> None:
                    self.exiftool_path = exiftool_path
                    self.closed = False
                    worker_instances.append(self)

                async def close(self) -> None:
                    self.closed = True

            async def fake_bulk_embed(file_path: Path | str, _meta, **kwargs) -> ExifWriteResult:
                seen_workers.append(kwargs.get("worker"))
                if Path(file_path).suffix == ".mp4":
                    return ExifWriteResult(ok=True, status=ExifStatus.SKIPPED_UNSUPPORTED, profile="video_stub")
                return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

            monkeypatch.setattr(jobs_api, "get_tool_path", lambda t: "C:/tools/exiftool.exe" if t == "exiftool" else None)
            monkeypatch.setattr(jobs_api, "ExifToolWorker", FakeWorker)
            monkeypatch.setattr(jobs_api, "embed_metadata", fake_bulk_embed)

            clear_event_history()
            reembed_res = tc.post(
                "/api/assets/bulk-reembed-exif",
                json={"item_ids": [created_ids[0], created_ids[1], created_ids[2], 888888]},
            )
            assert reembed_res.status_code == 200
            re_body = reembed_res.json()
            assert re_body["total"] == 3
            assert re_body["embedded"] == 1
            assert re_body["skipped"] == 1
            assert re_body["failed"] == 1
            assert re_body["missing_ids"] == [888888]
            assert len(worker_instances) == 1
            assert worker_instances[0].closed is True
            assert len(seen_workers) == 2
            assert all(w is worker_instances[0] for w in seen_workers)

            bulk_logs = [
                evt
                for evt in get_recent_events("jobs")
                if evt.get("type") == "log" and evt.get("db_job_id") == job_id
            ]
            assert any("Bulk EXIF re-embed finished" in str(evt.get("message", "")) for evt in bulk_logs)

            # 5. Active job blocks bulk-patch & bulk-reembed with 409 JOB_ACTIVE
            with Session(get_engine()) as session:
                active_job = session.get(Job, job_id)
                assert active_job is not None
                active_job.status = JobStatus.RUNNING
                session.add(active_job)
                session.commit()

            blocked_patch = tc.post(
                "/api/assets/bulk-patch",
                json={"item_ids": [created_ids[0]], "patch": {"title": "Blocked"}},
            )
            assert blocked_patch.status_code == 409
            assert blocked_patch.headers.get("x-error-code") == "JOB_ACTIVE"

            blocked_reembed = tc.post(
                "/api/assets/bulk-reembed-exif",
                json={"item_ids": [created_ids[0]]},
            )
            assert blocked_reembed.status_code == 409
            assert blocked_reembed.headers.get("x-error-code") == "JOB_ACTIVE"
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_addendum8_editorial_preflight_date_validation_and_export_log_db_job_id(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        in_dir = tmp_path / "editorial_api_in"
        out_dir = tmp_path / "editorial_api_out"
        img_a = _make_jpg(in_dir / "street.jpg")

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            bad_date = tc.put(
                "/api/settings",
                json={"editorial_content": True, "editorial_date": "12/01/2026"},
            )
            assert bad_date.status_code == 422

            ok_settings = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "api_keys_by_provider": {"OpenAI": ["sk-editorial-api-test"]},
                    "editorial_content": True,
                    "editorial_location": "   ",
                    "editorial_date": "2026-12-01",
                },
            )
            assert ok_settings.status_code == 200
            saved = ok_settings.json()["settings"]
            assert saved["editorial_content"] is True
            assert saved["editorial_location"] == ""
            assert saved["editorial_date"] == "2026-12-01"

            blocked = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(img_a)],
                    "output_dir": str(out_dir),
                    "auto_start": True,
                },
            )
            assert blocked.status_code == 400
            assert blocked.headers.get("x-error-code") == "EDITORIAL_METADATA_REQUIRED"

            created = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(img_a)],
                    "output_dir": str(out_dir),
                    "auto_start": False,
                },
            )
            assert created.status_code == 201
            job_id = created.json()["job"]["id"]
            item_id = created.json()["items"][0]["id"]

            with Session(get_engine()) as session:
                item = session.get(JobItem, item_id)
                assert item is not None
                item.status = ItemStatus.COMPLETED
                item.title = "Downtown Rail Terminal"
                item.description = "Evening commuters passing main ticket gate."
                item.keywords_json = json.dumps(["commuters", "rail", "downtown"])
                item.shutterstock_category = "Arts"
                item.platform_meta_json = json.dumps(
                    {
                        "shutterstock_editorial": "yes",
                        "shutterstock_editorial_location": "Jakarta, Indonesia",
                        "shutterstock_editorial_date": "2026-12-01",
                    }
                )
                session.add(item)
                session.commit()

            clear_event_history()
            export_res = tc.post(
                f"/api/exports/{job_id}",
                json={"platforms": ["shutterstock"]},
            )
            assert export_res.status_code == 200
            assert export_res.json()["ok"] is True

        export_logs = [
            evt
            for evt in get_recent_events("jobs")
            if evt.get("type") == "log" and evt.get("db_job_id") == job_id
        ]
        assert any("Exported CSVs for job #" in str(evt.get("message", "")) for evt in export_logs)
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_addendum9_targeted_per_platform_csv_dirty_tracking_and_vecteezy_id(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        in_dir = tmp_path / "targeted_in"
        out_dir = tmp_path / "targeted_out"
        in_dir.mkdir(parents=True, exist_ok=True)
        out_dir.mkdir(parents=True, exist_ok=True)

        jpg_file = _make_jpg(in_dir / "photo.jpg")
        png_file = in_dir / "badge.png"
        Image.new("RGBA", (32, 32), color=(7, 145, 131, 255)).save(png_file, format="PNG")
        svg_file = in_dir / "icon.svg"
        svg_file.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32"/></svg>',
            encoding="utf-8",
        )

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            tc.put("/api/settings", json={"country_123rf": "ID"})

            with Session(get_engine()) as session:
                job = Job(
                    job_uid="job-targeted-dirty-533",
                    label="Targeted Dirty Job",
                    input_dir=str(in_dir),
                    output_dir=str(out_dir),
                    status=JobStatus.COMPLETED,
                    total_items=3,
                    completed_items=3,
                )
                session.add(job)
                session.commit()
                session.refresh(job)
                assert job.id is not None
                job_id = int(job.id)

                items_seed = [
                    JobItem(
                        job_id=job_id,
                        source_path=str(jpg_file),
                        output_path=str(out_dir / "photo.jpg"),
                        filename="photo.jpg",
                        extension=".jpg",
                        media_type="image",
                        status=ItemStatus.COMPLETED,
                        title="Photo Title.",
                        description="Photo description body.",
                        keywords_json=json.dumps(["photo", "scene"]),
                        adobe_category_id="11",
                        shutterstock_category="Nature",
                        platform_meta_json=json.dumps({}),
                    ),
                    JobItem(
                        job_id=job_id,
                        source_path=str(png_file),
                        output_path=str(out_dir / "badge.png"),
                        filename="badge.png",
                        extension=".png",
                        media_type="image",
                        status=ItemStatus.COMPLETED,
                        title="Badge Title.",
                        description="Badge description body.",
                        keywords_json=json.dumps(["badge", "ui"]),
                        adobe_category_id="8",
                        shutterstock_category="Abstract",
                        platform_meta_json=json.dumps({}),
                    ),
                    JobItem(
                        job_id=job_id,
                        source_path=str(svg_file),
                        output_path=str(out_dir / "icon.svg"),
                        filename="icon.svg",
                        extension=".svg",
                        media_type="vector",
                        status=ItemStatus.COMPLETED,
                        title="Vector Icon.",
                        description="Vector description body.",
                        keywords_json=json.dumps(["icon", "minimal"]),
                        adobe_category_id="8",
                        shutterstock_category="Abstract",
                        platform_meta_json=json.dumps({}),
                    ),
                ]
                for it in items_seed:
                    Path(it.output_path).write_bytes(Path(it.source_path).read_bytes())
                    session.add(it)
                session.commit()

            # Export all 6 platforms cleanly first
            exp_res = tc.post(f"/api/exports/{job_id}", json={})
            assert exp_res.status_code == 200
            assert exp_res.json()["ok"] is True

            vz_disk = out_dir / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["vecteezy"]
            with vz_disk.open("r", encoding="utf-8", newline="") as fh:
                vz_rows = list(csv.reader(fh))
            assert vz_rows[0] == ["Filename", "Title", "Description", "Keywords", "License", "Id"]
            assert all(len(row) == 6 and row[5] == "" for row in vz_rows[1:])

            def dirty_set() -> set[str]:
                files = tc.get(f"/api/exports/{job_id}").json()["files"]
                return {f["platform"] for f in files if f["needs_reexport"]}

            def reexport_all() -> None:
                res = tc.post(f"/api/exports/{job_id}", json={})
                assert res.status_code == 200
                assert dirty_set() == set()

            assert dirty_set() == set()

            job_items = tc.get(f"/api/jobs/{job_id}/items").json()["items"]
            jpg_item = next(it for it in job_items if it["filename"] == "photo.jpg")
            png_item = next(it for it in job_items if it["filename"] == "badge.png")
            svg_item = next(it for it in job_items if it["filename"] == "icon.svg")

            # 1. Full modal-style no-op payload with defaults -> zero dirty platforms
            noop_res = tc.patch(
                f"/api/assets/{jpg_item['id']}",
                json={
                    "title": "Photo Title.",
                    "description": "Photo description body.",
                    "keywords": ["photo", "scene"],
                    "adobe_category_id": "11",
                    "shutterstock_category": "Nature",
                    "platform_meta": {
                        "adobe_releases": "",
                        "shutterstock_editorial": "no",
                        "shutterstock_editorial_location": "",
                        "shutterstock_editorial_date": "",
                        "shutterstock_mature": "no",
                        "shutterstock_illustration": "no",
                        "country_123rf": "ID",
                        "vecteezy_license": "pro",
                        "depositphotos_nudity": "no",
                        "depositphotos_editorial": "no",
                        "miricanvas_tier": "Premium",
                        "miricanvas_content_type": "Photo",
                    },
                },
            )
            assert noop_res.status_code == 200
            assert dirty_set() == set()

            # 2. Full modal payload changing ONLY miricanvas_tier -> ONLY miricanvas marked dirty
            tier_res = tc.patch(
                f"/api/assets/{jpg_item['id']}",
                json={
                    "title": "Photo Title.",
                    "description": "Photo description body.",
                    "keywords": ["photo", "scene"],
                    "adobe_category_id": "11",
                    "shutterstock_category": "Nature",
                    "platform_meta": {
                        "adobe_releases": "",
                        "shutterstock_editorial": "no",
                        "shutterstock_editorial_location": "",
                        "shutterstock_editorial_date": "",
                        "shutterstock_mature": "no",
                        "shutterstock_illustration": "no",
                        "country_123rf": "ID",
                        "vecteezy_license": "pro",
                        "depositphotos_nudity": "no",
                        "depositphotos_editorial": "no",
                        "miricanvas_tier": "Standard",
                        "miricanvas_content_type": "Photo",
                    },
                },
            )
            assert tier_res.status_code == 200
            assert dirty_set() == {"miricanvas"}
            reexport_all()

            # 3. Title edit -> adobe_stock, vecteezy, miricanvas ONLY
            assert (
                tc.patch(f"/api/assets/{jpg_item['id']}", json={"title": "Fresh Photo Title"}).status_code
                == 200
            )
            assert dirty_set() == {"adobe_stock", "vecteezy", "miricanvas"}
            reexport_all()

            # 4. Description edit -> shutterstock, 123rf, vecteezy, depositphotos ONLY
            assert (
                tc.patch(
                    f"/api/assets/{jpg_item['id']}",
                    json={"description": "Updated street description."},
                ).status_code
                == 200
            )
            assert dirty_set() == {"shutterstock", "123rf", "vecteezy", "depositphotos"}
            reexport_all()

            # 5. Keywords edit on .png -> only platforms supporting .png
            assert (
                tc.patch(
                    f"/api/assets/{png_item['id']}",
                    json={"keywords": ["badge", "ui", "button"]},
                ).status_code
                == 200
            )
            assert dirty_set() == {"adobe_stock", "vecteezy", "depositphotos", "miricanvas"}
            reexport_all()

            # 6. Unknown platform_meta key fallback -> all compatible exported platforms for .png
            assert (
                tc.patch(
                    f"/api/assets/{png_item['id']}",
                    json={"platform_meta": {"mystery_flag": "enabled"}},
                ).status_code
                == 200
            )
            assert dirty_set() == {"adobe_stock", "vecteezy", "depositphotos", "miricanvas"}
            reexport_all()

            # 7. Bulk patch editing shutterstock_editorial across .jpg + .svg -> shutterstock ONLY
            bulk_ss = tc.post(
                "/api/assets/bulk-patch",
                json={
                    "item_ids": [jpg_item["id"], svg_item["id"]],
                    "patch": {
                        "platform_meta": {
                            "shutterstock_editorial": "yes",
                            "shutterstock_editorial_location": "Jakarta, Indonesia",
                            "shutterstock_editorial_date": "2026-12-02",
                        }
                    },
                },
            )
            assert bulk_ss.status_code == 200
            assert dirty_set() == {"shutterstock"}
            reexport_all()

            # 8. Single delete of .png -> only platforms whose CSV included .png
            assert tc.delete(f"/api/assets/{png_item['id']}").status_code == 200
            assert dirty_set() == {"adobe_stock", "vecteezy", "depositphotos", "miricanvas"}
            reexport_all()

            # 9. Bulk delete of .svg -> only platforms whose CSV included .svg (adobe_stock & miricanvas)
            assert (
                tc.post("/api/assets/bulk-delete", json={"item_ids": [svg_item["id"]]}).status_code
                == 200
            )
            assert dirty_set() == {"adobe_stock", "miricanvas"}
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_addendum10_persistent_job_logs_api_disk_fallback_cascade_and_thumb_seeding(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from datetime import datetime

    from sqlmodel import select

    from app.services import pipeline_service

    data_dir = _isolated_studio_env(monkeypatch, tmp_path)
    src_dir = tmp_path / "src_536"
    out_dir = tmp_path / "out_536"
    img_path = _make_jpg(src_dir / "studio_asset.jpg", color=(15, 160, 145))

    async def fake_embed(dest_path: Path, *_args, **_kwargs) -> ExifWriteResult:
        # Simulate ExifTool appending bytes so destination mtime/size differ from source_path.
        with dest_path.open("ab") as fh:
            fh.write(b"\x00EXIF_TAG_BYTES")
        return ExifWriteResult(
            ok=True,
            status=ExifStatus.OK,
            profile="xmp_iptc",
            args_count=6,
        )

    monkeypatch.setattr(pipeline_service, "embed_metadata", fake_embed)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/chat/completions"):
            return httpx.Response(200, json=_chat_ok("Persistent Studio Log Asset"))
        raise AssertionError(f"Unexpected HTTP call: {request.url}")

    get_queue_service()._transport = httpx.MockTransport(handler)

    try:
        headers = {"X-Bridge-Token": get_bridge_token()}
        with TestClient(app) as anon_tc:
            assert anon_tc.get("/api/logs").status_code == 401

        with TestClient(app, headers=headers) as tc:
            save_res = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "gpt-4o",
                    "api_keys_by_provider": {"OpenAI": ["sk-secret-key-9876543210"]},
                    "output_dir": str(out_dir),
                    "auto_export_csv": False,
                },
            )
            assert save_res.status_code == 200

            create_res = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(img_path)],
                    "output_dir": str(out_dir),
                    "auto_start": True,
                },
            )
            assert create_res.status_code == 201
            job_id = create_res.json()["job"]["id"]
            terminal = _wait_terminal(tc, job_id)
            assert terminal["status"] == "completed"

            # Persisted SQLite job_logs must be served via GET /api/logs and GET /api/jobs/{id}/logs
            logs_res = tc.get("/api/logs", params={"job_id": job_id})
            assert logs_res.status_code == 200
            logs_body = logs_res.json()
            assert logs_body["source"] == "sqlite"
            assert logs_body["total"] >= 3
            assert all(entry["db_job_id"] == job_id for entry in logs_body["logs"])
            assert "Started job #" in logs_body["logs"][0]["message"]
            assert any("Completed 'studio_asset.jpg'" in e["message"] for e in logs_body["logs"])
            assert all("sk-secret-key-9876543210" not in e["message"] for e in logs_body["logs"])

            job_logs_res = tc.get(f"/api/jobs/{job_id}/logs", headers=headers)
            assert job_logs_res.status_code == 200
            assert job_logs_res.json()["logs"] == logs_body["logs"]
            assert tc.get("/api/jobs/999999/logs", headers=headers).status_code == 404

            # Verify seeded persistent thumbnail cache exists under cache/thumbs and survives temp cleanup
            items = tc.get(f"/api/jobs/{job_id}/items", headers=headers).json()["items"]
            assert len(items) == 1
            out_file = Path(items[0]["output_path"])
            assert out_file.is_file()
            thumbs_dir = (data_dir / "cache" / "thumbs").resolve()
            cached_jpgs = list(thumbs_dir.glob("*.jpg"))
            assert len(cached_jpgs) >= 2
            assert cleanup_stale_temp_dirs() >= 0
            assert all(p.is_file() for p in cached_jpgs)

            # Both source and output thumbnails hit canonical 560px disk cache cleanly
            thumb_get = tc.get(
                f"/api/assets/{items[0]['id']}/thumbnail",
                headers=headers,
                params={"size": 180},
            )
            assert thumb_get.status_code == 200
            assert len(thumb_get.content) > 100

            # Seed a legacy pre-job_logs job with only a date-foldered disk log file
            legacy_uid = "legacy99-1111-2222-3333-444455556666"
            with Session(get_engine()) as session:
                legacy_job = Job(
                    job_uid=legacy_uid,
                    label="Legacy Batch",
                    input_dir=str(src_dir),
                    output_dir=str(out_dir),
                    provider="OpenAI",
                    model="gpt-4o",
                    status=JobStatus.COMPLETED,
                    total_items=1,
                    completed_items=1,
                )
                session.add(legacy_job)
                session.commit()
                session.refresh(legacy_job)
                legacy_job_id = legacy_job.id
            assert legacy_job_id is not None

            legacy_day_dir = data_dir / "logs" / "2026-11-30"
            legacy_day_dir.mkdir(parents=True, exist_ok=True)
            legacy_log_file = legacy_day_dir / "legacy_batch_legacy99.log"
            legacy_log_file.write_text(
                "[2026-11-30 10:00:00.125] [INFO] Legacy job started with Authorization: Bearer topsecret-tok\n"
                "[2026-11-30 10:00:02.500] [SUCCESS] Legacy asset finished\n",
                encoding="utf-8",
            )

            legacy_res = tc.get(f"/api/jobs/{legacy_job_id}/logs", headers=headers)
            assert legacy_res.status_code == 200
            legacy_body = legacy_res.json()
            assert legacy_body["source"] == "disk"
            assert legacy_body["total"] == 2
            assert "topsecret-tok" not in legacy_body["logs"][0]["message"]
            assert legacy_body["logs"][1]["level"] == "SUCCESS"

            # All Jobs query merges SQLite + disk fallback cleanly in mixed mode
            all_res = tc.get("/api/logs", headers=headers)
            assert all_res.status_code == 200
            assert all_res.json()["source"] == "mixed"
            assert any(e["db_job_id"] == legacy_job_id for e in all_res.json()["logs"])
            assert any(e["db_job_id"] == job_id for e in all_res.json()["logs"])

            # Simulate restart by flushing/clearing in-memory log buffers and re-querying /api/logs
            clear_event_history()
            emit_log(
                legacy_uid,
                "Post-legacy SQLite row",
                level="INFO",
                dt=datetime(2026, 12, 2, 12, 0, 0),
                db_job_id=legacy_job_id,
            )
            flush_db_log_queue()
            after_emit = tc.get(f"/api/jobs/{legacy_job_id}/logs", headers=headers)
            assert after_emit.status_code == 200
            assert after_emit.json()["source"] == "sqlite"

            # Deleting a job cascades ON DELETE CASCADE to job_logs
            del_res = tc.delete(f"/api/jobs/{job_id}", headers=headers)
            assert del_res.status_code == 200
            with Session(get_engine()) as session:
                remaining_logs = session.exec(
                    select(JobLog).where(JobLog.job_id == job_id)
                ).all()
                assert remaining_logs == []

            # Helper smoke check for unused imports / canonical thumb reuse
            import asyncio

            assert asyncio.run(get_or_create_thumbnail(out_file, max_size=560)).parent == thumbs_dir
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_addendum10_vecteezy_psd_end_to_end_and_single_item_targeted_dirty_csv(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import struct

    from app.services import pipeline_service

    _isolated_studio_env(monkeypatch, tmp_path)
    src_dir = tmp_path / "src_539"
    out_dir = tmp_path / "out_539"
    src_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    w, h = 64, 48
    header = struct.pack(">4sH6sHIIHH", b"8BPS", 1, b"\x00" * 6, 3, h, w, 8, 3)
    empty_sections = struct.pack(">III", 0, 0, 0)
    planes = bytes([24] * (w * h)) + bytes([150] * (w * h)) + bytes([140] * (w * h))
    psd_path = src_dir / "layered_art.psd"
    psd_path.write_bytes(header + empty_sections + struct.pack(">H", 0) + planes)
    jpg_path = _make_jpg(src_dir / "photo_pair.jpg", color=(30, 140, 120))

    async def fake_embed(dest_path: Path, *_args, **_kwargs) -> ExifWriteResult:
        return ExifWriteResult(
            ok=True,
            status=ExifStatus.OK,
            profile="psd_xmp" if dest_path.suffix.lower() == ".psd" else "xmp_iptc",
            args_count=4,
        )

    monkeypatch.setattr(pipeline_service, "embed_metadata", fake_embed)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/chat/completions"):
            return httpx.Response(200, json=_chat_ok("Layered Vector Design"))
        raise AssertionError(f"Unexpected HTTP call: {request.url}")

    get_queue_service()._transport = httpx.MockTransport(handler)

    try:
        headers = {"X-Bridge-Token": get_bridge_token()}
        with TestClient(app, headers=headers) as tc:
            tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "gpt-4o",
                    "api_keys_by_provider": {"OpenAI": ["sk-psd-test-key"]},
                    "output_dir": str(out_dir),
                    "auto_export_csv": True,
                    "csv_export_platforms": ["adobe_stock", "shutterstock", "vecteezy"],
                },
            )

            inspect_res = tc.post(
                "/api/folders/inspect-sources",
                json={"source_paths": [str(psd_path), str(jpg_path)]},
            )
            assert inspect_res.status_code == 200
            inspected = {row["extension"]: row for row in inspect_res.json()["files"]}
            assert ".psd" in inspected
            assert inspected[".psd"]["media_type"] == "image"

            create_res = tc.post(
                "/api/jobs",
                json={
                    "source_paths": [str(psd_path), str(jpg_path)],
                    "output_dir": str(out_dir),
                    "auto_start": True,
                },
            )
            assert create_res.status_code == 201
            job_id = create_res.json()["job"]["id"]
            terminal = _wait_terminal(tc, job_id)
            assert terminal["status"] == "completed"

            items = tc.get(f"/api/jobs/{job_id}/items").json()["items"]
            assert len(items) == 2
            psd_item = next(it for it in items if it["extension"] == ".psd")

            exports_before = {
                row["platform"]: row for row in tc.get(f"/api/exports/{job_id}").json()["files"]
            }
            assert exports_before["vecteezy"]["compatible_count"] == 2
            assert exports_before["vecteezy"]["exists"] is True
            assert exports_before["adobe_stock"]["exists"] is True
            assert exports_before["shutterstock"]["exists"] is True
            assert exports_before["vecteezy"]["needs_reexport"] is False
            assert exports_before["adobe_stock"]["needs_reexport"] is False
            assert exports_before["shutterstock"]["needs_reexport"] is False

            # Single-item sparse PATCH changing ONLY vecteezy_license must leave Adobe & Shutterstock clean
            patch_res = tc.patch(
                f"/api/assets/{psd_item['id']}",
                json={
                    "platform_meta": {"vecteezy_license": "free"},
                    "re_embed_exif": False,
                },
            )
            assert patch_res.status_code == 200
            exports_after = {
                row["platform"]: row for row in tc.get(f"/api/exports/{job_id}").json()["files"]
            }
            assert exports_after["vecteezy"]["needs_reexport"] is True
            assert exports_after["adobe_stock"]["needs_reexport"] is False
            assert exports_after["shutterstock"]["needs_reexport"] is False
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_addendum11_providers_legacy_fallback_and_key_lengths_roundtrip(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Sub-Phase 5.42: verify 6 canonical presets, legacy removed-provider fallback, and api_key_lengths_by_provider round-trip."""
    _isolated_studio_env(monkeypatch, tmp_path)
    try:
        headers = {"X-Bridge-Token": get_bridge_token()}
        with TestClient(app, headers=headers) as tc:
            # 1. Canonical 6-provider list with updated KoboiLLM and new Aivene
            prov_res = tc.get("/api/providers")
            assert prov_res.status_code == 200
            providers = prov_res.json()["providers"]
            assert [p["name"] for p in providers] == [
                "Gemini",
                "OpenAI",
                "OpenRouter",
                "KoboiLLM",
                "Aivene",
                "Custom",
            ]
            by_id = {p["id"]: p for p in providers}
            assert by_id["koboillm"]["base_url"] == "https://api.koboillm.com/v1"
            assert by_id["aivene"]["base_url"] == "https://api.aivene.com/v1"

            # 2. Save 2 identical-length keys for Aivene -> GET /api/settings returns compact masks + exact lengths
            key_a = "av-aivene-alpha-key-0000000000000001"
            key_b = "av-aivene-bravo-key-0000000000000002"
            assert len(key_a) == len(key_b) == 36
            put_res = tc.put(
                "/api/settings",
                json={
                    "provider": "Aivene",
                    "api_keys_by_provider": {"Aivene": [key_a, key_b]},
                },
            )
            assert put_res.status_code == 200
            settings_body = put_res.json()["settings"]
            assert settings_body["api_keys_by_provider"]["Aivene"] == ["av-a...0001", "av-a...0002"]
            assert settings_body["api_key_lengths_by_provider"]["Aivene"] == [36, 36]
            assert key_a not in put_res.text
            assert key_b not in put_res.text

            # 3. Round-trip saving canonical masks + new 3rd key preserves original 2 secrets
            key_c = "av-aivene-charlie-longer-key-0000000000000003"
            roundtrip = tc.put(
                "/api/settings",
                json={
                    "api_keys_by_provider": {
                        "Aivene": ["av-a...0001", "av-a...0002", key_c],
                    }
                },
            )
            assert roundtrip.status_code == 200
            assert roundtrip.json()["settings"]["api_key_lengths_by_provider"]["Aivene"] == [
                36,
                36,
                len(key_c),
            ]
            rev = tc.post("/api/settings/reveal-keys", json={"provider": "Aivene"})
            assert rev.status_code == 200
            assert rev.json()["api_keys"] == [key_a, key_b, key_c]
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_subphase_62_manual_keywords_verbatim_exif_reembed_and_navigation_copy(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Sub-Phase 6.2: lock manual keyword fidelity, verbatim single/bulk EXIF re-embed, and navigation copy."""
    import asyncio

    from app.api import folders as folders_api
    from app.api import jobs as jobs_api
    from app.core.ai_client import AsyncAiClient
    from app.core.errors import AiClientError
    from app.services import exif_service, media_prep_service
    from app.services.exif_service import (
        ExifMetadata,
        ExifStatus,
        ExifWriteResult,
        build_exiftool_args,
    )
    from app.services.pipeline_service import PipelineConfig
    from app.services.queue_service import get_queue_service

    _isolated_studio_env(monkeypatch, tmp_path)

    in_dir = tmp_path / "in_62"
    out_dir = tmp_path / "out_62"
    in_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    img1_out = out_dir / "editorial_one.jpg"
    img2_out = out_dir / "editorial_two.jpg"
    Image.new("RGB", (64, 64), (100, 140, 180)).save(img1_out, format="JPEG")
    Image.new("RGB", (64, 64), (180, 120, 90)).save(img2_out, format="JPEG")
    (in_dir / "sample.eps").write_text("%!PS-Adobe-3.0 EPSF-3.0\n", encoding="utf-8")
    (in_dir / "clip.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42")

    captured_exif_calls: list[tuple[Path, ExifMetadata, list[str]]] = []

    async def fake_embed_metadata(
        target_path: Path | str,
        metadata: ExifMetadata,
        **_kwargs,
    ) -> ExifWriteResult:
        p = Path(target_path)
        args = build_exiftool_args(p, metadata)
        captured_exif_calls.append((p, metadata, args))
        return ExifWriteResult(
            ok=True,
            status=ExifStatus.OK,
            profile="xmp_iptc",
            args_count=len(args),
        )

    monkeypatch.setattr(jobs_api, "embed_metadata", fake_embed_metadata)
    monkeypatch.setattr(jobs_api, "get_tool_path", lambda _name: "")

    try:
        headers = {"X-Bridge-Token": get_bridge_token()}
        with TestClient(app, headers=headers) as tc:
            # Configure conflicting global inject_keywords and low keyword_count to catch any re-embed drift
            set_res = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "api_keys_by_provider": {"OpenAI": ["sk-test-subphase62-0001"]},
                    "inject_keywords": "global drift tag, unwanted injection",
                    "keyword_count": 5,
                },
            )
            assert set_res.status_code == 200

            with Session(get_engine()) as session:
                job = Job(
                    job_uid="job-subphase-62",
                    label="Sub-Phase 6.2 Test",
                    input_dir=str(in_dir),
                    output_dir=str(out_dir),
                    provider="OpenAI",
                    model="gpt-test",
                    status=JobStatus.COMPLETED,
                    total_items=2,
                    completed_items=2,
                )
                session.add(job)
                session.commit()
                session.refresh(job)
                assert job.id is not None
                job_id = job.id

                item1 = JobItem(
                    job_id=job_id,
                    source_path=str(in_dir / "editorial_one.jpg"),
                    output_path=str(img1_out),
                    filename="editorial_one.jpg",
                    extension=".jpg",
                    media_type="image",
                    status=ItemStatus.COMPLETED,
                    title="Editorial Fruit Stand",
                    description="Fresh produce on display.",
                    keywords_json=json.dumps(["fruit", "market"]),
                )
                item2 = JobItem(
                    job_id=job_id,
                    source_path=str(in_dir / "editorial_two.jpg"),
                    output_path=str(img2_out),
                    filename="editorial_two.jpg",
                    extension=".jpg",
                    media_type="image",
                    status=ItemStatus.COMPLETED,
                    title="Urban Streetwear",
                    description="Editorial city scene.",
                    keywords_json=json.dumps(["street", "urban"]),
                )
                session.add(item1)
                session.add(item2)
                session.commit()
                session.refresh(item1)
                session.refresh(item2)
                assert item1.id is not None and item2.id is not None
                item1_id, item2_id = item1.id, item2.id

            # 1. PATCH /api/assets/{id} preserves legitimate stock/Editorial keywords & >2-word phrases
            manual_keywords = [
                "  apple!  ",
                "APPLE",
                "white   background",
                "copy space",
                "isolated",
                "Nike Air Max",
                "New York City skyline",
            ]
            patch_res = tc.patch(
                f"/api/assets/{item1_id}",
                json={"keywords": manual_keywords, "re_embed_exif": True},
            )
            assert patch_res.status_code == 200
            expected_saved = [
                "apple",
                "white background",
                "copy space",
                "isolated",
                "Nike Air Max",
                "New York City skyline",
            ]
            assert patch_res.json()["keywords"] == expected_saved

            # Verify PATCH re_embed_exif=True passed verbatim keywords with zero global drift
            assert len(captured_exif_calls) == 1
            _, patch_meta, patch_args = captured_exif_calls[0]
            assert patch_meta.inject_keywords == ""
            assert patch_meta.keyword_count == 50
            assert patch_meta.preserve_manual_keywords is True
            patch_subjects = [a.split("+=", 1)[1] for a in patch_args if a.startswith("-XMP-dc:Subject+=")]
            assert patch_subjects == expected_saved
            assert "global drift tag" not in patch_subjects

            # 2. Explicit POST /api/assets/{id}/re-embed writes verbatim keywords without drift
            reembed_res = tc.post(f"/api/assets/{item1_id}/re-embed")
            assert reembed_res.status_code == 200
            assert reembed_res.json()["exif_ok"] is True
            assert len(captured_exif_calls) == 2
            _, single_meta, single_args = captured_exif_calls[1]
            assert single_meta.inject_keywords == ""
            assert single_meta.keyword_count == 50
            assert single_meta.preserve_manual_keywords is True
            single_subjects = [a.split("+=", 1)[1] for a in single_args if a.startswith("-XMP-dc:Subject+=")]
            assert single_subjects == expected_saved

            # 3. POST /api/assets/bulk-patch (add_keywords, remove_keywords, replace_keywords) preserves manual tags
            bulk_add = tc.post(
                "/api/assets/bulk-patch",
                json={
                    "item_ids": [item2_id],
                    "patch": {
                        "add_keywords": [
                            "apple",
                            "white background",
                            "copy space",
                            "Coca-Cola",
                            "Times Square night crowd",
                        ],
                        "remove_keywords": ["urban"],
                    },
                },
            )
            assert bulk_add.status_code == 200
            item2_kws = bulk_add.json()["items"][0]["keywords"]
            assert item2_kws == [
                "street",
                "apple",
                "white background",
                "copy space",
                "Coca-Cola",
                "Times Square night crowd",
            ]

            # 4. POST /api/assets/bulk-reembed-exif writes verbatim persisted keywords for all items
            bulk_re = tc.post(
                "/api/assets/bulk-reembed-exif",
                json={"item_ids": [item1_id, item2_id]},
            )
            assert bulk_re.status_code == 200
            assert bulk_re.json()["embedded"] == 2
            assert len(captured_exif_calls) == 4
            for idx, expected_kws in ((2, expected_saved), (3, item2_kws)):
                _, bulk_meta, bulk_args = captured_exif_calls[idx]
                assert bulk_meta.inject_keywords == ""
                assert bulk_meta.keyword_count == 50
                assert bulk_meta.preserve_manual_keywords is True
                bulk_subjects = [a.split("+=", 1)[1] for a in bulk_args if a.startswith("-XMP-dc:Subject+=")]
                assert bulk_subjects == expected_kws
                assert "global drift tag" not in bulk_subjects

            # 5. Updated backend navigation copy: Workspace -> AI Engine & Settings -> External CLI Dependencies
            no_model_res = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(out_dir),
                    "auto_start": True,
                    "settings_override": {"provider": "OpenAI", "selected_model_by_provider": {"OpenAI": ""}},
                },
            )
            assert no_model_res.status_code == 400
            assert no_model_res.headers.get("x-error-code") == "MODEL_SELECTION_REQUIRED"
            assert "Workspace -> AI Engine" in no_model_res.json()["detail"]
            assert "in Settings." not in no_model_res.json()["detail"]

            ok_cfg, err_code, err_msg = get_queue_service()._preflight_runtime_config(
                PipelineConfig(
                    input_dir=str(in_dir),
                    output_dir=str(out_dir),
                    provider="OpenAI",
                    custom_base_url="",
                    model="",
                    api_keys=("sk-test",),
                )
            )
            assert ok_cfg is False
            assert err_code == "MODEL_SELECTION_REQUIRED"
            assert "Workspace -> AI Engine" in (err_msg or "")

            client_no_model = AsyncAiClient(provider="OpenAI", model="", api_keys=["sk-test"])
            with pytest.raises(AiClientError, match=r"Workspace -> AI Engine"):
                asyncio.run(client_no_model.chat_completion(messages=[{"role": "user", "content": "hi"}]))

            missing_deps = {
                "exiftool": {"installed": False},
                "ghostscript": {"installed": False},
                "ffmpeg": {"installed": False},
            }
            monkeypatch.setattr(folders_api, "get_dependencies_status", lambda: missing_deps)
            monkeypatch.setattr(folders_api.importlib.util, "find_spec", lambda _mod: None)

            val_res = tc.post(
                "/api/folders/validate",
                json={"input_dir": str(in_dir), "output_dir": str(out_dir)},
            )
            assert val_res.status_code == 200
            val_warnings = val_res.json()["warnings"]
            assert len(val_warnings) == 3
            for warning in val_warnings:
                assert "Settings -> External CLI Dependencies" in warning
                assert "Settings -> Dependencies" not in warning
                assert "Settings -> External Tools" not in warning

            insp_res = tc.post(
                "/api/folders/inspect-sources",
                json={"source_paths": [str(in_dir)], "output_dir": str(out_dir)},
            )
            assert insp_res.status_code == 200
            insp_warnings = insp_res.json()["warnings"]
            assert len(insp_warnings) == 3
            for warning in insp_warnings:
                assert "Settings -> External CLI Dependencies" in warning
                assert "Settings -> External Tools" not in warning

            monkeypatch.setattr(exif_service, "get_tool_path", lambda _name: None)
            missing_exif = asyncio.run(
                exif_service.embed_metadata(
                    img1_out,
                    ExifMetadata(title="Test", keywords=["tag"]),
                    embedding_enabled=True,
                )
            )
            assert "Settings -> External CLI Dependencies" in (missing_exif.error or "")

            monkeypatch.setattr(media_prep_service, "get_tool_path", lambda _name: None)
            with pytest.raises(media_prep_service.MediaPrepError, match=r"Settings -> External CLI Dependencies"):
                asyncio.run(
                    media_prep_service.rasterize_eps_ai_to_vision_jpg(
                        in_dir / "sample.eps",
                        tmp_path / "gs_out.jpg",
                        work_dir=tmp_path / "gs_work",
                    )
                )
            with pytest.raises(media_prep_service.MediaPrepError, match=r"Settings -> External CLI Dependencies"):
                asyncio.run(
                    media_prep_service.rasterize_eps_ai_to_thumbnail_jpg(
                        in_dir / "sample.eps",
                        tmp_path / "gs_thumb.jpg",
                        work_dir=tmp_path / "gs_work2",
                    )
                )

            import builtins

            real_import = builtins.__import__

            def fake_import(name, *args, **kwargs):
                if name == "cv2":
                    raise ImportError("cv2 unavailable")
                return real_import(name, *args, **kwargs)

            monkeypatch.setattr(builtins, "__import__", fake_import)
            with pytest.raises(media_prep_service.MediaPrepError, match=r"Settings -> External CLI Dependencies"):
                asyncio.run(
                    media_prep_service.extract_video_frames(
                        in_dir / "clip.mp4",
                        tmp_path / "vid_work",
                    )
                )
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_subphase_84_active_job_locks_and_lifecycle_coordination(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sub-Phase 8.4: settings/download/reset enforce 409 JOB_ALREADY_RUNNING under LIFECYCLE_LOCK."""
    _isolated_studio_env(monkeypatch, tmp_path)
    from app.core.runtime_locks import LIFECYCLE_LOCK
    from app.services import dependency_service
    from app.services.queue_service import _ActiveJobRuntime

    in_dir = tmp_path / "in_84"
    out_dir = tmp_path / "out_84"
    in_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    _make_jpg(in_dir / "lock_check.jpg")

    try:
        headers = {"X-Bridge-Token": get_bridge_token()}
        with TestClient(app, headers=headers) as tc:
            created = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(out_dir),
                    "auto_start": False,
                },
            )
            assert created.status_code == 201
            job_id = created.json()["job"]["id"]
            job_uid = created.json()["job"]["job_uid"]

            # 1. DB RUNNING / STOPPING blocks PUT /api/settings, tool download, and both resets
            for db_status in (JobStatus.RUNNING, JobStatus.STOPPING):
                with Session(get_engine()) as db:
                    row = db.get(Job, job_id)
                    assert row is not None
                    row.status = db_status
                    db.add(row)
                    db.commit()

                put_res = tc.put("/api/settings", json={"workers": 5})
                assert put_res.status_code == 409
                assert put_res.headers.get("x-error-code") == "JOB_ALREADY_RUNNING"

                dl_res = tc.post("/api/system/tools/exiftool/download")
                assert dl_res.status_code == 409
                assert dl_res.headers.get("x-error-code") == "JOB_ALREADY_RUNNING"

                reset_res = tc.post("/api/settings/reset")
                assert reset_res.status_code == 409
                assert reset_res.headers.get("x-error-code") == "JOB_ALREADY_RUNNING"

                factory_res = tc.post("/api/system/factory-reset")
                assert factory_res.status_code == 409
                assert factory_res.headers.get("x-error-code") == "JOB_ALREADY_RUNNING"

            with Session(get_engine()) as db:
                row = db.get(Job, job_id)
                assert row is not None
                row.status = JobStatus.COMPLETED
                db.add(row)
                db.commit()

            # 2. In-memory QueueService.active_job_id also blocks settings and tool downloads
            queue = get_queue_service()
            queue._active_runtime = _ActiveJobRuntime(
                job_id=job_id,
                job_uid=job_uid,
                label="lock-test",
                runner_task=None,
            )
            try:
                put_mem = tc.put("/api/settings", json={"workers": 6})
                assert put_mem.status_code == 409
                assert put_mem.headers.get("x-error-code") == "JOB_ALREADY_RUNNING"

                dl_mem = tc.post("/api/system/tools/exiftool/download")
                assert dl_mem.status_code == 409
                assert dl_mem.headers.get("x-error-code") == "JOB_ALREADY_RUNNING"
            finally:
                queue._active_runtime = None

            # 3. Once idle, LIFECYCLE_LOCK re-entrancy works and endpoints succeed
            monkeypatch.setattr(
                dependency_service,
                "get_dependencies_status",
                lambda: {
                    "exiftool": {
                        "installed": True,
                        "path": "exiftool.exe",
                        "source": "path",
                        "version": "13.64",
                        "required": True,
                    },
                    "ghostscript": {
                        "installed": False,
                        "path": None,
                        "source": "missing",
                        "version": "",
                        "required": False,
                    },
                    "ffmpeg": {
                        "installed": False,
                        "path": None,
                        "source": "missing",
                        "version": "",
                        "required": False,
                    },
                },
            )
            # 3. Same-thread LIFECYCLE_LOCK re-entrancy works and idle endpoints succeed without leaking locks
            with LIFECYCLE_LOCK, LIFECYCLE_LOCK:
                pass

            ok_put = tc.put("/api/settings", json={"workers": 4})
            assert ok_put.status_code == 200
            assert ok_put.json()["settings"]["workers"] == 4

            ok_dl = tc.post("/api/system/tools/exiftool/download")
            assert ok_dl.status_code == 200
            assert ok_dl.json()["status"] == "already_installed"

            acquired = LIFECYCLE_LOCK.acquire(blocking=False)
            assert acquired is True
            LIFECYCLE_LOCK.release()
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()

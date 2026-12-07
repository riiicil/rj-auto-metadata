"""End-to-end mocked backend integration tests for Phase 4 REST routers and WebSocket stream."""

from __future__ import annotations

import asyncio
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
from starlette.websockets import WebSocketDisconnect

from app.core.config import reset_settings_cache
from app.core.logger import clear_event_history, clear_job_log_cache
from app.core.security import get_bridge_token
from app.db.database import get_engine, init_db, reset_engine
from app.db.models import Job
from app.main import app
from app.services import exif_service
from app.services.csv_service import DEFAULT_CSV_SUBDIR, PLATFORM_FILENAMES
from app.services.exif_service import ExifStatus, ExifWriteResult
from app.services.queue_service import get_queue_service, reset_queue_service


def _isolated_integration_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    data_dir = tmp_path / "app_data"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    monkeypatch.setenv("RJ_TOOLS_DIR", str(tmp_path / "tools"))
    monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "e2e-integration-safe-key-xyz")
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "e2e-bridge-token-123456")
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
    img = Image.new("RGBA", (64, 48), color=(10, 180, 160, 255))
    try:
        img.save(path, format="PNG")
    finally:
        img.close()
    return path


def _make_svg(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="64">'
        '<rect width="128" height="64" fill="#079183"/></svg>',
        encoding="utf-8",
    )
    return path


def _chat_ok(title: str, keywords: list[str] | None = None) -> dict[str, Any]:
    body = {
        "title": title,
        "description": f"Commercial stock asset showing {title.lower()}.",
        "keywords": keywords or ["landscape", "minimal", "teal banner"],
        "adobe_stock_category": "11",
        "shutterstock_category": "Nature",
    }
    return {
        "id": "chatcmpl-e2e",
        "model": "test-vision-model",
        "choices": [
            {
                "index": 0,
                "finish_reason": "stop",
                "message": {"role": "assistant", "content": json.dumps(body)},
            }
        ],
    }


def _read_csv(path: Path) -> list[list[str]]:
    with path.open("r", encoding="utf-8", newline="") as fh:
        return list(csv.reader(fh))


def _wait_for_job_terminal(tc: TestClient, job_id: int, timeout: float = 5.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        resp = tc.get(f"/api/jobs/{job_id}")
        assert resp.status_code == 200
        data = resp.json()
        if data["status"] not in ("pending", "running", "stopping"):
            return data
        time.sleep(0.02)
    raise AssertionError(f"Timed out waiting for job {job_id} to reach terminal status")


def test_phase4_endpoints_enforce_bridge_auth(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_integration_env(monkeypatch, tmp_path)
    try:
        with TestClient(app) as unauth:
            for method, path, body in (
                ("POST", "/api/folders/validate", {"input_dir": "", "output_dir": ""}),
                ("POST", "/api/system/validate-folders", {"input_dir": "", "output_dir": ""}),
                ("POST", "/api/jobs", {"input_dir": "", "output_dir": ""}),
                ("GET", "/api/jobs", None),
                ("GET", "/api/jobs/1", None),
                ("GET", "/api/jobs/1/items", None),
                ("PATCH", "/api/jobs/1/items/1", {"title": "x"}),
                ("POST", "/api/jobs/1/stop", {"mode": "graceful"}),
                ("POST", "/api/jobs/1/retry-failed", {}),
                ("DELETE", "/api/jobs/1", None),
                ("GET", "/api/assets", None),
                ("PATCH", "/api/assets/1", {"title": "x"}),
                ("DELETE", "/api/assets/1", None),
                ("POST", "/api/assets/bulk-delete", {"item_ids": [1]}),
                ("GET", "/api/exports/platforms", None),
                ("GET", "/api/exports/1", None),
                ("POST", "/api/exports/1", {}),
            ):
                resp = unauth.request(method, path, json=body)
                assert resp.status_code == 401, f"Expected 401 on {method} {path}"
                bad_resp = unauth.request(
                    method,
                    path,
                    json=body,
                    headers={"X-Bridge-Token": "wrong-token"},
                )
                assert bad_resp.status_code == 403, f"Expected 403 on {method} {path}"

            with pytest.raises(WebSocketDisconnect), unauth.websocket_connect("/ws/jobs/1"):
                pass
            with (
                pytest.raises(WebSocketDisconnect),
                unauth.websocket_connect("/ws/jobs/1?token=wrong-token"),
            ):
                pass
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_folder_validation_and_job_preflight_errors(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_integration_env(monkeypatch, tmp_path)
    try:
        token_hdr = {"X-Bridge-Token": get_bridge_token()}
        in_dir = tmp_path / "media_in"
        out_dir = tmp_path / "media_out"
        _make_jpg(in_dir / "photo.jpg")
        _make_png(in_dir / "icon.png")
        _make_svg(in_dir / "vector.svg")
        (in_dir / "notes.txt").write_text("ignored", encoding="utf-8")
        (in_dir / "clip.mp4").write_bytes(b"stub-mp4")
        (in_dir / "art.eps").write_bytes(b"%!PS")

        not_a_dir = tmp_path / "file_as_output.txt"
        not_a_dir.write_text("x", encoding="utf-8")

        with TestClient(app, headers=token_hdr) as tc:
            # Invalid folders
            bad_val = tc.post(
                "/api/folders/validate",
                json={"input_dir": str(tmp_path / "missing"), "output_dir": str(not_a_dir)},
            )
            assert bad_val.status_code == 200
            bad_body = bad_val.json()
            assert bad_body["valid"] is False
            assert bad_body["output_writable"] is False
            assert len(bad_body["errors"]) >= 2

            # Valid mixed inventory via /api/system/validate-folders alias
            ok_val = tc.post(
                "/api/system/validate-folders",
                json={"input_dir": str(in_dir), "output_dir": str(out_dir)},
            )
            assert ok_val.status_code == 200
            ok_body = ok_val.json()
            assert ok_body["valid"] is True
            assert ok_body["output_writable"] is True
            inv = ok_body["inventory"]
            assert inv["supported_files"] == 5
            assert inv["images"] == 2
            assert inv["vectors"] == 2
            assert inv["videos"] == 1
            assert inv["unsupported"] == 1
            assert inv["requires_ghostscript"] is True
            assert inv["requires_ffmpeg"] is True

            # Same-directory warning check
            same_val = tc.post(
                "/api/folders/validate",
                json={"input_dir": str(in_dir), "output_dir": str(in_dir)},
            )
            assert same_val.status_code == 200
            assert same_val.json()["same_directory"] is True
            assert any("same" in w.lower() for w in same_val.json()["warnings"])

            # Pre-flight rejections on POST /api/jobs (0 AI calls made)
            ai_calls = 0

            def fail_if_called(request: httpx.Request) -> httpx.Response:
                nonlocal ai_calls
                ai_calls += 1
                return httpx.Response(200, json=_chat_ok("Never"), request=request)

            get_queue_service()._transport = httpx.MockTransport(fail_if_called)

            # 1. Missing model
            tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "",
                    "api_keys_by_provider": {"OpenAI": ["sk-valid-key-1234"]},
                },
            )
            no_model = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_dir), "output_dir": str(out_dir)},
            )
            assert no_model.status_code == 400
            assert no_model.headers.get("X-Error-Code") == "MODEL_SELECTION_REQUIRED"

            # 2. SSRF Custom URL
            ssrf_job = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(out_dir),
                    "settings_override": {
                        "provider": "Custom",
                        "custom_base_url": "http://169.254.169.254/latest/meta-data/",
                        "model": "test-vision-model",
                    },
                },
            )
            assert ssrf_job.status_code == 400
            assert ssrf_job.headers.get("X-Error-Code") == "SSRF_BLOCKED"

            # 3. Missing API key on remote provider
            no_key = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(out_dir),
                    "settings_override": {
                        "provider": "Aivene",
                        "model": "test-vision-model",
                        "api_keys_by_provider": {"Aivene": []},
                    },
                },
            )
            assert no_key.status_code == 400
            assert no_key.headers.get("X-Error-Code") == "API_KEY_MISSING"

            # 4. Unwritable output directory
            bad_out = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(not_a_dir),
                    "settings_override": {
                        "provider": "OpenAI",
                        "model": "test-vision-model",
                        "api_keys_by_provider": {"OpenAI": ["sk-valid-key-1234"]},
                    },
                },
            )
            assert bad_out.status_code == 400
            assert bad_out.headers.get("X-Error-Code") == "OUTPUT_NOT_WRITABLE"
            assert ai_calls == 0
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_e2e_job_websocket_edit_export_stop_breaker_and_retry(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_integration_env(monkeypatch, tmp_path)
    try:
        token = get_bridge_token()
        token_hdr = {"X-Bridge-Token": token}

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            ext = Path(file_path).suffix.lower()
            if ext == ".svg":
                return ExifWriteResult(
                    ok=True, status=ExifStatus.SKIPPED_UNSUPPORTED, profile="unsupported"
                )
            if ext == ".png":
                return ExifWriteResult(
                    ok=True, status=ExifStatus.SKIPPED_CSV_ONLY, profile="png_xmp"
                )
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr(exif_service, "embed_metadata", fake_embed_ok)
        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        in_dir = tmp_path / "e2e_in"
        out_dir = tmp_path / "e2e_out"
        jpg_src = _make_jpg(in_dir / "alpine.jpg")
        png_src = _make_png(in_dir / "badge.png")
        svg_src = _make_svg(in_dir / "shape.svg")

        secret_api_key = "sk-e2e-live-secret-token-8888"

        def ok_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=_chat_ok("Teal Mountain Logo", ["mountain", "teal peak", "nature"]),
                request=request,
            )

        queue = get_queue_service()
        queue._transport = httpx.MockTransport(ok_handler)

        with TestClient(app, headers=token_hdr) as tc:
            save_resp = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "selected_model_by_provider": {"OpenAI": "test-vision-model"},
                    "api_keys_by_provider": {"OpenAI": [secret_api_key]},
                    "workers": 1,
                    "delay": 0,
                    "auto_retry": False,
                    "country_123rf": "US",
                },
            )
            assert save_resp.status_code == 200

            with tc.websocket_connect("/ws/jobs") as ws:
                hello = ws.receive_json()
                assert hello["type"] == "connected"

                created = tc.post(
                    "/api/jobs",
                    json={"input_dir": str(in_dir), "output_dir": str(out_dir), "label": "E2E Batch"},
                )
                assert created.status_code == 201
                created_body = created.json()
                job_id = created_body["job"]["id"]
                assert created_body["total_items"] == 3

                ws_events: list[dict[str, Any]] = []
                while True:
                    evt = ws.receive_json()
                    assert secret_api_key not in json.dumps(evt)
                    ws_events.append(evt)
                    if evt.get("type") == "job_finished" and evt.get("job_id") == job_id:
                        break

                event_types = {e["type"] for e in ws_events}
                assert {
                    "job_started",
                    "item_update",
                    "job_progress",
                    "csv_export",
                    "job_finished",
                    "log",
                } <= event_types

            # Verify job-scoped WebSocket streams both job_id and log events + ping/pong
            with tc.websocket_connect(f"/ws/jobs/{job_id}") as ws_scoped:
                scoped_hello = ws_scoped.receive_json()
                assert scoped_hello["type"] == "connected"
                assert scoped_hello["job_id"] == job_id
                assert any(e["type"] == "job_finished" for e in scoped_hello["recent_events"])
                assert any(e["type"] == "log" for e in scoped_hello["recent_events"])
                ws_scoped.send_text("ping")
                assert ws_scoped.receive_json() == {"type": "pong"}

            # Verify DB snapshot never leaks plaintext secrets
            with Session(get_engine()) as session:
                db_job = session.get(Job, job_id)
                assert db_job is not None
                assert secret_api_key not in db_job.settings_snapshot_json

            # Non-destructive default kept all 3 originals and created copies + 6 CSVs in output_csv/
            assert jpg_src.is_file() and png_src.is_file() and svg_src.is_file()
            csv_dir = out_dir / DEFAULT_CSV_SUBDIR
            for fname in PLATFORM_FILENAMES.values():
                assert (csv_dir / fname).is_file()

            # Paginated jobs, job items, and global assets endpoints
            jobs_list = tc.get("/api/jobs?limit=10&offset=0")
            assert jobs_list.status_code == 200
            assert int(jobs_list.headers["X-Total-Count"]) >= 1
            assert jobs_list.json()["jobs"][0]["status"] == "completed"

            items_vec = tc.get(f"/api/jobs/{job_id}/items?media_type=vector")
            assert items_vec.status_code == 200
            assert int(items_vec.headers["X-Total-Count"]) == 1
            svg_item = items_vec.json()["items"][0]
            assert svg_item["exif_status"] == "skipped_unsupported"

            assets_resp = tc.get(f"/api/assets?job_id={job_id}&search=alpine")
            assert assets_resp.status_code == 200
            assert int(assets_resp.headers["X-Total-Count"]) == 1
            jpg_item = assets_resp.json()["items"][0]

            # Edit metadata via both /api/jobs/.../items/... and /api/assets/... then re-export
            patch1 = tc.patch(
                f"/api/jobs/{job_id}/items/{jpg_item['id']}",
                json={
                    "title": "Edited: Alpine Summit Horizon",
                    "keywords": ["edited alpine", "snow peak"],
                    "adobe_category_id": "21",
                },
            )
            assert patch1.status_code == 200
            assert patch1.json()["adobe_category_id"] == "21"

            patch2 = tc.patch(
                f"/api/assets/{svg_item['id']}",
                json={
                    "title": "Minimal Teal Emblem",
                    "shutterstock_category": "Abstract",
                },
            )
            assert patch2.status_code == 200
            assert patch2.json()["shutterstock_category"] == "Abstract"

            platforms_resp = tc.get("/api/exports/platforms")
            assert platforms_resp.status_code == 200
            platforms_list = platforms_resp.json()["platforms"]
            assert len(platforms_list) == 6
            plats_by_id = {p["id"]: p for p in platforms_list}
            assert plats_by_id["vecteezy"]["headers"] == [
                "Filename",
                "Title",
                "Description",
                "Keywords",
                "License",
                "Id",
            ]
            assert ".mp4" in plats_by_id["depositphotos"]["supported_extensions"]

            reexport = tc.post(f"/api/exports/{job_id}", json={})
            assert reexport.status_code == 200
            assert reexport.json()["ok"] is True
            assert reexport.json()["output_dir"] == str(csv_dir)

            as_rows = _read_csv(csv_dir / PLATFORM_FILENAMES["adobe_stock"])
            assert any(row[1] == "Edited: Alpine Summit Horizon." and row[3] == "21" for row in as_rows[1:])
            rf_rows = _read_csv(csv_dir / PLATFORM_FILENAMES["123rf"])
            assert rf_rows[1][4] == "US"

            exp_status = tc.get(f"/api/exports/{job_id}")
            assert exp_status.status_code == 200
            assert exp_status.json()["output_dir"] == str(csv_dir)
            assert all(f["exists"] and f["size_bytes"] > 0 for f in exp_status.json()["files"])

            # Surfacing PermissionError via POST /api/exports/{job_id}
            real_replace = os.replace

            def lock_adobe_csv(src, dst) -> None:
                if Path(dst).name == PLATFORM_FILENAMES["adobe_stock"]:
                    raise PermissionError("Locked in Excel")
                real_replace(src, dst)

            monkeypatch.setattr(os, "replace", lock_adobe_csv)
            locked_exp = tc.post(f"/api/exports/{job_id}", json={})
            assert locked_exp.status_code == 200
            locked_body = locked_exp.json()
            assert locked_body["ok"] is False
            assert locked_body["failed_platforms"] == ["adobe_stock"]
            assert locked_body["outcomes"]["adobe_stock"]["error_type"] == "PermissionError"
            monkeypatch.setattr(os, "replace", real_replace)

            # Fatal 401 circuit breaker alert + partial retry via REST
            in_retry = tmp_path / "retry_in"
            out_retry = tmp_path / "retry_out"
            _make_jpg(in_retry / "r1.jpg")
            _make_jpg(in_retry / "r2.jpg")

            mode = {"auth_fail": True}

            def auth_then_ok(request: httpx.Request) -> httpx.Response:
                if mode["auth_fail"]:
                    return httpx.Response(401, json={"error": {"message": "bad key"}}, request=request)
                return httpx.Response(200, json=_chat_ok("Recovered Retry Asset"), request=request)

            queue._transport = httpx.MockTransport(auth_then_ok)
            clear_event_history()

            failed_job_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_retry), "output_dir": str(out_retry)},
            )
            assert failed_job_resp.status_code == 201
            failed_job_id = failed_job_resp.json()["job"]["id"]
            failed_done = _wait_for_job_terminal(tc, failed_job_id)
            assert failed_done["status"] == "failed"
            assert failed_done["failed_items"] == 1
            assert failed_done["cancelled_items"] == 1

            # Retry failed + cancelled items cleanly
            mode["auth_fail"] = False
            retried_resp = tc.post(
                f"/api/jobs/{failed_job_id}/retry-failed",
                json={"include_cancelled": True},
            )
            assert retried_resp.status_code == 200
            retried_done = _wait_for_job_terminal(tc, failed_job_id)
            assert retried_done["status"] == "completed"
            assert retried_done["completed_items"] == 2

            # Calling retry-failed on a 100% completed job fails with 400 NO_RETRYABLE_ITEMS
            no_retry_resp = tc.post(
                f"/api/jobs/{failed_job_id}/retry-failed",
                json={"include_cancelled": True},
            )
            assert no_retry_resp.status_code == 400
            assert no_retry_resp.headers.get("X-Error-Code") == "NO_RETRYABLE_ITEMS"

            # Force Stop & 409 active job conflict via REST
            in_stop = tmp_path / "stop_in"
            out_stop = tmp_path / "stop_out"
            _make_jpg(in_stop / "s1.jpg")

            class SlowStopTransport(httpx.AsyncBaseTransport):
                async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
                    await asyncio.sleep(5)
                    return httpx.Response(200, json=_chat_ok("Slow"), request=request)

            queue._transport = SlowStopTransport()
            stop_job_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_stop), "output_dir": str(out_stop)},
            )
            assert stop_job_resp.status_code == 201
            stop_job_id = stop_job_resp.json()["job"]["id"]

            # Concurrent job start or delete while running returns 409
            conflict_create = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_stop), "output_dir": str(out_stop)},
            )
            assert conflict_create.status_code == 409
            conflict_del = tc.delete(f"/api/jobs/{stop_job_id}")
            assert conflict_del.status_code == 409

            stopped_call = tc.post(f"/api/jobs/{stop_job_id}/stop", json={"mode": "force"})
            assert stopped_call.status_code == 200
            stopped_done = _wait_for_job_terminal(tc, stop_job_id)
            assert stopped_done["status"] == "stopped"
            assert stopped_done["cancelled_items"] == 1

            del_ok = tc.delete(f"/api/jobs/{stop_job_id}")
            assert del_ok.status_code == 200
            assert del_ok.json()["deleted"] is True
            assert tc.get(f"/api/jobs/{stop_job_id}").status_code == 404
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_phase6_1_mixed_format_cleanup_force_stop_and_model_refusal_isolation(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _isolated_integration_env(monkeypatch, tmp_path)
    try:

        async def fake_embed(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            if Path(file_path).suffix.lower() == ".png":
                return ExifWriteResult(ok=True, status=ExifStatus.SKIPPED_CSV_ONLY, profile="png_xmp")
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc", args_count=5)

        monkeypatch.setattr(exif_service, "embed_metadata", fake_embed)
        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed)

        token = get_bridge_token()
        with TestClient(app, headers={"X-Bridge-Token": token}) as tc:
            put_res = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "selected_model_by_provider": {"OpenAI": "test-vision-model"},
                    "api_keys_by_provider": {"OpenAI": ["sk-phase61-integration-key"]},
                    "workers": 1,
                    "delay": 0,
                    "auto_retry": True,
                    "auto_export_csv": True,
                    "csv_export_platforms": ["shutterstock"],
                    "move_processed_originals": True,
                },
            )
            assert put_res.status_code == 200

            in_dir = tmp_path / "in_p61"
            out_dir = tmp_path / "out_p61"
            src_refused = _make_jpg(in_dir / "01_refused.jpg")
            src_ok_jpg = _make_jpg(in_dir / "02_ok.jpg")
            src_ok_png = _make_png(in_dir / "03_ok.png")

            call_idx = {"n": 0}

            def mixed_handler(request: httpx.Request) -> httpx.Response:
                call_idx["n"] += 1
                if call_idx["n"] == 1:
                    return httpx.Response(
                        200,
                        json={
                            "id": "chatcmpl-p61-refuse",
                            "model": "test-vision-model",
                            "choices": [
                                {
                                    "index": 0,
                                    "finish_reason": "content_filter",
                                    "message": {
                                        "role": "assistant",
                                        "content": "",
                                        "refusal": "Content policy refusal.",
                                    },
                                }
                            ],
                        },
                        request=request,
                    )
                return httpx.Response(
                    200,
                    json=_chat_ok(f"Asset Number {call_idx['n']}"),
                    request=request,
                )

            queue = get_queue_service()
            queue._transport = httpx.MockTransport(mixed_handler)

            create_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_dir), "output_dir": str(out_dir)},
            )
            assert create_resp.status_code == 201
            job_id = create_resp.json()["job"]["id"]
            done = _wait_for_job_terminal(tc, job_id)

            assert done["status"] == "partial_failed"
            assert done["completed_items"] == 2
            assert done["failed_items"] == 1
            assert done["cancelled_items"] == 0
            assert call_idx["n"] == 3

            # Exported .jpg original is safely removed; non-CSV-exported .png and refused .jpg remain intact.
            assert not src_ok_jpg.exists()
            assert (out_dir / "02_ok.jpg").is_file()
            assert src_ok_png.is_file()
            assert (out_dir / "03_ok.png").is_file()
            assert src_refused.is_file()

            # Force Stop mid-batch via REST preserves completed item's original even when CSV exported.
            in_force = tmp_path / "in_p61_force"
            out_force = tmp_path / "out_p61_force"
            src_f1 = _make_jpg(in_force / "01_done.jpg")
            src_f2 = _make_jpg(in_force / "02_slow.jpg")

            second_hit = {"started": False}

            class ForceRestTransport(httpx.AsyncBaseTransport):
                def __init__(self) -> None:
                    self.calls = 0

                async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
                    self.calls += 1
                    if self.calls == 1:
                        return httpx.Response(200, json=_chat_ok("Completed Before Force"), request=request)
                    second_hit["started"] = True
                    await asyncio.sleep(5)
                    return httpx.Response(200, json=_chat_ok("Never"), request=request)

            queue._transport = ForceRestTransport()
            force_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_force), "output_dir": str(out_force)},
            )
            assert force_resp.status_code == 201
            force_job_id = force_resp.json()["job"]["id"]

            deadline = time.monotonic() + 5.0
            while not second_hit["started"] and time.monotonic() < deadline:
                time.sleep(0.02)
            assert second_hit["started"] is True

            stop_resp = tc.post(f"/api/jobs/{force_job_id}/stop", json={"mode": "force"})
            assert stop_resp.status_code == 200
            force_done = _wait_for_job_terminal(tc, force_job_id)

            assert force_done["status"] == "stopped"
            assert force_done["completed_items"] == 1
            assert force_done["cancelled_items"] == 1
            assert (out_force / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["shutterstock"]).is_file()
            assert src_f1.is_file()
            assert src_f2.is_file()
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_subphase71_decompression_bomb_thumbnail_422_crash_recovery_and_stale_stop_rest(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from PIL import Image
    from sqlmodel import Session, select

    from app.db.database import get_engine
    from app.db.models import ItemStatus, Job, JobItem, JobStatus
    from app.services import media_prep_service, queue_service

    _isolated_integration_env(monkeypatch, tmp_path)
    try:
        token = get_bridge_token()
        with TestClient(app, headers={"X-Bridge-Token": token}) as tc:
            put_res = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "test-vision-model",
                    "selected_model_by_provider": {"OpenAI": "test-vision-model"},
                    "api_keys_by_provider": {"OpenAI": ["sk-phase71-integration-key"]},
                    "workers": 1,
                    "delay": 0,
                    "auto_retry": False,
                    "auto_export_csv": False,
                    "embedding": "Disable",
                },
            )
            assert put_res.status_code == 200

            in_dir = tmp_path / "in_p71_thumb"
            out_dir = tmp_path / "out_p71_thumb"
            bomb_img = _make_jpg(in_dir / "oversized_bomb.jpg")
            ok_img = _make_jpg(in_dir / "normal_ok.jpg")

            # Stage folder so /api/folders/thumbnail allowlists it
            inspect_resp = tc.post(
                "/api/folders/inspect-sources",
                json={"source_paths": [str(in_dir)], "output_dir": str(out_dir)},
            )
            assert inspect_resp.status_code == 200

            real_open = Image.open

            def selective_bomb_open(fp, *args, **kwargs):
                if "oversized_bomb" in str(fp):
                    raise Image.DecompressionBombError(
                        "Image size (250000000 pixels) exceeds limit of 178956970 pixels."
                    )
                return real_open(fp, *args, **kwargs)

            monkeypatch.setattr(media_prep_service.Image, "open", selective_bomb_open)

            # 1) /api/folders/thumbnail returns HTTP 422 IMAGE_TOO_LARGE (not 500)
            folder_thumb = tc.get("/api/folders/thumbnail", params={"path": str(bomb_img)})
            assert folder_thumb.status_code == 422
            assert folder_thumb.headers.get("X-Error-Code") == "IMAGE_TOO_LARGE"

            # 2) Batch completes with item-fatal DecompressionBombError; /api/assets/{id}/thumbnail returns 422
            queue = get_queue_service()
            queue._transport = httpx.MockTransport(
                lambda req: httpx.Response(200, json=_chat_ok("Recovered Normal Asset"), request=req)
            )
            create_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_dir), "output_dir": str(out_dir)},
            )
            assert create_resp.status_code == 201
            job1_id = create_resp.json()["job"]["id"]
            done1 = _wait_for_job_terminal(tc, job1_id)
            assert done1["status"] == "partial_failed"
            assert done1["completed_items"] == 1
            assert done1["failed_items"] == 1

            items_resp = tc.get(f"/api/jobs/{job1_id}/items")
            assert items_resp.status_code == 200
            items_by_name = {it["filename"]: it for it in items_resp.json()["items"]}
            bomb_item = items_by_name[bomb_img.name]
            assert bomb_item["status"] == "failed"
            assert bomb_item["error_code"] == "IMAGE_TOO_LARGE"
            assert items_by_name[ok_img.name]["status"] == "completed"

            asset_thumb = tc.get(f"/api/assets/{bomb_item['id']}/thumbnail")
            assert asset_thumb.status_code == 422
            assert asset_thumb.headers.get("X-Error-Code") == "IMAGE_TOO_LARGE"

            # 3) Unhandled worker exception via REST transitions job to failed without wedging queue
            orig_process = queue_service.process_single_asset

            async def crash_worker(*_args, **_kwargs):
                raise RuntimeError("Unhandled worker explosion")

            monkeypatch.setattr(queue_service, "process_single_asset", crash_worker)
            in_crash = tmp_path / "in_p71_crash"
            out_crash = tmp_path / "out_p71_crash"
            _make_jpg(in_crash / "boom.jpg")

            crash_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_crash), "output_dir": str(out_crash)},
            )
            assert crash_resp.status_code == 201
            crash_job_id = crash_resp.json()["job"]["id"]
            crash_done = _wait_for_job_terminal(tc, crash_job_id)
            assert crash_done["status"] == "failed"
            assert "RuntimeError" in (crash_done["error_message"] or "")

            # Subsequent job starts cleanly (NOT 409 JOB_ALREADY_RUNNING)
            monkeypatch.setattr(queue_service, "process_single_asset", orig_process)
            in_after = tmp_path / "in_p71_after"
            out_after = tmp_path / "out_p71_after"
            _make_jpg(in_after / "after.jpg")
            after_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_after), "output_dir": str(out_after)},
            )
            assert after_resp.status_code == 201
            after_done = _wait_for_job_terminal(tc, after_resp.json()["job"]["id"])
            assert after_done["status"] == "completed"

            # 4) Stale DB RUNNING row reconciled via POST /api/jobs/{id}/stop unblocks new jobs
            with Session(get_engine()) as session:
                stale_job = session.get(Job, after_done["id"])
                assert stale_job is not None
                stale_job.status = JobStatus.RUNNING
                session.add(stale_job)
                stale_item = session.exec(
                    select(JobItem).where(JobItem.job_id == after_done["id"])
                ).one()
                stale_item.status = ItemStatus.RUNNING
                session.add(stale_item)
                session.commit()

            blocked_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_after), "output_dir": str(out_after)},
            )
            assert blocked_resp.status_code == 409

            reconcile_resp = tc.post(f"/api/jobs/{after_done['id']}/stop", json={"mode": "force"})
            assert reconcile_resp.status_code == 200
            assert reconcile_resp.json()["status"] == "interrupted"

            unblocked_resp = tc.post(
                "/api/jobs",
                json={"input_dir": str(in_after), "output_dir": str(out_after), "auto_start": False},
            )
            assert unblocked_resp.status_code == 201
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()

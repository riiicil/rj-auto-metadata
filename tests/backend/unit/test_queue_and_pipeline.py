"""Unit tests for Sub-Phase 4.1: QueueService, non-destructive pipeline, breaker, and stop."""

from __future__ import annotations

import asyncio
import csv
import json
import os
from pathlib import Path
from typing import Any

import httpx
import pytest
from PIL import Image
from sqlmodel import Session, select

from app.core.config import reset_settings_cache
from app.core.logger import (
    clear_event_history,
    clear_job_log_cache,
    get_debug_log_path,
    get_job_log_path,
    get_recent_events,
)
from app.core.security import encrypt_secret_for_storage
from app.db.database import get_engine, init_db, reset_engine
from app.db.models import AppSetting, ItemStatus, JobItem, JobStatus, compute_job_rollup
from app.services import exif_service
from app.services.csv_service import DEFAULT_CSV_SUBDIR, PLATFORM_FILENAMES
from app.services.exif_service import ExifStatus, ExifWriteResult
from app.services.queue_service import QueueService, discover_media_files


def _setup_isolated_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    data_dir = tmp_path / "app_data"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    monkeypatch.setenv("RJ_TOOLS_DIR", str(tmp_path / "tools"))
    monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "test-queue-storage-key-xyz")
    reset_settings_cache()
    reset_engine()
    clear_job_log_cache()
    clear_event_history()
    init_db()
    return data_dir


def _seed_provider_settings(
    *,
    provider: str = "OpenAI",
    model: str = "test-vision-model",
    api_key: str = "sk-test-queue-secret-9999",
    extra: dict[str, Any] | None = None,
) -> None:
    payload: dict[str, Any] = {
        "provider": provider,
        "model": model,
        "selected_model_by_provider": {provider: model},
        "api_keys_by_provider": {provider: [encrypt_secret_for_storage(api_key)]},
        "embedding": "Enable",
        "auto_retry": False,
        "workers": 1,
        "delay": 0,
    }
    if extra:
        payload.update(extra)
    with Session(get_engine()) as session:
        for key, val in payload.items():
            session.add(AppSetting(key=key, value=json.dumps(val)))
        session.commit()


def _create_sample_jpg(path: Path, color: tuple[int, int, int] = (25, 140, 130)) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (64, 48), color=color)
    try:
        img.save(path, format="JPEG", quality=90)
    finally:
        img.close()
    return path


def _chat_completion_payload(title: str, *, kw_extra: list[str] | None = None) -> dict[str, Any]:
    body = {
        "title": title,
        "description": f"Detailed stock view of {title.lower()}.",
        "keywords": ["scenic", "mountain", "sunrise", *(kw_extra or [])],
        "adobe_stock_category": "11",
        "shutterstock_category": "Nature",
    }
    return {
        "id": "chatcmpl-test",
        "model": "test-vision-model",
        "choices": [
            {
                "index": 0,
                "finish_reason": "stop",
                "message": {"role": "assistant", "content": json.dumps(body)},
            }
        ],
    }


def _read_csv_rows(path: Path) -> list[list[str]]:
    with path.open("r", encoding="utf-8", newline="") as handle:
        return list(csv.reader(handle))


def test_compute_job_rollup_transitions() -> None:
    st_run, counts_run = compute_job_rollup(
        [ItemStatus.COMPLETED, ItemStatus.RUNNING, ItemStatus.PENDING]
    )
    assert st_run == JobStatus.RUNNING
    assert counts_run["completed_items"] == 1
    assert counts_run["running_items"] == 1

    st_stopping, _ = compute_job_rollup([ItemStatus.RUNNING, ItemStatus.COMPLETED], stopping=True)
    assert st_stopping == JobStatus.STOPPING

    st_stopped, _ = compute_job_rollup(
        [ItemStatus.COMPLETED, ItemStatus.CANCELLED], stopped=True
    )
    assert st_stopped == JobStatus.STOPPED

    st_partial, _ = compute_job_rollup(
        [ItemStatus.COMPLETED, ItemStatus.FAILED, ItemStatus.CANCELLED],
        breaker_tripped=True,
    )
    assert st_partial == JobStatus.PARTIAL_FAILED

    st_failed, _ = compute_job_rollup(
        [ItemStatus.FAILED, ItemStatus.CANCELLED],
        breaker_tripped=True,
    )
    assert st_failed == JobStatus.FAILED


@pytest.mark.asyncio
async def test_non_destructive_default_decoupled_csv_and_redacted_snapshot(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        secret_key = "sk-super-secret-live-token-12345"
        _seed_provider_settings(
            api_key=secret_key,
            extra={"rename": True, "auto_foldering": True, "workers": 2},
        )

        in_dir = tmp_path / "input"
        out_dir = tmp_path / "output"
        img1 = _create_sample_jpg(in_dir / "photo_one.jpg", color=(10, 80, 120))
        img2 = _create_sample_jpg(in_dir / "photo_two.jpg", color=(40, 90, 140))

        # Return identical sanitized title for both files so rename triggers collision " (1)"
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=_chat_completion_payload("Golden Mountain Sunrise"),
                request=request,
            )

        exif_calls: list[Path] = []

        async def fake_embed(file_path: Path | str, metadata: Any, **_kwargs) -> ExifWriteResult:
            exif_calls.append(Path(file_path))
            return ExifWriteResult(
                ok=True,
                status=ExifStatus.OK,
                profile="xmp_iptc",
                args_count=6,
            )

        monkeypatch.setattr(exif_service, "embed_metadata", fake_embed)
        monkeypatch.setattr(
            "app.services.pipeline_service.embed_metadata",
            fake_embed,
        )

        queue = QueueService(transport=httpx.MockTransport(handler))
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None
        assert secret_key not in job.settings_snapshot_json

        finished = await queue.run_job(job.id)
        assert finished.status == JobStatus.COMPLETED
        assert finished.completed_items == 2
        assert finished.failed_items == 0

        # Non-destructive default: original files MUST remain intact
        assert img1.is_file()
        assert img2.is_file()

        # Copied into Images/ with collision-safe rename, while CSV Title stays decoupled
        copied = sorted((out_dir / "Images").glob("*.jpg"))
        assert len(copied) == 2
        assert {p.name for p in copied} == {
            "Golden Mountain Sunrise.jpg",
            "Golden Mountain Sunrise (1).jpg",
        }
        assert len(exif_calls) == 2

        as_rows = _read_csv_rows(out_dir / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["adobe_stock"])
        assert len(as_rows) == 3
        assert as_rows[1][1] == "Golden Mountain Sunrise."
        assert "(1)" not in as_rows[2][1]
        assert (out_dir / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["shutterstock"]).is_file()
        assert (out_dir / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["miricanvas"]).is_file()
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_opt_in_original_cleanup_requires_verified_exif_and_csv(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(extra={"move_processed_originals": True})

        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=_chat_completion_payload("Alpine Valley Panorama"),
                request=request,
            )

        # Case 1: CSV PermissionError -> MUST NOT delete originals
        in_locked = tmp_path / "in_locked"
        out_locked = tmp_path / "out_locked"
        src_locked = _create_sample_jpg(in_locked / "locked.jpg")

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc", args_count=5)

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        real_replace = os.replace

        def fail_csv_replace(src, dst) -> None:
            if Path(dst).name == PLATFORM_FILENAMES["adobe_stock"]:
                raise PermissionError("Locked in Excel")
            real_replace(src, dst)

        monkeypatch.setattr(os, "replace", fail_csv_replace)

        queue = QueueService(transport=httpx.MockTransport(handler))
        job1 = queue.create_job(str(in_locked), str(out_locked))
        assert job1.id is not None
        res1 = await queue.run_job(job1.id)
        assert res1.completed_items == 1
        assert "CSV export failed" in (res1.error_message or "")
        assert src_locked.is_file()

        # Case 2: EXIF failed -> MUST NOT delete original even when CSV succeeds
        monkeypatch.setattr(os, "replace", real_replace)
        in_exif_fail = tmp_path / "in_exif_fail"
        out_exif_fail = tmp_path / "out_exif_fail"
        src_exif_fail = _create_sample_jpg(in_exif_fail / "exif_fail.jpg")

        async def fake_embed_fail(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(
                ok=False,
                status=ExifStatus.FAILED,
                profile="xmp_iptc",
                error="ExifTool failed",
            )

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_fail)
        job2 = queue.create_job(str(in_exif_fail), str(out_exif_fail))
        assert job2.id is not None
        await queue.run_job(job2.id)
        assert src_exif_fail.is_file()

        # Case 3: Copy + EXIF ok + DB commit + all 6 CSVs ok -> opt-in deletes original safely
        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)
        in_ok = tmp_path / "in_ok"
        out_ok = tmp_path / "out_ok"
        src_ok = _create_sample_jpg(in_ok / "cleanup_ok.jpg")

        job3 = queue.create_job(str(in_ok), str(out_ok))
        assert job3.id is not None
        res3 = await queue.run_job(job3.id)
        assert res3.status == JobStatus.COMPLETED
        assert not src_ok.exists()
        assert (out_ok / "cleanup_ok.jpg").is_file()
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_circuit_breaker_trips_on_3_consecutive_and_immediate_fatal_401(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(extra={"auto_retry": False, "workers": 1})

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        # Case 1: 1st fail -> 2nd success resets streak -> 3 consecutive fails trip breaker; file 6 skipped/cancelled
        in_dir = tmp_path / "in_breaker"
        out_dir = tmp_path / "out_breaker"
        for idx in range(1, 7):
            _create_sample_jpg(in_dir / f"asset_{idx}.jpg")

        call_num = 0

        def transient_handler(request: httpx.Request) -> httpx.Response:
            nonlocal call_num
            call_num += 1
            if call_num == 2:
                return httpx.Response(
                    200,
                    json=_chat_completion_payload("Recovered Second Asset"),
                    request=request,
                )
            return httpx.Response(200, json={"choices": [{"message": {"content": "not json"}}]}, request=request)

        queue = QueueService(
            transport=httpx.MockTransport(transient_handler),
            consecutive_failure_threshold=3,
            max_auto_retries=0,
        )
        job1 = queue.create_job(str(in_dir), str(out_dir))
        assert job1.id is not None
        res1 = await queue.run_job(job1.id)

        assert call_num == 5
        assert res1.status == JobStatus.PARTIAL_FAILED
        assert res1.completed_items == 1
        assert res1.failed_items == 4
        assert res1.cancelled_items == 1

        with Session(get_engine()) as session:
            items = session.exec(
                select(JobItem).where(JobItem.job_id == job1.id).order_by(JobItem.id)
            ).all()
            assert items[5].status == ItemStatus.CANCELLED
            assert items[5].error_code == "CIRCUIT_BREAKER_OPEN"

        breaker_events = [e for e in get_recent_events("jobs") if e.get("type") == "circuit_breaker"]
        assert len(breaker_events) == 1
        assert breaker_events[0]["fatal"] is False

        # Case 2: Fatal 401 trips immediately on item 1 with zero retries and cancels rest
        clear_event_history()
        in_fatal = tmp_path / "in_fatal"
        out_fatal = tmp_path / "out_fatal"
        for idx in range(1, 4):
            _create_sample_jpg(in_fatal / f"fatal_{idx}.jpg")

        fatal_calls = 0

        def fatal_handler(request: httpx.Request) -> httpx.Response:
            nonlocal fatal_calls
            fatal_calls += 1
            return httpx.Response(401, json={"error": {"message": "Invalid API key"}}, request=request)

        fatal_queue = QueueService(
            transport=httpx.MockTransport(fatal_handler),
            consecutive_failure_threshold=3,
        )
        job2 = fatal_queue.create_job(str(in_fatal), str(out_fatal))
        assert job2.id is not None
        res2 = await fatal_queue.run_job(job2.id)

        assert fatal_calls == 1
        assert res2.status == JobStatus.FAILED
        assert res2.failed_items == 1
        assert res2.cancelled_items == 2
        assert "Fatal Stop (401):" in (res2.error_message or "")

        fatal_events = [e for e in get_recent_events("jobs") if e.get("type") == "circuit_breaker"]
        assert len(fatal_events) == 1
        assert fatal_events[0]["fatal"] is True
        assert fatal_events[0]["error_code"] == "API_KEY_INVALID"
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_graceful_vs_force_stop_and_partial_retry(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(extra={"auto_retry": False, "workers": 1})

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        # 1. Graceful Stop: finishes active item 1, cancels items 2 & 3, writes CSV for item 1
        in_graceful = tmp_path / "in_graceful"
        out_graceful = tmp_path / "out_graceful"
        for idx in range(1, 4):
            _create_sample_jpg(in_graceful / f"g_{idx}.jpg")

        first_started = asyncio.Event()
        release_first = asyncio.Event()

        class ControlledTransport(httpx.AsyncBaseTransport):
            def __init__(self) -> None:
                self.calls = 0

            async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
                self.calls += 1
                if self.calls == 1:
                    first_started.set()
                    await release_first.wait()
                return httpx.Response(
                    200,
                    json=_chat_completion_payload(f"Graceful Asset {self.calls}"),
                    request=request,
                )

        g_transport = ControlledTransport()
        g_queue = QueueService(transport=g_transport)
        g_job = g_queue.create_job(str(in_graceful), str(out_graceful))
        assert g_job.id is not None

        task = g_queue.start_job(g_job.id)
        await first_started.wait()
        await g_queue.stop_job(g_job.id, mode="graceful")
        release_first.set()
        g_done = await task

        assert g_transport.calls == 1
        assert g_done.status == JobStatus.STOPPED
        assert g_done.completed_items == 1
        assert g_done.cancelled_items == 2
        as_rows = _read_csv_rows(out_graceful / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["adobe_stock"])
        assert len(as_rows) == 2

        # 2. Force Stop: aborts slow active item immediately as CANCELLED
        in_force = tmp_path / "in_force"
        out_force = tmp_path / "out_force"
        _create_sample_jpg(in_force / "slow.jpg")

        slow_started = asyncio.Event()

        class HangingTransport(httpx.AsyncBaseTransport):
            async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
                slow_started.set()
                await asyncio.sleep(10)
                return httpx.Response(200, json=_chat_completion_payload("Never"), request=request)

        f_queue = QueueService(transport=HangingTransport())
        f_job = f_queue.create_job(str(in_force), str(out_force))
        assert f_job.id is not None
        f_task = f_queue.start_job(f_job.id)
        await slow_started.wait()
        await f_queue.stop_job(f_job.id, mode="force")
        f_done = await asyncio.wait_for(f_task, timeout=2.0)

        assert f_done.status == JobStatus.STOPPED
        assert f_done.cancelled_items == 1
        assert f_done.completed_items == 0

        # 3. Partial Retry: retries ONLY failed item, skips completed item, exports both to CSV
        in_retry = tmp_path / "in_retry"
        out_retry = tmp_path / "out_retry"
        _create_sample_jpg(in_retry / "item_1.jpg")
        _create_sample_jpg(in_retry / "item_2.jpg")

        retry_state = {"calls": 0, "fail_second": True}

        def retry_handler(request: httpx.Request) -> httpx.Response:
            retry_state["calls"] += 1
            if retry_state["fail_second"] and retry_state["calls"] == 2:
                return httpx.Response(500, json={"error": {"message": "transient"}}, request=request)
            return httpx.Response(
                200,
                json=_chat_completion_payload(f"Retry Success {retry_state['calls']}"),
                request=request,
            )

        class FastAiClient(QueueService):
            pass

        r_queue = FastAiClient(
            transport=httpx.MockTransport(retry_handler),
            sleep_fn=lambda _d, _c: asyncio.sleep(0),
            max_auto_retries=0,
        )
        r_job = r_queue.create_job(str(in_retry), str(out_retry))
        assert r_job.id is not None
        # Disable internal client retries by overriding via ai_client_factory for exact 1-call fail
        from app.core.ai_client import AsyncAiClient

        r_queue._ai_client_factory = lambda cfg: AsyncAiClient(
            provider=cfg.provider,
            model=cfg.model,
            base_url=cfg.custom_base_url,
            api_keys=cfg.api_keys,
            max_retries=0,
            transport=httpx.MockTransport(retry_handler),
        )
        first_run = await r_queue.run_job(r_job.id)
        assert first_run.status == JobStatus.PARTIAL_FAILED
        assert first_run.completed_items == 1
        assert first_run.failed_items == 1
        assert retry_state["calls"] == 2

        # Now retry failed items only; item_1 MUST NOT trigger another AI call
        retry_state["fail_second"] = False
        retried_job = await r_queue.retry_failed_items(r_job.id, wait=True)
        assert retried_job.status == JobStatus.COMPLETED
        assert retried_job.completed_items == 2
        assert retried_job.failed_items == 0
        assert retry_state["calls"] == 3  # Only 1 additional call for item_2!

        with Session(get_engine()) as session:
            db_items = session.exec(
                select(JobItem).where(JobItem.job_id == r_job.id).order_by(JobItem.id)
            ).all()
            assert db_items[0].retry_count == 0
            assert db_items[1].retry_count == 1
            assert db_items[1].status == ItemStatus.COMPLETED

        retry_csv = _read_csv_rows(out_retry / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["adobe_stock"])
        assert len(retry_csv) == 3
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_retry_failed_honors_provider_and_model_override(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(
            provider="OpenAI",
            model="test-openai-model",
            api_key="sk-openai-initial-1111",
            extra={
                "auto_retry": False,
                "workers": 1,
                "selected_model_by_provider": {
                    "OpenAI": "test-openai-model",
                    "KoboiLLM": "test-koboillm-model",
                },
                "api_keys_by_provider": {
                    "OpenAI": [encrypt_secret_for_storage("sk-openai-initial-1111")],
                    "KoboiLLM": [encrypt_secret_for_storage("kb-koboillm-override-2222")],
                },
            },
        )

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        in_dir = tmp_path / "in_override"
        out_dir = tmp_path / "out_override"
        _create_sample_jpg(in_dir / "retry_override.jpg")

        observed_calls: list[dict[str, Any]] = []
        fail_first = {"flag": True}

        def handler(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content.decode("utf-8"))
            observed_calls.append(
                {
                    "url": str(request.url),
                    "auth": request.headers.get("authorization"),
                    "model": body.get("model"),
                }
            )
            if fail_first["flag"]:
                fail_first["flag"] = False
                return httpx.Response(
                    401,
                    json={"error": {"message": "bad openai key"}},
                    request=request,
                )
            return httpx.Response(
                200,
                json=_chat_completion_payload("Recovered Via Groq Override"),
                request=request,
            )

        queue = QueueService(
            transport=httpx.MockTransport(handler),
            max_auto_retries=0,
        )
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None

        first_done = await queue.run_job(job.id)
        assert first_done.status == JobStatus.FAILED
        assert observed_calls[0]["model"] == "test-openai-model"
        assert "api.openai.com" in observed_calls[0]["url"]

        # Retry with provider override only (no explicit model): resolves selected_model_by_provider["KoboiLLM"]
        retried = await queue.retry_failed_items(
            job.id,
            settings_override={"provider": "KoboiLLM"},
            wait=True,
        )
        assert retried.status == JobStatus.COMPLETED
        assert retried.provider == "KoboiLLM"
        assert retried.model == "test-koboillm-model"
        assert observed_calls[1]["model"] == "test-koboillm-model"
        assert "api.koboillm.com/v1" in observed_calls[1]["url"]
        assert observed_calls[1]["auth"] == "Bearer kb-koboillm-override-2222"
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_queue_emits_granular_pipeline_steps_and_clears_on_terminal(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(extra={"workers": 1, "auto_retry": False, "auto_export_csv": False})

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        in_dir = tmp_path / "in_steps"
        out_dir = tmp_path / "out_steps"
        _create_sample_jpg(in_dir / "step_photo.jpg")
        (in_dir / "loop.gif").write_bytes(b"GIF89a")
        _discovered, gif_only_inv = discover_media_files(in_dir)
        # Verify GIF counts as video without marking requires_ffmpeg=True unless another video is present
        assert gif_only_inv["videos"] == 1
        assert gif_only_inv["requires_ffmpeg"] is False
        (in_dir / "clip.mpg").write_bytes(b"mpg")
        _discovered2, mpg_inv = discover_media_files(in_dir)
        assert mpg_inv["requires_ffmpeg"] is True
        (in_dir / "loop.gif").unlink()
        (in_dir / "clip.mpg").unlink()

        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=_chat_completion_payload("Granular Step Landscape"),
                request=request,
            )

        queue = QueueService(
            transport=httpx.MockTransport(handler),
            max_auto_retries=0,
        )
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None

        clear_event_history()
        done_job = await queue.run_job(job.id)
        assert done_job.status == JobStatus.COMPLETED

        item_updates = [
            evt
            for evt in get_recent_events("jobs")
            if evt.get("type") == "item_update" and evt.get("job_id") == job.id
        ]
        running_steps = [
            evt.get("pipeline_step")
            for evt in item_updates
            if evt.get("status") == ItemStatus.RUNNING.value and evt.get("pipeline_step") is not None
        ]
        assert running_steps == [
            "prepare_media",
            "ai_completion",
            "sanitize",
            "copy_output",
            "embed_exif",
        ]
        assert item_updates[0]["status"] == ItemStatus.RUNNING.value
        assert item_updates[0]["pipeline_step"] is None
        assert item_updates[-1]["status"] == ItemStatus.COMPLETED.value
        assert item_updates[-1]["pipeline_step"] is None
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_custom_priority_bounds_override_race_and_prompt_wiring(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(
            extra={
                "priority": "Custom",
                "title_min_words": 6,
                "title_max_chars": 180,
                "desc_min_words": 6,
                "desc_max_chars": 180,
                "custom_title_min": 6,
                "custom_title_max": 180,
                "custom_desc_min": 6,
                "custom_desc_max": 180,
                "keyword_count": 49,
                "auto_export_csv": False,
            }
        )

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        in_dir = tmp_path / "in_custom_race"
        out_dir = tmp_path / "out_custom_race"
        _create_sample_jpg(in_dir / "beacon.jpg")

        captured_messages: list[dict[str, Any]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            payload = json.loads(request.content.decode("utf-8"))
            captured_messages.extend(payload.get("messages") or [])
            ai_json = {
                "title": "Dramatic Coastal Lighthouse Beam Shining Through Heavy Ocean Storm Clouds Over Crashing Waves And Rocky Harbor",
                "description": "Moody commercial seascape photograph of a historic coastal lighthouse illuminating stormy ocean waves, harbor jetty, and dark dramatic storm sky at twilight.",
                "keywords": [f"tag{i}" for i in range(25)] + ["Harbor"],
                "adobe_stock_category": "11",
                "shutterstock_category": "Nature",
            }
            return httpx.Response(
                200,
                json={
                    "id": "chatcmpl-custom",
                    "model": "test-vision-model",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": json.dumps(ai_json)},
                        }
                    ],
                },
                request=request,
            )

        queue = QueueService(transport=httpx.MockTransport(handler), max_auto_retries=0)
        ui_override = {
            "priority": "Custom",
            "title_min_words": 9,
            "title_max_chars": 95,
            "desc_min_words": 11,
            "desc_max_chars": 140,
            "keyword_count": 18,
            "hint": "coastal lighthouse",
            "inject_keywords": "beacon, harbor",
            "custom_instruction": "Emphasize dramatic storm light",
        }
        job = queue.create_job(str(in_dir), str(out_dir), settings_override=ui_override)
        assert job.id is not None

        done_job = await queue.run_job(job.id, settings_override=ui_override)
        assert done_job.status == JobStatus.COMPLETED

        sys_text = str(captured_messages[0]["content"])
        user_content = captured_messages[1]["content"]
        user_text = " ".join(
            part.get("text", "") for part in user_content if isinstance(part, dict)
        )
        assert "23 unique tags" in sys_text
        assert "minimum 9 words, maximum 95 characters" in user_text
        assert "minimum 11 words, maximum 140 characters" in user_text
        assert "coastal lighthouse" in user_text
        assert "beacon, harbor" in user_text
        assert "Emphasize dramatic storm light" in user_text

        with Session(get_engine()) as session:
            item = session.exec(select(JobItem).where(JobItem.job_id == job.id)).one()
            assert len(item.title) <= 95
            assert len(item.description) <= 140
            kws = json.loads(item.keywords_json)
            assert len(kws) == 18
            assert kws[:2] == ["beacon", "harbor"]
            assert [k.lower() for k in kws].count("harbor") == 1
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_auto_export_csv_with_zero_platforms_emits_warning_and_ws_event(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(
            extra={
                "auto_export_csv": True,
                "csv_export_platforms": [],
            }
        )

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        in_dir = tmp_path / "in_zero_csv"
        out_dir = tmp_path / "out_zero_csv"
        _create_sample_jpg(in_dir / "scene.jpg")

        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=_chat_completion_payload("Quiet Desert Dunes"),
                request=request,
            )

        queue = QueueService(transport=httpx.MockTransport(handler), max_auto_retries=0)
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None

        clear_event_history()
        done_job = await queue.run_job(job.id)
        assert done_job.status == JobStatus.COMPLETED
        assert not (out_dir / DEFAULT_CSV_SUBDIR).exists()

        csv_events = [
            evt
            for evt in get_recent_events("jobs")
            if evt.get("type") == "csv_export" and evt.get("job_id") == job.id
        ]
        assert len(csv_events) == 1
        assert csv_events[0]["ok"] is True
        assert csv_events[0]["skipped"] is True
        assert csv_events[0]["reason"] == "NO_PLATFORMS_SELECTED"
        assert csv_events[0]["exported_files"] == {}

        log_path = get_job_log_path(done_job.job_uid, done_job.label)
        assert log_path.is_file()
        log_text = log_path.read_text(encoding="utf-8")
        assert "[WARNING]" in log_text
        assert "0 platforms are selected" in log_text
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_addendum7_workers_100_db_job_id_logs_and_cancelled_collapse(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        from app.services.pipeline_service import build_pipeline_config

        cfg_max = build_pipeline_config({"workers": 100})
        assert cfg_max.workers == 100
        cfg_clamped = build_pipeline_config({"workers": 999})
        assert cfg_clamped.workers == 100

        _seed_provider_settings(extra={"workers": 100, "auto_retry": False, "auto_export_csv": False})

        async def fake_embed_ok(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_ok)

        in_dir = tmp_path / "in_log_collapse"
        out_dir = tmp_path / "out_log_collapse"
        for idx in range(4):
            _create_sample_jpg(in_dir / f"shot_{idx}.jpg")

        queue = QueueService(
            transport=httpx.MockTransport(
                lambda req: httpx.Response(200, json=_chat_completion_payload("Log Polish Studio"), request=req)
            ),
            max_auto_retries=0,
        )
        job1 = queue.create_job(str(in_dir), str(out_dir))
        assert job1.id is not None

        clear_event_history()
        done_job = await queue.run_job(job1.id)
        assert done_job.status == JobStatus.COMPLETED

        log_events = [
            evt
            for evt in get_recent_events("jobs")
            if evt.get("type") == "log" and evt.get("db_job_id") == job1.id
        ]
        assert any(
            evt.get("level") == "SUCCESS" and "(metadata + EXIF embedded)." in str(evt.get("message", ""))
            for evt in log_events
        )
        assert any(
            evt.get("level") == "SUCCESS"
            and str(evt.get("message", "")).startswith(f"Job #{job1.id} completed successfully (4/4 completed).")
            for evt in log_events
        )

        # Second job: simulate graceful stop after 1st AI completion so remaining queued items collapse
        in_dir2 = tmp_path / "in_stop_collapse"
        out_dir2 = tmp_path / "out_stop_collapse"
        for idx in range(5):
            _create_sample_jpg(in_dir2 / f"stop_{idx}.jpg")

        with Session(get_engine()) as session:
            row = session.exec(select(AppSetting).where(AppSetting.key == "workers")).one()
            row.value = "1"
            session.add(row)
            session.commit()

        job2 = queue.create_job(str(in_dir2), str(out_dir2))
        assert job2.id is not None

        stop_triggered = False

        def stop_handler(req: httpx.Request) -> httpx.Response:
            nonlocal stop_triggered
            if not stop_triggered:
                stop_triggered = True
                runtime = queue2._active_runtime
                if runtime is not None and runtime.job_id == job2.id:
                    runtime.stop_mode = "graceful"
                    runtime.graceful_stop_event.set()
            return httpx.Response(200, json=_chat_completion_payload("Stopped Shot"), request=req)

        queue2 = QueueService(transport=httpx.MockTransport(stop_handler), max_auto_retries=0)
        clear_event_history()
        stopped_job = await queue2.run_job(job2.id)
        assert stopped_job.status == JobStatus.STOPPED
        assert stopped_job.cancelled_items >= 1

        job2_logs = [
            evt
            for evt in get_recent_events("jobs")
            if evt.get("type") == "log" and evt.get("db_job_id") == job2.id
        ]
        cancelled_ui_logs = [
            evt for evt in job2_logs if "Cancelled " in str(evt.get("message", ""))
        ]
        assert len(cancelled_ui_logs) == 1
        assert f"pending/in-flight item(s) for job #{job2.id}" in str(cancelled_ui_logs[0].get("message", ""))
        assert any(
            f"Job #{job2.id} stopped (" in str(evt.get("message", ""))
            for evt in job2_logs
        )

        debug_log = get_debug_log_path()
        assert debug_log.is_file()
        assert "Cancelled queued item" in debug_log.read_text(encoding="utf-8")
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_addendum8_mature_nudity_editorial_preflight_and_humanized_exif_logs(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        from app.services.pipeline_service import build_pipeline_config

        queue_guard = QueueService(max_auto_retries=0)
        bad_cfg = build_pipeline_config(
            {
                "provider": "OpenAI",
                "model": "test-vision-model",
                "api_keys_by_provider": {"OpenAI": ["sk-test-queue-secret-9999"]},
                "output_dir": str(tmp_path / "out_guard"),
                "editorial_content": True,
                "editorial_location": "   ",
                "editorial_date": "2026-12-01",
            }
        )
        ok_guard, code_guard, msg_guard = queue_guard._preflight_runtime_config(bad_cfg)
        assert ok_guard is False
        assert code_guard == "EDITORIAL_METADATA_REQUIRED"
        assert "Editorial Content" in (msg_guard or "")

        _seed_provider_settings(
            extra={
                "auto_retry": False,
                "auto_export_csv": True,
                "csv_export_platforms": ["shutterstock", "depositphotos", "vecteezy"],
                "auto_detect_mature_nudity": True,
                "editorial_content": True,
                "editorial_location": "Jakarta, Indonesia",
                "editorial_date": "2026-12-01",
            }
        )

        in_dir = tmp_path / "in_addendum8"
        out_dir = tmp_path / "out_addendum8"
        _create_sample_jpg(in_dir / "street.jpg")
        svg_path = in_dir / "banner.svg"
        svg_path.parent.mkdir(parents=True, exist_ok=True)
        svg_path.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60">'
            '<rect width="80" height="60" fill="#14b8a6"/></svg>',
            encoding="utf-8",
        )

        async def fake_embed_realish(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            if Path(file_path).suffix.lower() == ".svg":
                return ExifWriteResult(
                    ok=True,
                    status=ExifStatus.SKIPPED_UNSUPPORTED,
                    profile="csv_only",
                )
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_realish)

        def handler(request: httpx.Request) -> httpx.Response:
            body = {
                "title": "Action Festival Crowd At Dusk",
                "description": "Commuters gathered outside historic city hall",
                "keywords": ["street", "festival", "dusk", "city"],
                "adobe_stock_category": "21",
                "shutterstock_category": "Arts",
                "is_mature_content": True,
                "is_nudity": False,
            }
            return httpx.Response(
                200,
                json={
                    "id": "chatcmpl-add8",
                    "model": "test-vision-model",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": json.dumps(body)},
                        }
                    ],
                },
                request=request,
            )

        queue = QueueService(transport=httpx.MockTransport(handler), max_auto_retries=0)
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None

        clear_event_history()
        done_job = await queue.run_job(job.id)
        assert done_job.status == JobStatus.COMPLETED

        with Session(get_engine()) as session:
            items = session.exec(select(JobItem).where(JobItem.job_id == job.id).order_by(JobItem.id)).all()
            assert len(items) == 2
            for item in items:
                assert item.description == "Commuters gathered outside historic city hall."
                assert item.shutterstock_category == "Arts"
                meta = json.loads(item.platform_meta_json)
                assert meta == {
                    "shutterstock_mature": "yes",
                    "depositphotos_nudity": "no",
                    "shutterstock_editorial": "yes",
                    "depositphotos_editorial": "yes",
                    "vecteezy_license": "editorial",
                    "shutterstock_editorial_location": "Jakarta, Indonesia",
                    "shutterstock_editorial_date": "2026-12-01",
                }

        ss_rows = _read_csv_rows(out_dir / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["shutterstock"])
        assert len(ss_rows) == 2
        assert (
            ss_rows[1][1]
            == "Jakarta, Indonesia - December 1 2026: Commuters gathered outside historic city hall."
        )
        assert ss_rows[1][3:] == ["Arts", "yes", "yes", "no"]

        vz_rows = _read_csv_rows(out_dir / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["vecteezy"])
        assert vz_rows[1][2] == "Commuters gathered outside historic city hall."
        assert vz_rows[1][4] == "editorial"

        log_events = [
            evt
            for evt in get_recent_events("jobs")
            if evt.get("type") == "log" and evt.get("db_job_id") == job.id
        ]
        assert any("EXIF skipped (unsupported format)" in str(evt.get("message", "")) for evt in log_events)
        assert not any("skipped_unsupported" in str(evt.get("message", "")) for evt in log_events)

        ws_updates = [
            evt
            for evt in get_recent_events("jobs")
            if evt.get("type") == "item_update" and evt.get("status") == "completed"
        ]
        assert len(ws_updates) == 2
        assert all(
            evt.get("platform_meta", {}).get("shutterstock_editorial") == "yes"
            for evt in ws_updates
        )
    finally:
        reset_engine()
        reset_settings_cache()


def test_error_classification_splits_job_fatal_and_item_fatal() -> None:
    from app.core.errors import (
        FATAL_AI_ERROR_CODES,
        ITEM_FATAL_AI_ERROR_CODES,
        JOB_FATAL_AI_ERROR_CODES,
        is_fatal_ai_error,
        is_item_fatal_ai_error,
        is_job_fatal_ai_error,
        is_non_retryable_ai_error,
        is_retryable_ai_error,
    )

    assert FATAL_AI_ERROR_CODES == JOB_FATAL_AI_ERROR_CODES
    assert JOB_FATAL_AI_ERROR_CODES.isdisjoint(ITEM_FATAL_AI_ERROR_CODES)
    expected_item_fatal = frozenset(
        {
            "MODEL_REFUSAL",
            "IMAGE_NOT_FOUND",
            "UNSUPPORTED_IMAGE_FORMAT",
        }
    )
    assert expected_item_fatal == ITEM_FATAL_AI_ERROR_CODES

    for code in ("API_KEY_INVALID", "PAYMENT_REQUIRED", "MODEL_NOT_FOUND", "SSRF_BLOCKED"):
        assert is_fatal_ai_error(code) is True
        assert is_job_fatal_ai_error(code) is True
        assert is_item_fatal_ai_error(code) is False
        assert is_non_retryable_ai_error(code) is True
        assert is_retryable_ai_error(code) is False

    for code in ("MODEL_REFUSAL", "IMAGE_NOT_FOUND", "UNSUPPORTED_IMAGE_FORMAT"):
        assert is_fatal_ai_error(code) is False
        assert is_job_fatal_ai_error(code) is False
        assert is_item_fatal_ai_error(code) is True
        assert is_non_retryable_ai_error(code) is True
        assert is_retryable_ai_error(code) is False


@pytest.mark.asyncio
async def test_move_processed_originals_verifies_per_item_csv_and_skips_force_stop(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        # Case 1: Mixed batch (.jpg + .png) with Shutterstock only -> .png is never written to CSV and MUST stay on disk.
        _seed_provider_settings(
            extra={
                "move_processed_originals": True,
                "auto_export_csv": True,
                "csv_export_platforms": ["shutterstock"],
                "workers": 1,
                "auto_retry": False,
            }
        )

        def ok_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=_chat_completion_payload("Mixed Format Studio Asset"),
                request=request,
            )

        async def fake_embed(file_path: Path | str, *_args, **_kwargs) -> ExifWriteResult:
            if Path(file_path).suffix.lower() == ".png":
                return ExifWriteResult(ok=True, status=ExifStatus.SKIPPED_CSV_ONLY, profile="png_xmp")
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed)

        in_mixed = tmp_path / "in_mixed"
        out_mixed = tmp_path / "out_mixed"
        src_jpg = _create_sample_jpg(in_mixed / "alpha.jpg")
        src_png = in_mixed / "beta.png"
        src_png.parent.mkdir(parents=True, exist_ok=True)
        img_png = Image.new("RGBA", (64, 48), color=(10, 140, 120, 255))
        try:
            img_png.save(src_png, format="PNG")
        finally:
            img_png.close()

        queue = QueueService(transport=httpx.MockTransport(ok_handler), max_auto_retries=0)
        job_mixed = queue.create_job(str(in_mixed), str(out_mixed))
        assert job_mixed.id is not None

        clear_event_history()
        res_mixed = await queue.run_job(job_mixed.id)
        assert res_mixed.status == JobStatus.COMPLETED
        assert res_mixed.completed_items == 2

        # alpha.jpg WAS written to shutterstock_export.csv -> safe to remove original
        assert not src_jpg.exists()
        assert (out_mixed / "alpha.jpg").is_file()
        # beta.png was NOT supported by Shutterstock -> MUST remain intact on disk
        assert src_png.is_file()
        assert (out_mixed / "beta.png").is_file()

        ss_rows = _read_csv_rows(out_mixed / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["shutterstock"])
        assert len(ss_rows) == 2
        assert ss_rows[1][0] == "alpha.jpg"

        mixed_logs = [
            str(evt.get("message", ""))
            for evt in get_recent_events("jobs")
            if evt.get("type") == "log" and evt.get("db_job_id") == job_mixed.id
        ]
        assert any("beta.png" in msg and "not written to any verified exported CSV" in msg for msg in mixed_logs)

        # Case 2: Force Stop mid-batch after item 1 completes -> MUST skip source cleanup completely.
        in_force = tmp_path / "in_force_cleanup"
        out_force = tmp_path / "out_force_cleanup"
        src_first = _create_sample_jpg(in_force / "a_first.jpg")
        src_second = _create_sample_jpg(in_force / "b_second.jpg")

        second_started = asyncio.Event()

        class ForceMidBatchTransport(httpx.AsyncBaseTransport):
            def __init__(self) -> None:
                self.calls = 0

            async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
                self.calls += 1
                if self.calls == 1:
                    return httpx.Response(
                        200,
                        json=_chat_completion_payload("First Before Force Stop"),
                        request=request,
                    )
                second_started.set()
                await asyncio.sleep(10)
                return httpx.Response(200, json=_chat_completion_payload("Never"), request=request)

        force_queue = QueueService(transport=ForceMidBatchTransport(), max_auto_retries=0)
        job_force = force_queue.create_job(str(in_force), str(out_force))
        assert job_force.id is not None

        clear_event_history()
        task = force_queue.start_job(job_force.id)
        await asyncio.wait_for(second_started.wait(), timeout=5.0)
        await force_queue.stop_job(job_force.id, mode="force")
        res_force = await asyncio.wait_for(task, timeout=3.0)

        assert res_force.status == JobStatus.STOPPED
        assert res_force.completed_items == 1
        assert res_force.cancelled_items == 1
        # CSV exported for completed item 1, yet Force Stop MUST suppress original deletion.
        assert (out_force / DEFAULT_CSV_SUBDIR / PLATFORM_FILENAMES["shutterstock"]).is_file()
        assert src_first.is_file()
        assert src_second.is_file()

        force_logs = [
            str(evt.get("message", ""))
            for evt in get_recent_events("jobs")
            if evt.get("type") == "log" and evt.get("db_job_id") == job_force.id
        ]
        assert any("Force Stop" in msg and "Preserved original source files" in msg for msg in force_logs)
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_item_fatal_errors_isolated_from_circuit_breaker_and_exif_category_humanized(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.core.errors import AiClientError
    from app.services import pipeline_service
    from app.services.queue_service import (
        _EXIF_ERROR_CATEGORY_LABELS,
        _EXIF_STATUS_LABELS,
        _humanize_exif_status,
    )

    # Verify dead error_category keys were moved out of _EXIF_STATUS_LABELS cleanly
    for cat in ("format_mismatch", "read_only_or_locked", "corrupted_container"):
        assert cat not in _EXIF_STATUS_LABELS
        assert cat in _EXIF_ERROR_CATEGORY_LABELS
    assert _humanize_exif_status("exif_failed", "format_mismatch") == "EXIF write failed: format mismatch"
    assert (
        _humanize_exif_status("exif_failed", "read_only_or_locked")
        == "EXIF write failed: file read-only or locked"
    )
    assert (
        _humanize_exif_status("exif_failed", "corrupted_container")
        == "EXIF write failed: corrupted file container"
    )

    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(
            extra={
                "auto_retry": True,
                "workers": 1,
                "auto_export_csv": False,
            }
        )

        in_dir = tmp_path / "in_item_fatal"
        out_dir = tmp_path / "out_item_fatal"
        for name in ("01_refused.jpg", "02_refused.jpg", "03_missing_preview.jpg", "04_valid.jpg"):
            _create_sample_jpg(in_dir / name)

        real_build_messages = pipeline_service.build_vision_messages
        build_calls = 0

        def flaky_build_messages(
            system_prompt: str,
            user_prompt: str,
            images: Any = None,
            **kwargs: Any,
        ) -> list[dict[str, Any]]:
            nonlocal build_calls
            build_calls += 1
            if build_calls == 3:
                raise AiClientError(
                    "Prepared preview disappeared before encoding",
                    code="IMAGE_NOT_FOUND",
                )
            return real_build_messages(system_prompt, user_prompt, images=images, **kwargs)

        monkeypatch.setattr(pipeline_service, "build_vision_messages", flaky_build_messages)

        http_calls = 0

        def refusal_then_ok_handler(request: httpx.Request) -> httpx.Response:
            nonlocal http_calls
            http_calls += 1
            if http_calls <= 2:
                return httpx.Response(
                    200,
                    json={
                        "id": f"chatcmpl-refuse-{http_calls}",
                        "model": "test-vision-model",
                        "choices": [
                            {
                                "index": 0,
                                "finish_reason": "content_filter",
                                "message": {
                                    "role": "assistant",
                                    "content": "",
                                    "refusal": "Policy refusal for editorial content.",
                                },
                            }
                        ],
                    },
                    request=request,
                )
            return httpx.Response(
                200,
                json=_chat_completion_payload("Valid Fourth Stock Photo"),
                request=request,
            )

        async def fake_embed_format_mismatch(
            file_path: Path | str, *_args, **_kwargs
        ) -> ExifWriteResult:
            return ExifWriteResult(
                ok=False,
                status=ExifStatus.FAILED,
                profile="xmp_iptc",
                error="Format mismatch: file header is PNG.",
                error_category="format_mismatch",
            )

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed_format_mismatch)

        # Threshold=2 ensures 3 consecutive item-fatal failures would have tripped the breaker if misclassified.
        queue = QueueService(
            transport=httpx.MockTransport(refusal_then_ok_handler),
            consecutive_failure_threshold=2,
            max_auto_retries=2,
        )
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None

        clear_event_history()
        finished = await queue.run_job(job.id)

        assert finished.status == JobStatus.PARTIAL_FAILED
        assert finished.completed_items == 1
        assert finished.failed_items == 3
        assert finished.cancelled_items == 0
        # Zero auto-retries on item-fatal errors (2 HTTP calls for refusals + 1 HTTP call for valid item)
        assert http_calls == 3
        assert build_calls == 4

        breaker_events = [e for e in get_recent_events("jobs") if e.get("type") == "circuit_breaker"]
        assert breaker_events == []

        with Session(get_engine()) as session:
            db_items = session.exec(
                select(JobItem).where(JobItem.job_id == job.id).order_by(JobItem.id)
            ).all()
            assert [it.status for it in db_items] == [
                ItemStatus.FAILED,
                ItemStatus.FAILED,
                ItemStatus.FAILED,
                ItemStatus.COMPLETED,
            ]
            assert [it.error_code for it in db_items[:3]] == [
                "MODEL_REFUSAL",
                "MODEL_REFUSAL",
                "IMAGE_NOT_FOUND",
            ]
            assert all(it.retry_count == 0 for it in db_items[:3])

        job_logs = [
            str(evt.get("message", ""))
            for evt in get_recent_events("jobs")
            if evt.get("type") == "log" and evt.get("db_job_id") == job.id
        ]
        assert any("EXIF write failed: format mismatch" in msg for msg in job_logs)
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_subphase67_sql_rollup_constant_queries_and_size_bytes_persistence(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from fastapi.testclient import TestClient
    from sqlalchemy import event

    from app.api import jobs as jobs_api
    from app.core.security import get_bridge_token
    from app.db.models import compute_job_rollup, compute_job_rollup_from_counts
    from app.main import app

    st_a, cnt_a = compute_job_rollup([ItemStatus.COMPLETED, ItemStatus.FAILED, ItemStatus.COMPLETED])
    st_b, cnt_b = compute_job_rollup_from_counts(
        {ItemStatus.COMPLETED: 2, ItemStatus.FAILED: 1}
    )
    assert st_a == st_b == JobStatus.PARTIAL_FAILED
    assert cnt_a == cnt_b

    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(extra={"auto_export_csv": False, "embedding": "Disable"})

        queue = QueueService(
            transport=httpx.MockTransport(
                lambda req: httpx.Response(
                    200,
                    json=_chat_completion_payload("Sample Stock Asset"),
                    request=req,
                )
            )
        )

        created_job_ids: list[int] = []
        for idx in range(4):
            in_dir = tmp_path / f"in_sql_{idx}"
            out_dir = tmp_path / f"out_sql_{idx}"
            _create_sample_jpg(in_dir / f"pic_{idx}.jpg")
            job = queue.create_job(str(in_dir), str(out_dir))
            assert job.id is not None
            created_job_ids.append(job.id)
            with Session(get_engine()) as session:
                staged_item = session.exec(
                    select(JobItem).where(JobItem.job_id == job.id)
                ).one()
                assert staged_item.size_bytes > 0

        finished = await queue.run_job(created_job_ids[0])
        assert finished.status == JobStatus.COMPLETED

        with Session(get_engine()) as session:
            done_item = session.exec(
                select(JobItem).where(JobItem.job_id == created_job_ids[0])
            ).one()
            assert done_item.output_path
            assert done_item.size_bytes == Path(done_item.output_path).stat().st_size

            # _compute_item_size_bytes uses persisted DB size_bytes without disk stat()
            def fail_stat(*_args, **_kwargs):
                raise AssertionError("Disk stat() should not be called when size_bytes > 0")

            monkeypatch.setattr(Path, "stat", fail_stat)
            assert jobs_api._compute_item_size_bytes(done_item) == done_item.size_bytes

        monkeypatch.undo()
        _setup_isolated_env(monkeypatch, tmp_path)
        # Re-query list_jobs with SQL query listener attached to assert zero N+1 job_items queries
        job_item_queries: list[str] = []

        def _count_sql(_conn, _cursor, statement, _parameters, _context, _executemany):
            low = statement.lower()
            if "from job_items" in low:
                job_item_queries.append(statement)

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            engine = get_engine()
            event.listen(engine, "before_cursor_execute", _count_sql)
            try:
                resp = tc.get("/api/jobs?limit=50")
                assert resp.status_code == 200
                body = resp.json()
                assert body["total"] >= 4
                assert len(job_item_queries) == 1
                assert "group by" in job_item_queries[0].lower()
            finally:
                event.remove(engine, "before_cursor_execute", _count_sql)
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_subphase71_decompression_bomb_is_item_fatal_isolated_in_batch(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.services import media_prep_service

    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(
            extra={
                "auto_retry": True,
                "workers": 1,
                "auto_export_csv": False,
                "embedding": "Disable",
            }
        )

        in_dir = tmp_path / "in_bomb_batch"
        out_dir = tmp_path / "out_bomb_batch"
        for name in ("01_bomb.jpg", "02_bomb.jpg", "03_bomb.jpg", "04_valid.jpg"):
            _create_sample_jpg(in_dir / name)

        real_open = Image.open

        def selective_bomb_open(fp: Any, *args: Any, **kwargs: Any):
            if "bomb" in Path(str(fp)).name.lower():
                raise Image.DecompressionBombError(
                    "Image size (220000000 pixels) exceeds limit of 178956970 pixels."
                )
            return real_open(fp, *args, **kwargs)

        monkeypatch.setattr(media_prep_service.Image, "open", selective_bomb_open)

        http_calls = 0

        def ok_handler(request: httpx.Request) -> httpx.Response:
            nonlocal http_calls
            http_calls += 1
            return httpx.Response(
                200,
                json=_chat_completion_payload("Safe Fourth Panorama"),
                request=request,
            )

        queue = QueueService(
            transport=httpx.MockTransport(ok_handler),
            consecutive_failure_threshold=2,
            max_auto_retries=2,
        )
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None

        clear_event_history()
        finished = await queue.run_job(job.id)

        assert finished.status == JobStatus.PARTIAL_FAILED
        assert finished.completed_items == 1
        assert finished.failed_items == 3
        assert finished.cancelled_items == 0
        assert http_calls == 1
        assert queue.active_job_id is None

        breaker_events = [e for e in get_recent_events("jobs") if e.get("type") == "circuit_breaker"]
        assert breaker_events == []
        finished_events = [
            e for e in get_recent_events("jobs")
            if e.get("type") == "job_finished" and e.get("job_id") == job.id
        ]
        assert len(finished_events) == 1

        with Session(get_engine()) as session:
            db_items = session.exec(
                select(JobItem).where(JobItem.job_id == job.id).order_by(JobItem.id)
            ).all()
            assert [it.status for it in db_items] == [
                ItemStatus.FAILED,
                ItemStatus.FAILED,
                ItemStatus.FAILED,
                ItemStatus.COMPLETED,
            ]
            assert [it.error_code for it in db_items[:3]] == [
                "IMAGE_TOO_LARGE",
                "IMAGE_TOO_LARGE",
                "IMAGE_TOO_LARGE",
            ]
            assert all(it.retry_count == 0 for it in db_items[:3])
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_subphase71_run_job_crash_cancels_siblings_persists_terminal_and_unblocks(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.db.models import Job
    from app.services import queue_service

    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(
            extra={
                "auto_retry": False,
                "workers": 2,
                "auto_export_csv": False,
                "embedding": "Disable",
            }
        )

        in_dir = tmp_path / "in_crash"
        out_dir = tmp_path / "out_crash"
        _create_sample_jpg(in_dir / "01_crash.jpg")
        _create_sample_jpg(in_dir / "02_sibling.jpg")
        _create_sample_jpg(in_dir / "03_queued.jpg")

        sibling_started = asyncio.Event()
        sibling_cancelled = asyncio.Event()
        crash_armed = asyncio.Event()

        async def crashing_process_single_asset(source_path: Path, **_kwargs: Any):
            if source_path.name == "02_sibling.jpg":
                sibling_started.set()
                crash_armed.set()
                try:
                    await asyncio.sleep(10)
                except asyncio.CancelledError:
                    sibling_cancelled.set()
                    raise
            if source_path.name == "01_crash.jpg":
                await asyncio.wait_for(sibling_started.wait(), timeout=2.0)
                raise RuntimeError("Simulated unhandled worker crash with sk-secret-token-12345")
            await asyncio.sleep(10)

        monkeypatch.setattr(queue_service, "process_single_asset", crashing_process_single_asset)

        queue = QueueService(
            transport=httpx.MockTransport(
                lambda req: httpx.Response(200, json=_chat_completion_payload("Ok"), request=req)
            )
        )
        job1 = queue.create_job(str(in_dir), str(out_dir))
        assert job1.id is not None

        clear_event_history()
        task1 = queue.start_job(job1.id)
        with pytest.raises(RuntimeError, match="Simulated unhandled worker crash"):
            await asyncio.wait_for(task1, timeout=3.0)

        # Sibling worker was cancelled and awaited before run_job exited
        assert sibling_cancelled.is_set()
        assert queue.active_job_id is None
        queue._assert_no_active_job()

        with Session(get_engine()) as session:
            db_job1 = session.get(Job, job1.id)
            assert db_job1 is not None
            assert db_job1.status == JobStatus.FAILED
            assert db_job1.finished_at is not None
            assert "RuntimeError" in (db_job1.error_message or "")
            assert "sk-secret-token-12345" not in (db_job1.error_message or "")
            items1 = session.exec(
                select(JobItem).where(JobItem.job_id == job1.id).order_by(JobItem.id)
            ).all()
            assert all(it.status != ItemStatus.RUNNING for it in items1)
            assert all(it.status != ItemStatus.PENDING for it in items1)

        finished_evts1 = [
            e for e in get_recent_events("jobs")
            if e.get("type") == "job_finished" and e.get("job_id") == job1.id
        ]
        assert len(finished_evts1) == 1
        assert finished_evts1[0]["status"] == JobStatus.FAILED.value

        # Cancelling runner_task directly persists JobStatus.INTERRUPTED and emits job_finished
        in_cancel = tmp_path / "in_cancel"
        out_cancel = tmp_path / "out_cancel"
        _create_sample_jpg(in_cancel / "01_wait.jpg")
        _create_sample_jpg(in_cancel / "02_wait.jpg")

        wait_started = asyncio.Event()

        async def slow_process_single_asset(_source_path: Path, **_kwargs: Any):
            wait_started.set()
            await asyncio.sleep(10)

        monkeypatch.setattr(queue_service, "process_single_asset", slow_process_single_asset)
        job2 = queue.create_job(str(in_cancel), str(out_cancel))
        assert job2.id is not None

        clear_event_history()
        task2 = queue.start_job(job2.id)
        await asyncio.wait_for(wait_started.wait(), timeout=2.0)
        task2.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task2, timeout=3.0)

        assert queue.active_job_id is None
        queue._assert_no_active_job()
        with Session(get_engine()) as session:
            db_job2 = session.get(Job, job2.id)
            assert db_job2 is not None
            assert db_job2.status == JobStatus.INTERRUPTED
            assert db_job2.finished_at is not None
            items2 = session.exec(select(JobItem).where(JobItem.job_id == job2.id)).all()
            assert all(it.status != ItemStatus.RUNNING for it in items2)

        finished_evts2 = [
            e for e in get_recent_events("jobs")
            if e.get("type") == "job_finished" and e.get("job_id") == job2.id
        ]
        assert len(finished_evts2) == 1
        assert finished_evts2[0]["status"] == JobStatus.INTERRUPTED.value
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_subphase71_cleanup_guards_stat_and_stop_job_reconciles_stale_db_running(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.db.models import Job
    from app.services.csv_service import CsvExportResult, PlatformCsvOutcome

    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        _seed_provider_settings(extra={"auto_export_csv": False, "embedding": "Disable"})

        in_dir = tmp_path / "in_stat"
        out_dir = tmp_path / "out_stat"
        src1 = _create_sample_jpg(in_dir / "01_vanish.jpg")
        src2 = _create_sample_jpg(in_dir / "02_keep_ok.jpg")
        out_dir.mkdir(parents=True, exist_ok=True)
        out1 = _create_sample_jpg(out_dir / "01_vanish.jpg")
        out2 = _create_sample_jpg(out_dir / "02_keep_ok.jpg")
        csv_file = out_dir / "adobe_stock_export.csv"
        csv_file.write_text("Filename,Title\n01_vanish.jpg,T1\n02_keep_ok.jpg,T2\n", encoding="utf-8")

        queue = QueueService()
        job = queue.create_job(str(in_dir), str(out_dir))
        assert job.id is not None

        with Session(get_engine()) as session:
            items = session.exec(
                select(JobItem).where(JobItem.job_id == job.id).order_by(JobItem.id)
            ).all()
            items[0].status = ItemStatus.COMPLETED
            items[0].output_path = str(out1)
            items[0].exif_status = ExifStatus.OK.value
            items[1].status = ItemStatus.COMPLETED
            items[1].output_path = str(out2)
            items[1].exif_status = ExifStatus.OK.value
            session.add(items[0])
            session.add(items[1])
            session.commit()
            id1, id2 = items[0].id, items[1].id
            assert id1 is not None and id2 is not None

        real_stat = Path.stat
        out1_stat_calls = 0

        def flaky_stat(self: Path, *args: Any, **kwargs: Any):
            nonlocal out1_stat_calls
            if self == out1:
                out1_stat_calls += 1
                if out1_stat_calls >= 2:
                    raise FileNotFoundError("vanished between is_file and stat")
            return real_stat(self, *args, **kwargs)

        monkeypatch.setattr(Path, "stat", flaky_stat)
        fake_csv = CsvExportResult(
            ok=True,
            output_dir=out_dir,
            exported_files={"adobe_stock": csv_file},
            outcomes={
                "adobe_stock": PlatformCsvOutcome(
                    platform="adobe_stock",
                    ok=True,
                    path=csv_file,
                    row_count=2,
                    exported_item_ids=(id1, id2),
                )
            },
        )
        queue._cleanup_verified_originals(job.id, job.job_uid, job.label, csv_result=fake_csv)
        monkeypatch.setattr(Path, "stat", real_stat)

        # Item 1 skipped safely after stat race without raising; item 2 cleaned up normally
        assert out1_stat_calls >= 2
        assert src1.is_file()
        assert not src2.exists()

        # Reconcile stale DB RUNNING job when stop_job() is called with no active in-memory runner
        in_stale = tmp_path / "in_stale"
        out_stale = tmp_path / "out_stale"
        _create_sample_jpg(in_stale / "stale.jpg")
        stale_job = queue.create_job(str(in_stale), str(out_stale))
        assert stale_job.id is not None

        with Session(get_engine()) as session:
            db_job = session.get(Job, stale_job.id)
            assert db_job is not None
            db_job.status = JobStatus.RUNNING
            session.add(db_job)
            db_item = session.exec(select(JobItem).where(JobItem.job_id == stale_job.id)).one()
            db_item.status = ItemStatus.RUNNING
            session.add(db_item)
            session.commit()

        clear_event_history()
        reconciled = await queue.stop_job(stale_job.id, mode="force")
        assert reconciled.status == JobStatus.INTERRUPTED
        assert reconciled.failed_items == 1
        assert reconciled.finished_at is not None
        queue._assert_no_active_job()

        with Session(get_engine()) as session:
            refreshed_item = session.exec(
                select(JobItem).where(JobItem.job_id == stale_job.id)
            ).one()
            assert refreshed_item.status == ItemStatus.FAILED
            assert refreshed_item.error_code == "INTERRUPTED"

        finished_evts = [
            e for e in get_recent_events("jobs")
            if e.get("type") == "job_finished" and e.get("job_id") == stale_job.id
        ]
        assert len(finished_evts) == 1
        assert finished_evts[0]["status"] == JobStatus.INTERRUPTED.value
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_subphase_72_pipeline_preserves_inject_keywords_exif_and_auto_category_off(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.core.ai_client import AsyncAiClient
    from app.services.csv_service import CsvExportItem, export_items_to_csvs
    from app.services.exif_service import ExifMetadata, format_exif_keywords
    from app.services.pipeline_service import build_pipeline_config, process_single_asset

    _setup_isolated_env(monkeypatch, tmp_path)
    try:
        captured_exif: list[ExifMetadata] = []

        async def fake_embed(
            _file_path: Path | str,
            metadata: ExifMetadata,
            *_args,
            **_kwargs,
        ) -> ExifWriteResult:
            captured_exif.append(metadata)
            return ExifWriteResult(ok=True, status=ExifStatus.OK, profile="xmp_iptc")

        monkeypatch.setattr("app.services.pipeline_service.embed_metadata", fake_embed)

        def ai_handler(request: httpx.Request) -> httpx.Response:
            payload = {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "title": "Minimal Studio Product Composition",
                                    "description": "Clean studio photograph with soft daylight shadows.",
                                    "keywords": [
                                        "best",
                                        "iPhone",
                                        "three word ai phrase",
                                        "minimal",
                                        "studio",
                                        "daylight",
                                    ],
                                    "adobe_stock_category": "11",
                                    "shutterstock_category": "Nature",
                                }
                            )
                        },
                        "finish_reason": "stop",
                    }
                ]
            }
            return httpx.Response(200, json=payload, request=request)

        src = _create_sample_jpg(tmp_path / "in" / "product.jpg")
        out_dir = tmp_path / "out"
        work_dir = tmp_path / "work"
        out_dir.mkdir(parents=True, exist_ok=True)
        work_dir.mkdir(parents=True, exist_ok=True)

        settings_payload = {
            "provider": "OpenAI",
            "api_keys_by_provider": {"OpenAI": ["sk-test-subphase72-0001"]},
            "selected_model_by_provider": {"OpenAI": "gpt-4o-mini"},
            "output_dir": str(out_dir),
            "auto_kategori": False,
            "keyword_count": 7,
            "inject_keywords": "white background, copy space, isolated, Apple, three word custom phrase, vector",
            "embedding": "Enable",
            "rename": False,
        }
        config = build_pipeline_config(settings_payload, output_dir=str(out_dir))
        ai_client = AsyncAiClient(
            provider="OpenAI",
            model=config.model,
            api_keys=["sk-test-subphase72-0001"],
            transport=httpx.MockTransport(ai_handler),
        )
        try:
            result = await process_single_asset(
                src,
                config=config,
                ai_client=ai_client,
                job_work_dir=work_dir,
                force_cancel_event=asyncio.Event(),
            )
        finally:
            await ai_client.aclose()

        assert result.status == ItemStatus.COMPLETED
        # auto_kategori=False must ignore AI-hallucinated categories during batch generation
        assert result.adobe_category_id == ""
        assert result.shutterstock_category == ""
        # User-injected keywords prepend intact; trailing AI tags trim to keyword_count=7
        assert result.keywords == (
            "white background",
            "copy space",
            "isolated",
            "Apple",
            "three word custom phrase",
            "vector",
            "minimal",
        )

        # EXIF embed preserves injected phrases verbatim via preserve_manual_keywords=True & inject_keywords=""
        assert len(captured_exif) == 1
        exif_meta = captured_exif[0]
        assert exif_meta.preserve_manual_keywords is True
        assert exif_meta.inject_keywords == ""
        formatted_exif_tags = format_exif_keywords(
            exif_meta.keywords,
            keyword_count=exif_meta.keyword_count,
            inject_keywords=exif_meta.inject_keywords,
            preserve_manual_keywords=exif_meta.preserve_manual_keywords,
        )
        assert formatted_exif_tags == list(result.keywords)

        # CSV export keeps injected phrases across platforms and strips "vector" strictly on Vecteezy
        csv_dir = tmp_path / "csv"
        csv_res = export_items_to_csvs(
            csv_dir,
            [
                CsvExportItem(
                    filename="product.jpg",
                    title=result.title,
                    description=result.description,
                    keywords=result.keywords,
                    adobe_category=result.adobe_category_id,
                    shutterstock_category=result.shutterstock_category,
                )
            ],
            platforms=("adobe_stock", "vecteezy"),
            auto_category=False,
        )
        assert csv_res.ok is True

        as_rows = _read_csv_rows(csv_dir / PLATFORM_FILENAMES["adobe_stock"])
        as_tags = [t.strip() for t in as_rows[1][2].split(",")]
        assert as_tags == list(result.keywords)
        assert as_rows[1][3] == ""

        vz_rows = _read_csv_rows(csv_dir / PLATFORM_FILENAMES["vecteezy"])
        vz_tags = [t.strip() for t in vz_rows[1][3].split(",")]
        assert "white background" in vz_tags
        assert "copy space" in vz_tags
        assert "isolated" in vz_tags
        assert "apple" in vz_tags
        assert "three word custom phrase" in vz_tags
        assert "minimal" in vz_tags
        assert "vector" not in vz_tags
    finally:
        reset_engine()
        reset_settings_cache()

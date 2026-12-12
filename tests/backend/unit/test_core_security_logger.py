"""Unit tests for Sub-Phase 1.1: FastAPI app, bridge auth, CORS, SSRF guard, and redacted date logger."""

from __future__ import annotations

import socket
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.core.logger import (
    clear_event_history,
    clear_job_log_cache,
    emit_job_event,
    emit_log,
    emit_raw_debug_log,
    emit_system_log,
    get_date_log_dir,
    get_job_log_path,
    get_recent_events,
    get_system_log_path,
    register_listener,
    slugify_label,
    unregister_listener,
)
from app.core.security import (
    SafeStorageUnavailableError,
    assert_safe_redirect,
    decrypt_secret_from_storage,
    encrypt_secret_for_storage,
    get_bridge_token,
    get_safe_storage_status,
    is_blocked_hostname,
    mask_secret_value,
    mask_settings_secrets,
    redact_secrets,
    reset_safe_storage_runtime_state,
    unmask_preserved_secrets,
    validate_ai_base_url,
    validate_redirect_url,
)
from app.db.database import get_engine, init_db, reset_engine
from app.db.models import AppSetting
from app.main import app


def test_health_endpoint_is_public_and_returns_utc_z(unauth_client: TestClient) -> None:
    resp = unauth_client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["app_name"] == "RJ Auto Metadata"
    assert body["db_ok"] is True
    assert body["timestamp"].endswith("Z")
    parsed = datetime.fromisoformat(body["timestamp"])
    assert parsed.tzinfo == UTC


def test_http_api_requires_bridge_token_without_query_bypass(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "rjam-bridge-token-123456")
    with TestClient(app) as raw_client:
        missing = raw_client.post("/api/system/open-logs")
        assert missing.status_code == 401

        wrong = raw_client.post(
            "/api/system/open-logs",
            headers={"X-Bridge-Token": "wrong-token"},
        )
        assert wrong.status_code == 403

        query_bypass = raw_client.post("/api/system/open-logs?token=rjam-bridge-token-123456")
        assert query_bypass.status_code == 401

        valid = raw_client.post(
            "/api/system/open-logs",
            headers={"X-Bridge-Token": "rjam-bridge-token-123456"},
        )
        assert valid.status_code == 200
        assert valid.json()["status"] == "ok"

        shutdown = raw_client.post(
            "/api/system/shutdown",
            headers={"X-Bridge-Token": "rjam-bridge-token-123456"},
        )
        assert shutdown.status_code == 200
        assert shutdown.json() == {"status": "shutting_down"}


def test_websocket_requires_bridge_token_and_streams_events(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "ws-rjam-secret-999")
    clear_event_history()
    emit_job_event("jobs", {"type": "item_progress", "item_id": 1, "progress_pct": 50})

    with TestClient(app) as raw_client:
        with pytest.raises(WebSocketDisconnect), raw_client.websocket_connect("/ws/jobs"):
            pass

        with (
            pytest.raises(WebSocketDisconnect),
            raw_client.websocket_connect("/ws/jobs?token=bad-token"),
        ):
            pass

        with raw_client.websocket_connect(
            "/ws/jobs",
            headers={"X-Bridge-Token": "ws-rjam-secret-999"},
        ) as ws_hdr:
            hello = ws_hdr.receive_json()
            assert hello["type"] == "connected"
            assert len(hello["recent_events"]) == 1
            assert hello["recent_events"][0]["progress_pct"] == 50

        with raw_client.websocket_connect("/ws/jobs?token=ws-rjam-secret-999") as ws_qs:
            hello_qs = ws_qs.receive_json()
            assert hello_qs["type"] == "connected"
            ws_qs.send_text("ping")
            assert ws_qs.receive_json() == {"type": "pong"}


def test_cors_allows_app_rjam_and_rejects_null_origin(unauth_client: TestClient) -> None:
    for valid_origin in (
        "app://rjam",
        "http://127.0.0.1:8765",
        "http://localhost:8790",
    ):
        allowed = unauth_client.options(
            "/api/system/open-logs",
            headers={"Origin": valid_origin, "Access-Control-Request-Method": "POST"},
        )
        assert allowed.headers.get("access-control-allow-origin") == valid_origin

    for blocked_origin in ("null", "https://evil.example", "http://127.0.0.1:9999"):
        rejected = unauth_client.options(
            "/api/system/open-logs",
            headers={"Origin": blocked_origin, "Access-Control-Request-Method": "POST"},
        )
        assert rejected.headers.get("access-control-allow-origin") != blocked_origin


@pytest.mark.parametrize(
    "blocked_host",
    [
        "",
        "localhost",
        "127.0.0.1",
        "0.0.0.0",
        "::1",
        "[::1]",
        "::ffff:127.0.0.1",
        "169.254.169.254",
        "metadata.google.internal",
        "10.0.0.5",
        "172.16.5.4",
        "192.168.1.1",
        "100.64.0.1",
        "internal.local",
        "service.internal",
        "2130706433",
        "0x7f000001",
        "0177.0.0.1",
        "0x7f.0.0.1",
        "127.1",
    ],
)
def test_ssrf_is_blocked_hostname(blocked_host: str) -> None:
    assert is_blocked_hostname(blocked_host) is True


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "file:///etc/passwd",
        "ftp://example.com/v1",
        "https://user:pass@api.openai.com/v1",
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:8765/api/settings",
        "http://localhost:9000/v1",
        "http://192.168.1.10:11434/v1",
        "http://[::1]:8080/v1",
        "http://2130706433/v1",
        "http://0x7f000001/v1",
        "http://0177.0.0.1/v1",
    ],
)
def test_ssrf_validate_ai_base_url_rejects_unsafe_targets(bad_url: str) -> None:
    with pytest.raises(ValueError):
        validate_ai_base_url(bad_url)


def test_ssrf_validate_ai_base_url_allows_public_and_local_llm_ports() -> None:
    assert validate_ai_base_url("https://api.openai.com/v1") == "https://api.openai.com/v1"
    assert validate_ai_base_url("http://127.0.0.1:11434/v1") == "http://127.0.0.1:11434/v1"
    assert validate_ai_base_url("http://localhost:1234/v1") == "http://localhost:1234/v1"

    with pytest.raises(ValueError):
        validate_ai_base_url("http://127.0.0.1:11434/v1", allow_local_llm=False)


def test_ssrf_redirect_and_dns_resolution_guards(monkeypatch: pytest.MonkeyPatch) -> None:
    # Block HTTPS -> HTTP downgrade
    with pytest.raises(ValueError):
        validate_redirect_url("https://api.example.com/v1", "http://api.example.com/v1")

    # Block redirect to metadata or internal IP
    with pytest.raises(ValueError):
        validate_redirect_url("https://api.example.com/v1", "https://169.254.169.254/latest")

    # Block relative redirect on local port if resolved onto disallowed target
    req = httpx.Request("GET", "https://api.example.com/v1")
    resp = httpx.Response(302, headers={"Location": "http://127.0.0.1:8765/api/settings"}, request=req)
    with pytest.raises(ValueError):
        assert_safe_redirect(resp)

    ok_resp = httpx.Response(
        307,
        headers={"Location": "https://cdn.example.com/v2/models"},
        request=req,
    )
    assert assert_safe_redirect(ok_resp) == "https://cdn.example.com/v2/models"

    # Block DNS rebinding / private IP resolution when resolve_dns=True
    def fake_getaddrinfo(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.42", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
    with pytest.raises(ValueError):
        validate_ai_base_url("https://rebind.example.com/v1", resolve_dns=True)


def test_secret_masking_encryption_and_unmask_pool(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "rjam-master-test-key-xyz")
    secret = "sk-test-1234567890abcdef"
    sealed = encrypt_secret_for_storage(secret)
    assert sealed.startswith("enc:v1:")
    assert secret not in sealed
    assert decrypt_secret_from_storage(sealed) == secret
    assert decrypt_secret_from_storage(sealed[:-4] + "ZZZZ") == ""

    # Opaque enc:v1 blob written externally (without RJ_SAFE_STORAGE_KEY) stays masked and intact
    monkeypatch.delenv("RJ_SAFE_STORAGE_KEY")
    opaque = "enc:v1:externalElectronCiphertextBlob=="
    assert decrypt_secret_from_storage(opaque) == opaque
    assert mask_secret_value(opaque) == "****"

    settings_dict = {
        "api_keys_by_provider": {
            "OpenAI": ["sk-alpha123456789", "short"],
            "Custom": [opaque],
        },
        "provider": "OpenAI",
    }
    masked = mask_settings_secrets(settings_dict)
    assert masked["api_keys_by_provider"]["OpenAI"] == ["sk-a...6789", "****"]
    assert masked["api_keys_by_provider"]["Custom"] == ["****"]

    # Preserves unchanged masked keys (even short keys) and adds a new key without wiping
    updated = unmask_preserved_secrets(
        {
            "OpenAI": ["sk-a...6789", "****", "sk-newkey999999"],
            "Custom": ["****"],
        },
        settings_dict["api_keys_by_provider"],
    )
    assert updated["OpenAI"] == ["sk-alpha123456789", "short", "sk-newkey999999"]
    assert updated["Custom"] == [opaque]

    # Empty list explicitly clears saved keys
    cleared = unmask_preserved_secrets({"OpenAI": []}, settings_dict["api_keys_by_provider"])
    assert cleared["OpenAI"] == []


def test_date_foldered_logger_and_secret_redaction(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("RJ_LOGS_DIR", str(tmp_path / "logs"))
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "bridge-secret-token-value")
    clear_job_log_cache()
    clear_event_history()

    slug = slugify_label("  Batch #1 / Spring Flowers!! ", max_length=24)
    assert "/" not in slug and "#" not in slug
    assert len(slug) <= 24

    dt = datetime(2026, 11, 28, 15, 0, 0)
    assert get_date_log_dir(dt) == tmp_path / "logs" / "2026-11-28"

    q = register_listener("jobs")
    try:
        secret_key = "sk-or-v1-supersecretkey987654321"
        bearer_tok = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"
        google_key = "AIzaSyDummySecretValue1234567890"

        job_id = "abcdef12-3456-7890"
        log_path = emit_log(
            job_id,
            f"Calling provider with Authorization: Bearer {bearer_tok} and key {secret_key}",
            level="INFO",
            label="Spring Batch",
            dt=dt,
        )
        assert log_path == get_job_log_path(job_id, label="Spring Batch", dt=dt)
        assert log_path.name == "spring_batch_abcdef12.log"
        assert log_path.parent.name == "2026-11-28"

        sys_path = emit_system_log(
            f"Bridge header X-Bridge-Token: bridge-secret-token-value key={google_key}",
            level="WARNING",
            dt=dt,
        )
        assert sys_path == get_system_log_path(dt)

        dbg_path = emit_raw_debug_log(
            "test",
            f"https://example.test/v1?api_key={google_key} enc:v1:abc1234567890xyz",
            dt=dt,
        )

        for p in (log_path, sys_path, dbg_path):
            content = p.read_text(encoding="utf-8")
            assert secret_key not in content
            assert bearer_tok not in content
            assert google_key not in content
            assert "bridge-secret-token-value" not in content
            assert "abc1234567890xyz" not in content

        assert not q.empty()
        ws_evt = q.get_nowait()
        assert secret_key not in ws_evt["message"]
        assert bearer_tok not in ws_evt["message"]
        assert len(get_recent_events("jobs")) >= 1
    finally:
        unregister_listener("jobs", q)
        clear_job_log_cache()
        clear_event_history()

    assert "sk-" not in redact_secrets("failed with sk-1234567890abcdef")
    assert "gsk_" not in redact_secrets("failed with gsk_1234567890abcdef")


def test_run_py_sets_proactor_policy_before_uvicorn() -> None:
    run_py = Path(__file__).resolve().parents[3] / "backend" / "run.py"
    source = run_py.read_text(encoding="utf-8")
    assert "WindowsProactorEventLoopPolicy" in source
    assert source.index("WindowsProactorEventLoopPolicy") < source.index("import uvicorn")


def test_single_source_semver_sync_and_dynamic_config_resolution(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import importlib.util
    import json

    from app.core.config import reset_settings_cache, resolve_app_version

    sync_path = Path(__file__).resolve().parents[3] / "scripts" / "sync_version.py"
    spec = importlib.util.spec_from_file_location("sync_version", sync_path)
    assert spec is not None and spec.loader is not None
    sync_mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sync_mod)

    assert sync_mod.semver_to_pep440("4.0.0-dev.0") == "4.0.0.dev0"
    assert sync_mod.semver_to_pep440("4.1.2-rc.3") == "4.1.2rc3"
    assert sync_mod.semver_to_pep440("4.2.0-beta.1") == "4.2.0b1"
    assert sync_mod.semver_to_pep440("5.0.0") == "5.0.0"

    # Real repo manifests stay synchronized
    repo_root = Path(__file__).resolve().parents[3]
    ok_real, drifts_real = sync_mod.check_or_sync_versions(repo_root, check_only=True)
    assert ok_real is True and drifts_real == []

    # Isolated drift detection and write-sync in tmp_path
    fake_root = tmp_path / "repo"
    (fake_root / "electron").mkdir(parents=True)
    (fake_root / "backend").mkdir(parents=True)
    (fake_root / "package.json").write_text(
        json.dumps({"name": "rj-auto-metadata", "version": "4.3.0-dev.2"}),
        encoding="utf-8",
    )
    (fake_root / "electron" / "package.json").write_text(
        json.dumps({"name": "@rj-auto-metadata/electron", "version": "4.0.0-dev.0"}),
        encoding="utf-8",
    )
    (fake_root / "backend" / "pyproject.toml").write_text(
        '[project]\nname = "rj-auto-metadata-backend"\nversion = "4.0.0.dev0"\n',
        encoding="utf-8",
    )

    ok_drift, drifts = sync_mod.check_or_sync_versions(fake_root, check_only=True)
    assert ok_drift is False
    assert len(drifts) == 2

    sync_mod.check_or_sync_versions(fake_root, check_only=False)
    ok_synced, drifts_after = sync_mod.check_or_sync_versions(fake_root, check_only=True)
    assert ok_synced is True and drifts_after == []
    assert "4.3.0.dev2" in (fake_root / "backend" / "pyproject.toml").read_text(encoding="utf-8")

    # resolve_app_version reads root package.json when RJ_APP_VERSION is unset and honors RJ_APP_VERSION override
    monkeypatch.delenv("RJ_APP_VERSION", raising=False)
    reset_settings_cache()
    root_ver = json.loads((repo_root / "package.json").read_text(encoding="utf-8"))["version"]
    assert resolve_app_version() == root_ver

    monkeypatch.setenv("RJ_APP_VERSION", "9.9.9-test.1")
    reset_settings_cache()
    assert resolve_app_version() == "9.9.9-test.1"
    monkeypatch.delenv("RJ_APP_VERSION", raising=False)
    reset_settings_cache()


def test_secret_storage_fails_closed_without_safe_key_and_exposes_security_status(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import json

    from sqlmodel import Session

    data_dir = tmp_path / "sec_data"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "sec-status-token-63")
    monkeypatch.delenv("RJ_SAFE_STORAGE_KEY", raising=False)
    monkeypatch.delenv("RJ_SAFE_STORAGE_KEY_RESET", raising=False)
    monkeypatch.delenv("RJ_SAFE_STORAGE_REASON", raising=False)
    monkeypatch.delenv("RJ_ALLOW_PLAINTEXT_SECRETS", raising=False)
    reset_safe_storage_runtime_state()
    reset_engine()
    init_db()

    try:
        # Fail-closed when RJ_SAFE_STORAGE_KEY is missing, while allowing empty / opaque enc:v1 blobs
        assert encrypt_secret_for_storage("") == ""
        assert encrypt_secret_for_storage("enc:v1:externalBlob==") == "enc:v1:externalBlob=="
        with pytest.raises(SafeStorageUnavailableError):
            encrypt_secret_for_storage("sk-plaintext-must-be-rejected")

        # Explicit opt-in override allows plaintext only when explicitly enabled
        monkeypatch.setenv("RJ_ALLOW_PLAINTEXT_SECRETS", "1")
        assert encrypt_secret_for_storage("sk-explicit-opt-in") == "sk-explicit-opt-in"
        status_opt_in = get_safe_storage_status()
        assert status_opt_in["available"] is False
        assert status_opt_in["plaintext_fallback_allowed"] is True
        monkeypatch.delenv("RJ_ALLOW_PLAINTEXT_SECRETS", raising=False)

        with TestClient(app) as unauth_tc:
            health_unauth = unauth_tc.get("/health")
            assert health_unauth.status_code == 200
            assert health_unauth.json()["safe_storage_ok"] is False
            assert unauth_tc.get("/api/system/security-status").status_code == 401

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            # Saving plaintext API keys fails closed with HTTP 503 SAFE_STORAGE_UNAVAILABLE
            fail_save = tc.put(
                "/api/settings",
                json={"api_keys_by_provider": {"OpenAI": ["sk-should-not-persist-plaintext"]}},
            )
            assert fail_save.status_code == 503
            assert fail_save.headers.get("X-Error-Code") == "SAFE_STORAGE_UNAVAILABLE"

            with Session(get_engine()) as session:
                assert session.get(AppSetting, "api_keys_by_provider") is None

            # Non-secret settings still save cleanly even when safeStorage is unavailable
            non_secret_save = tc.put("/api/settings", json={"workers": 3})
            assert non_secret_save.status_code == 200
            assert non_secret_save.json()["settings"]["workers"] == 3

            sec_unavailable = tc.get("/api/system/security-status")
            assert sec_unavailable.status_code == 200
            assert sec_unavailable.json()["safe_storage"]["available"] is False
            assert sec_unavailable.json()["safe_storage"]["reason"] == "os_encryption_unavailable"

            # Save secret with valid master key A
            monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "master-key-alpha-63")
            monkeypatch.setenv("RJ_SAFE_STORAGE_REASON", "ok")
            ok_health = tc.get("/health")
            assert ok_health.status_code == 200
            assert ok_health.json()["safe_storage_ok"] is True

            good_save = tc.put(
                "/api/settings",
                json={"api_keys_by_provider": {"OpenAI": ["sk-sealed-secret-123456"]}},
            )
            assert good_save.status_code == 200
            assert good_save.json()["settings"]["safe_storage_status"]["available"] is True
            assert good_save.json()["settings"]["safe_storage_status"]["decrypt_failures"] == 0

            # Echoing read-only safe_storage_status back on PUT is ignored cleanly (not flagged dropped)
            echo_put = tc.put(
                "/api/settings",
                json={"workers": 4, "safe_storage_status": {"available": False}},
            )
            assert echo_put.status_code == 200
            assert "safe_storage_status" not in echo_put.json()["dropped_keys"]

            # Simulate key reset/rotation to master key B -> decrypt failure count & key_reset propagate
            monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "master-key-bravo-rotated-63")
            monkeypatch.setenv("RJ_SAFE_STORAGE_KEY_RESET", "1")
            monkeypatch.setenv("RJ_SAFE_STORAGE_REASON", "decrypt_mismatch")
            after_reset = tc.get("/api/settings")
            assert after_reset.status_code == 200
            status_after = after_reset.json()["safe_storage_status"]
            assert status_after["available"] is True
            assert status_after["key_reset"] is True
            assert status_after["reason"] == "decrypt_mismatch"
            assert status_after["decrypt_failures"] == 1

            sec_after = tc.get("/api/system/security-status").json()["safe_storage"]
            assert sec_after["decrypt_failures"] == 1
            assert sec_after["key_reset"] is True

            # Verify stored SQLite value was sealed ciphertext, never plaintext
            with Session(get_engine()) as session:
                stored_row = session.get(AppSetting, "api_keys_by_provider")
                assert stored_row is not None
                stored_vals = json.loads(stored_row.value)["OpenAI"]
                assert all(tok.startswith("enc:v1:") for tok in stored_vals)
                assert "sk-sealed-secret-123456" not in stored_row.value
    finally:
        reset_safe_storage_runtime_state()
        reset_engine()


def test_subphase67_ws_subscriber_queue_bounded_and_drops_oldest() -> None:
    from app.core.logger import (
        WS_SUBSCRIBER_QUEUE_MAXSIZE,
        clear_event_history,
        emit_job_event,
        register_listener,
        unregister_listener,
    )

    assert WS_SUBSCRIBER_QUEUE_MAXSIZE == 1000
    default_q = register_listener("jobs")
    small_q = register_listener("jobs", maxsize=3)
    try:
        assert default_q.maxsize == 1000
        assert small_q.maxsize == 3

        for seq in range(5):
            emit_job_event("jobs", {"type": "log", "seq": seq, "message": f"evt-{seq}"})

        assert small_q.qsize() == 3
        retained = [small_q.get_nowait()["seq"] for _ in range(3)]
        assert retained == [2, 3, 4]
    finally:
        unregister_listener("jobs", default_q)
        unregister_listener("jobs", small_q)
        clear_event_history("jobs")


@pytest.mark.asyncio
async def test_subphase73_enc_v1_rejected_locally_never_sent_outbound(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    import httpx
    from fastapi.testclient import TestClient

    from app.core.ai_client import build_provider_headers
    from app.core.errors import AiClientError
    from app.db.database import init_db, reset_engine
    from app.main import app as fastapi_app
    from app.services.pipeline_service import build_pipeline_config
    from app.services.provider_service import (
        fetch_models_service,
        resolve_effective_keys,
        verify_keys_service,
    )

    opaque = "enc:v1:dW5kZWNyeXB0ZWRDb250ZW50QmFzZTY0UGF5bG9hZDEyMzQ1Njc4OTA="

    # 1. Direct header builder blocks enc:v1: locally
    with pytest.raises(AiClientError) as exc_hdr:
        build_provider_headers(provider_name="OpenAI", active_key=opaque)
    assert exc_hdr.value.code == "SAFE_STORAGE_UNAVAILABLE"
    assert exc_hdr.value.status == 503

    # 2. Provider resolver and services reject enc:v1: without making any HTTP request
    outbound_calls = 0

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        nonlocal outbound_calls
        outbound_calls += 1
        return httpx.Response(200, json={"data": []}, request=request)

    stored_locked = {"api_keys_by_provider": {"OpenAI": [opaque]}}
    with pytest.raises(AiClientError) as exc_resolve:
        resolve_effective_keys("OpenAI", None, stored_locked)
    assert exc_resolve.value.code == "SAFE_STORAGE_UNAVAILABLE"

    with pytest.raises(AiClientError) as exc_models:
        await fetch_models_service(
            provider="OpenAI",
            stored_settings=stored_locked,
            transport=httpx.MockTransport(fail_if_called),
        )
    assert exc_models.value.code == "SAFE_STORAGE_UNAVAILABLE"

    with pytest.raises(AiClientError) as exc_verify:
        await verify_keys_service(
            provider="OpenAI",
            stored_settings=stored_locked,
            transport=httpx.MockTransport(fail_if_called),
        )
    assert exc_verify.value.code == "SAFE_STORAGE_UNAVAILABLE"
    assert outbound_calls == 0

    # 3. Pipeline config builder rejects undecrypted enc:v1: tokens locally
    with pytest.raises(AiClientError) as exc_pipe:
        build_pipeline_config(
            {
                "provider": "OpenAI",
                "model": "gpt-5-mini",
                "api_keys_by_provider": {"OpenAI": [opaque]},
            }
        )
    assert exc_pipe.value.code == "SAFE_STORAGE_UNAVAILABLE"

    # 4. API endpoints return HTTP 503 SAFE_STORAGE_UNAVAILABLE when RJ_SAFE_STORAGE_KEY is missing
    data_dir = tmp_path / "rjam_73_enc_v1_api"
    in_dir = tmp_path / "in"
    out_dir = tmp_path / "out"
    in_dir.mkdir()
    out_dir.mkdir()
    (in_dir / "sample.jpg").write_bytes(b"\xff\xd8\xff\xe0" + b"\x00" * 32)

    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "subphase-73-token")
    monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "master-key-73-initial")
    reset_safe_storage_runtime_state()
    reset_engine()
    init_db()
    try:
        with TestClient(fastapi_app, headers={"X-Bridge-Token": "subphase-73-token"}) as tc:
            saved = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "gpt-5-mini",
                    "api_keys_by_provider": {"OpenAI": ["sk-secret-key-73-realvalue"]},
                },
            )
            assert saved.status_code == 200

            # Simulate OS safeStorage unavailable on restart
            monkeypatch.delenv("RJ_SAFE_STORAGE_KEY", raising=False)

            models_resp = tc.post("/api/providers/models", json={"provider": "OpenAI"})
            assert models_resp.status_code == 503
            assert models_resp.headers.get("X-Error-Code") == "SAFE_STORAGE_UNAVAILABLE"

            verify_resp = tc.post("/api/providers/verify-keys", json={"provider": "OpenAI"})
            assert verify_resp.status_code == 503
            assert verify_resp.headers.get("X-Error-Code") == "SAFE_STORAGE_UNAVAILABLE"

            job_resp = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(out_dir),
                    "auto_start": False,
                },
            )
            assert job_resp.status_code == 503
            assert job_resp.headers.get("X-Error-Code") == "SAFE_STORAGE_UNAVAILABLE"
    finally:
        reset_safe_storage_runtime_state()
        reset_engine()


def test_subphase73_string_pool_unmask_case_insensitive_and_bullet_rejection(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from fastapi.testclient import TestClient

    from app.core.security import MaskedSecretInputError
    from app.db.database import init_db, reset_engine
    from app.main import app as fastapi_app

    # 1. Unit level: string-vs-list normalization + case-insensitive provider key matching
    existing_map = {"OpenAI": ["sk-alpha1234567890", "sk-bravo9876543210"]}
    resolved_str = unmask_preserved_secrets(
        {"openai": "sk-a...7890\nsk-charlie11112222"},
        existing_map,
    )
    assert resolved_str["openai"] == ["sk-alpha1234567890", "sk-charlie11112222"]

    # Deleting line 1 while submitting line 2 masked preview preserves line 2 accurately
    deleted_first = unmask_preserved_secrets(
        {"OpenAI": ["sk-b...3210"]},
        existing_map,
    )
    assert deleted_first["OpenAI"] == ["sk-bravo9876543210"]

    # Any bullet mask character (pure or mixed) is rejected
    for bad_payload in (
        {"OpenAI": ["\u2022" * 16]},
        {"OpenAI": ["\u2022" * 12 + "X"]},
        {"OpenAI": "\u2022" * 12 + "X"},
    ):
        with pytest.raises(MaskedSecretInputError):
            unmask_preserved_secrets(bad_payload, existing_map)

    # 2. API level: PUT /api/settings and POST /api/jobs normalize string pools and reject bullets
    data_dir = tmp_path / "rjam_73_unmask_api"
    in_dir = tmp_path / "in"
    out_dir = tmp_path / "out"
    in_dir.mkdir()
    out_dir.mkdir()
    (in_dir / "photo.jpg").write_bytes(b"\xff\xd8\xff\xe0" + b"\x00" * 32)

    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    monkeypatch.setenv("RJ_BRIDGE_TOKEN", "subphase-73-unmask-token")
    monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "master-key-73-unmask")
    reset_safe_storage_runtime_state()
    reset_engine()
    init_db()
    try:
        with TestClient(fastapi_app, headers={"X-Bridge-Token": "subphase-73-unmask-token"}) as tc:
            init_save = tc.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "model": "gpt-5-mini",
                    "api_keys_by_provider": {"OpenAI": ["sk-alpha1234567890"]},
                },
            )
            assert init_save.status_code == 200

            # String key pool with masked preview + new key unmasks instead of overwriting with preview
            str_save = tc.put(
                "/api/settings",
                json={
                    "api_keys_by_provider": {
                        "OpenAI": "sk-a...7890\nsk-second99998888",
                    }
                },
            )
            assert str_save.status_code == 200
            revealed = tc.post("/api/settings/reveal-keys", json={"provider": "OpenAI"})
            assert revealed.status_code == 200
            assert revealed.json()["api_keys"] == ["sk-alpha1234567890", "sk-second99998888"]

            # Partial bullet fragment rejected with 400 API_KEY_INVALID and stored keys remain intact
            bad_save = tc.put(
                "/api/settings",
                json={"api_keys_by_provider": {"OpenAI": ["\u2022\u2022\u2022\u2022\u2022X"]}},
            )
            assert bad_save.status_code == 400
            assert bad_save.headers.get("X-Error-Code") == "API_KEY_INVALID"

            still_intact = tc.post("/api/settings/reveal-keys", json={"provider": "OpenAI"})
            assert still_intact.json()["api_keys"] == ["sk-alpha1234567890", "sk-second99998888"]

            # POST /api/jobs override with bullet fragment rejected with 400 API_KEY_INVALID
            bad_job = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(out_dir),
                    "auto_start": False,
                    "settings_override": {
                        "api_keys_by_provider": {"OpenAI": "\u2022\u2022\u2022\u2022X"}
                    },
                },
            )
            assert bad_job.status_code == 400
            assert bad_job.headers.get("X-Error-Code") == "API_KEY_INVALID"

            # POST /api/jobs override with string masked preview succeeds without corrupting keys
            ok_job = tc.post(
                "/api/jobs",
                json={
                    "input_dir": str(in_dir),
                    "output_dir": str(out_dir),
                    "auto_start": False,
                    "settings_override": {
                        "api_keys_by_provider": {"openai": "sk-a...7890"}
                    },
                },
            )
            assert ok_job.status_code == 201
    finally:
        reset_safe_storage_runtime_state()
        reset_engine()


def test_subphase81_idna_fullwidth_dot_and_parser_differential_ssrf_guards() -> None:
    from app.core.security import SSRFBlockedError

    for blocked_host in (
        "127\u30020\u30020\u30021",
        "127\uff0e0\uff0e0\uff0e1",
        "127\uff610\uff610\uff611",
        "169\u3002254\u3002169\u3002254",
        "localhost\u3002",
        "internal\u3002local",
        "\uff11\uff12\uff17.\uff10.\uff10.\uff11",
    ):
        assert is_blocked_hostname(blocked_host) is True, blocked_host

    for bad_url in (
        "http://127\u30020\u30020\u30021:8765/v1",
        "http://127\uff0e0\uff0e0\uff0e1:8765/v1",
        "http://127\uff610\uff610\uff611:8765/v1",
        "http://127\u30020\u30020\u30021:11434/v1",
        "http://169\u3002254\u3002169\u3002254/latest",
        "http://localhost\u3002:8765/v1",
        "http://internal\u3002local/v1",
        "http://\uff11\uff12\uff17.\uff10.\uff10.\uff11:8765/v1",
        "https://api.openai.com\n/v1",
    ):
        with pytest.raises((ValueError, SSRFBlockedError)):
            validate_ai_base_url(bad_url, allow_local_llm=True, resolve_dns=False)

    assert validate_ai_base_url("https://api.openai.com/v1") == "https://api.openai.com/v1"
    assert validate_ai_base_url("https://api.openai.com:443/v1") == "https://api.openai.com:443/v1"
    assert validate_ai_base_url("https://b\u00fccher.example.com/v1") == "https://b\u00fccher.example.com/v1"
    assert validate_ai_base_url("http://127.0.0.1:11434/v1") == "http://127.0.0.1:11434/v1"
    assert validate_ai_base_url("http://[::1]:1234/v1") == "http://[::1]:1234/v1"


def test_subphase81_openapi_disabled_and_cwd_dotenv_ignored(
    unauth_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.core.config import Settings

    assert app.openapi_url is None
    assert unauth_client.get("/openapi.json").status_code == 404

    dotenv_path = tmp_path / ".env"
    dotenv_path.write_text("DEBUG=true\nHOST=0.0.0.0\nPORT=9999\n", encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    for var in ("DEBUG", "HOST", "PORT"):
        monkeypatch.delenv(var, raising=False)

    cwd_settings = Settings()
    assert cwd_settings.debug is False
    assert cwd_settings.host == "127.0.0.1"
    assert cwd_settings.port == 8765

    monkeypatch.setenv("PORT", "8777")
    env_settings = Settings()
    assert env_settings.port == 8777


def test_subphase81_redaction_ephemeral_token_json_keys_and_mask_threshold(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("RJ_BRIDGE_TOKEN", raising=False)
    ephemeral_tok = get_bridge_token()
    assert len(ephemeral_tok) >= 32
    redacted_ephemeral = redact_secrets(f"bridge leaked token={ephemeral_tok} in log")
    assert ephemeral_tok not in redacted_ephemeral

    json_cases = [
        ('{"api_key": "custom-secret-val"}', "custom-secret-val"),
        ('{"bridge_token":"tok-12345678","ok":true}', "tok-12345678"),
        ("{'secret': 'my-secret-value'}", "my-secret-value"),
        (
            '{"X-Bridge-Token": "tok-xyz98765", "Authorization": "Bearer tok-bearer-999"}',
            "tok-xyz98765",
        ),
    ]
    for raw, secret_val in json_cases:
        cleaned = redact_secrets(raw)
        assert secret_val not in cleaned
        assert "[REDACTED]" in cleaned

    assert '"ok":true' in redact_secrets('{"bridge_token":"tok-12345678","ok":true}')
    assert "tok-bearer-999" not in redact_secrets(
        '{"X-Bridge-Token": "tok-xyz98765", "Authorization": "Bearer tok-bearer-999"}'
    )
    assert redact_secrets('{"api_key": ""}') == '{"api_key": ""}'

    for short_secret in ("123456789", "12345678901", "123456789012", "1234567890123"):
        assert mask_secret_value(short_secret) == "****", short_secret

    assert mask_secret_value("12345678901234") == "1234...1234"
    assert mask_secret_value("1234...1234") == "1234...1234"
    assert mask_secret_value("sk-a...6789") == "sk-a...6789"


def test_subphase83_run_py_port_parser_and_shutdown_signals_uvicorn_exit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import importlib.util
    import time

    from app.api import health as health_api

    run_py_path = Path(__file__).resolve().parents[3] / "backend" / "run.py"
    spec = importlib.util.spec_from_file_location("rj_backend_run_test", run_py_path)
    assert spec is not None and spec.loader is not None
    run_mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(run_mod)

    assert run_mod.parse_bridge_port("8765", 9000) == 8765
    assert run_mod.parse_bridge_port(" 8770 ", 9000) == 8770
    for invalid_port in ("0", "65536", "70000", "abc", "\u00b2", ""):
        assert run_mod.parse_bridge_port(invalid_port, 8765) == 8765, invalid_port

    server = run_mod.create_uvicorn_server("127.0.0.1", 8799)
    assert server.config.timeout_graceful_shutdown == 1
    assert server.should_exit is False

    token = get_bridge_token()
    try:
        with TestClient(app, headers={"X-Bridge-Token": token}) as tc:
            # While PYTEST_CURRENT_TEST is present, shutdown endpoint must not trigger exit
            resp_test = tc.post("/api/system/shutdown")
            assert resp_test.status_code == 200
            assert resp_test.json() == {"status": "shutting_down"}
            time.sleep(0.05)
            assert server.should_exit is False

            # Outside pytest, POST /api/system/shutdown schedules server.should_exit = True
            monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
            monkeypatch.setattr(health_api, "_server_exit_delay_seconds", 0.01)
            resp_prod = tc.post("/api/system/shutdown")
            assert resp_prod.status_code == 200
            assert resp_prod.json() == {"status": "shutting_down"}

            deadline = time.monotonic() + 0.5
            while not server.should_exit and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.should_exit is True
    finally:
        health_api.register_server_exit_callback(None)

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
    assert_safe_redirect,
    decrypt_secret_from_storage,
    encrypt_secret_for_storage,
    is_blocked_hostname,
    mask_secret_value,
    mask_settings_secrets,
    redact_secrets,
    unmask_preserved_secrets,
    validate_ai_base_url,
    validate_redirect_url,
)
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

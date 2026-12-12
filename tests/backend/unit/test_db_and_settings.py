"""Unit tests for Sub-Phase 1.2: SQLite WAL DB, masked settings API, and crash recovery."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import inspect
from sqlmodel import Session, select

from app.core.config import reset_settings_cache
from app.core.logger import get_debug_log_path, get_system_log_path
from app.core.security import get_bridge_token
from app.db.database import (
    check_db_health,
    get_engine,
    init_db,
    recover_interrupted_jobs,
    reset_engine,
)
from app.db.models import AppSetting, ItemStatus, Job, JobItem, JobStatus


def _isolated_db_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    data_dir = tmp_path / "rjam_data"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    reset_engine()
    init_db()
    return data_dir


def test_sqlite_wal_schema_pragmas_and_cascade(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    try:
        data_dir = _isolated_db_env(monkeypatch, tmp_path)
        engine = get_engine()
        assert (data_dir / "metadata.sqlite3").exists()
        assert check_db_health(engine) is True

        inspector = inspect(engine)
        assert {"jobs", "job_items", "settings"} <= set(inspector.get_table_names())

        with engine.connect() as conn:
            journal_mode = conn.exec_driver_sql("PRAGMA journal_mode").scalar()
            foreign_keys = conn.exec_driver_sql("PRAGMA foreign_keys").scalar()
            busy_timeout = conn.exec_driver_sql("PRAGMA busy_timeout").scalar()
        assert str(journal_mode).lower() == "wal"
        assert int(foreign_keys) == 1
        assert int(busy_timeout) == 5000

        with Session(engine) as session:
            job = Job(job_uid="job-cascade-1", label="cascade")
            session.add(job)
            session.commit()
            session.refresh(job)

            item = JobItem(
                job_id=job.id,
                source_path="C:/in/photo.jpg",
                filename="photo.jpg",
                extension=".jpg",
            )
            session.add(item)
            session.commit()

        with Session(engine) as session:
            job_row = session.exec(select(Job).where(Job.job_uid == "job-cascade-1")).one()
            session.delete(job_row)
            session.commit()
            remaining_items = session.exec(select(JobItem)).all()
            assert remaining_items == []
    finally:
        reset_engine()


def test_health_reports_live_db_ok(unauth_client: TestClient) -> None:
    resp = unauth_client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["db_ok"] is True


def test_settings_auth_ssrf_and_validation_bounds(
    client: TestClient,
    unauth_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    try:
        _isolated_db_env(monkeypatch, tmp_path)

        assert unauth_client.get("/api/settings").status_code == 401
        assert (
            unauth_client.get("/api/settings", headers={"X-Bridge-Token": "bad"}).status_code
            == 403
        )

        # Direct payload updates work cleanly
        direct = client.put(
            "/api/settings",
            json={"provider": "OpenAI", "workers": 4, "hint": "editorial travel"},
        )
        assert direct.status_code == 200
        assert direct.json()["settings"]["provider"] == "OpenAI"
        assert direct.json()["settings"]["workers"] == 4

        # Wrapped {"settings": {...}} payload works too
        wrapped = client.put(
            "/api/settings",
            json={"settings": {"custom_base_url": "https://api.example.com/v1"}},
        )
        assert wrapped.status_code == 200
        assert wrapped.json()["settings"]["custom_base_url"] == "https://api.example.com/v1"

        # Local LLM explicit allowed port works
        local_llm = client.put(
            "/api/settings",
            json={"custom_base_url": "http://127.0.0.1:11434/v1"},
        )
        assert local_llm.status_code == 200

        # SSRF unsafe target returns HTTP 400
        ssrf = client.put(
            "/api/settings",
            json={"custom_base_url": "http://169.254.169.254/latest/meta-data/"},
        )
        assert ssrf.status_code == 400

        # Schema bounds return HTTP 422
        bad_workers = client.put("/api/settings", json={"workers": 999})
        assert bad_workers.status_code == 422
        bad_kw = client.put("/api/settings", json={"keyword_count": 2})
        assert bad_kw.status_code == 422
        bad_priority = client.put("/api/settings", json={"priority": "UltraMax"})
        assert bad_priority.status_code == 422

        # Switching provider without passing `model` syncs from selected_model_by_provider (or clears)
        seeded = client.put(
            "/api/settings",
            json={
                "provider": "OpenAI",
                "model": "test-openai-model",
                "selected_model_by_provider": {
                    "OpenAI": "test-openai-model",
                    "KoboiLLM": "test-koboillm-model",
                },
            },
        )
        assert seeded.status_code == 200
        assert seeded.json()["settings"]["model"] == "test-openai-model"

        switched_to_koboi = client.put("/api/settings", json={"provider": "KoboiLLM"})
        assert switched_to_koboi.status_code == 200
        assert switched_to_koboi.json()["settings"]["provider"] == "KoboiLLM"
        assert switched_to_koboi.json()["settings"]["model"] == "test-koboillm-model"

        switched_to_aivene = client.put("/api/settings", json={"provider": "Aivene"})
        assert switched_to_aivene.status_code == 200
        assert switched_to_aivene.json()["settings"]["provider"] == "Aivene"
        assert switched_to_aivene.json()["settings"]["model"] == ""
    finally:
        reset_engine()


def test_settings_secret_encryption_opaque_blobs_and_dead_key_drop(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    try:
        _isolated_db_env(monkeypatch, tmp_path)
        monkeypatch.chdir(tmp_path)

        # Case 1: With RJ_SAFE_STORAGE_KEY, plaintext API keys are sealed in SQLite & masked on GET
        monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "test-safe-key-123456")
        save_resp = client.put(
            "/api/settings",
            json={
                "provider": "OpenAI",
                "api_keys_by_provider": {"OpenAI": ["sk-alpha1234567890", "shortkey"]},
                "processed_cache": {"stale": 1},
                "completion_counter": 5,
                "installation_id": "legacy-uuid",
                "analytics_enabled": True,
                "api_key_paid": True,
                "console_visible": True,
                "api_keys": ["sk-legacyflat"],
            },
        )
        assert save_resp.status_code == 200
        body = save_resp.json()
        assert set(body["dropped_keys"]) >= {
            "processed_cache",
            "completion_counter",
            "installation_id",
            "analytics_enabled",
            "api_key_paid",
            "console_visible",
            "api_keys",
        }
        assert body["settings"]["api_keys_by_provider"]["OpenAI"] == ["sk-a...7890", "****"]

        # Never fall back to cwd rjmetadata_config.json
        assert not (tmp_path / "rjmetadata_config.json").exists()

        # Verify SQLite stores enc:v1:... ciphertext and drops dead keys
        with Session(get_engine()) as session:
            raw_keys_row = session.get(AppSetting, "api_keys_by_provider")
            assert raw_keys_row is not None
            stored_map = json.loads(raw_keys_row.value)
            assert all(tok.startswith("enc:v1:") for tok in stored_map["OpenAI"])
            assert "sk-alpha1234567890" not in raw_keys_row.value
            for dead_key in ("processed_cache", "completion_counter", "installation_id", "api_keys"):
                assert session.get(AppSetting, dead_key) is None

        # Saving back masked placeholders preserves original secrets
        resave = client.put(
            "/api/settings",
            json={
                "api_keys_by_provider": {
                    "OpenAI": ["sk-a...7890", "****", "sk-newadded999999"]
                }
            },
        )
        assert resave.status_code == 200
        assert resave.json()["settings"]["api_keys_by_provider"]["OpenAI"] == [
            "sk-a...7890",
            "****",
            "sk-n...9999",
        ]

        # Non-secret fields set to literal "****" must save verbatim instead of reverting
        non_secret_stars = client.put("/api/settings", json={"hint": "****"})
        assert non_secret_stars.status_code == 200
        assert non_secret_stars.json()["settings"]["hint"] == "****"

        # Case 2: Without RJ_SAFE_STORAGE_KEY, opaque enc:v1:... from Electron stays intact & masked
        monkeypatch.delenv("RJ_SAFE_STORAGE_KEY")
        opaque_blob = "enc:v1:ElectronSafeStorageCiphertextABC=="
        opaque_save = client.put(
            "/api/settings",
            json={"api_keys_by_provider": {"Custom": [opaque_blob]}},
        )
        assert opaque_save.status_code == 200
        assert opaque_save.json()["settings"]["api_keys_by_provider"]["Custom"] == ["****"]

        get_resp = client.get("/api/settings")
        assert get_resp.status_code == 200
        assert get_resp.json()["api_keys_by_provider"]["Custom"] == ["****"]
        assert opaque_blob not in get_resp.text

        # Saving back ["****"] preserves opaque_blob verbatim in SQLite
        preserve_opaque = client.put(
            "/api/settings",
            json={"api_keys_by_provider": {"Custom": ["****"]}},
        )
        assert preserve_opaque.status_code == 200
        with Session(get_engine()) as session:
            stored = json.loads(session.get(AppSetting, "api_keys_by_provider").value)
            assert stored["Custom"] == [opaque_blob]
    finally:
        reset_engine()


def test_legacy_import_endpoint_removed(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import app.schemas as schemas_pkg
    import app.schemas.schemas as schemas_mod

    try:
        _isolated_db_env(monkeypatch, tmp_path)
        assert not hasattr(schemas_pkg, "LegacyImportRequest")
        assert not hasattr(schemas_pkg, "LegacyImportResponse")
        assert not hasattr(schemas_mod, "LegacyImportRequest")
        assert not hasattr(schemas_mod, "LegacyImportResponse")

        resp = client.post("/api/settings/import-legacy", json={})
        assert resp.status_code == 404
    finally:
        reset_engine()


def test_crash_recovery_marks_stale_running_jobs_and_items_interrupted(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    try:
        _isolated_db_env(monkeypatch, tmp_path)
        engine = get_engine()

        with Session(engine) as session:
            stale_job = Job(
                job_uid="stale-job-1",
                label="interrupted-run",
                status=JobStatus.RUNNING,
                total_items=2,
            )
            stopping_job = Job(
                job_uid="stopping-job-2",
                label="stopping-run",
                status=JobStatus.STOPPING,
                total_items=1,
            )
            healthy_job = Job(
                job_uid="healthy-job-3",
                label="done-run",
                status=JobStatus.COMPLETED,
                total_items=1,
                completed_items=1,
            )
            session.add(stale_job)
            session.add(stopping_job)
            session.add(healthy_job)
            session.commit()
            session.refresh(stale_job)
            session.refresh(stopping_job)
            session.refresh(healthy_job)

            session.add(
                JobItem(
                    job_id=stale_job.id,
                    source_path="C:/in/a.jpg",
                    filename="a.jpg",
                    status=ItemStatus.COMPLETED,
                )
            )
            session.add(
                JobItem(
                    job_id=stale_job.id,
                    source_path="C:/in/b.jpg",
                    filename="b.jpg",
                    status=ItemStatus.RUNNING,
                )
            )
            session.add(
                JobItem(
                    job_id=stopping_job.id,
                    source_path="C:/in/c.jpg",
                    filename="c.jpg",
                    status=ItemStatus.RUNNING,
                )
            )
            session.add(
                JobItem(
                    job_id=healthy_job.id,
                    source_path="C:/in/d.jpg",
                    filename="d.jpg",
                    status=ItemStatus.COMPLETED,
                )
            )
            session.commit()

        summary = recover_interrupted_jobs(engine)
        assert summary == {"jobs_recovered": 2, "items_recovered": 2}

        with Session(engine) as session:
            j1 = session.exec(select(Job).where(Job.job_uid == "stale-job-1")).one()
            j2 = session.exec(select(Job).where(Job.job_uid == "stopping-job-2")).one()
            j3 = session.exec(select(Job).where(Job.job_uid == "healthy-job-3")).one()
            assert j1.status == JobStatus.INTERRUPTED
            assert j1.completed_items == 1
            assert j1.failed_items == 1
            assert j1.finished_at is not None
            assert j2.status == JobStatus.INTERRUPTED
            assert j2.failed_items == 1
            assert j3.status == JobStatus.COMPLETED

            items_b = session.exec(select(JobItem).where(JobItem.filename == "b.jpg")).one()
            assert items_b.status == ItemStatus.FAILED
            assert items_b.error_code == "INTERRUPTED"
            assert items_b.finished_at is not None

            items_d = session.exec(select(JobItem).where(JobItem.filename == "d.jpg")).one()
            assert items_d.status == ItemStatus.COMPLETED

        # Re-running recovery on clean state is a no-op
        assert recover_interrupted_jobs(engine) == {"jobs_recovered": 0, "items_recovered": 0}
        assert get_bridge_token() != ""
    finally:
        reset_engine()


def test_job_cancelled_items_migration_and_lifespan_temp_cleanup(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from app.core.config import reset_settings_cache
    from app.main import app

    data_dir = tmp_path / "rjam_migration_data"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(data_dir))
    monkeypatch.setenv("RJ_LOGS_DIR", str(data_dir / "logs"))
    reset_settings_cache()
    reset_engine()

    try:
        # Simulate pre-Phase-4 SQLite DB lacking `cancelled_items` on `jobs`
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
                    settings_snapshot_json TEXT NOT NULL DEFAULT '{}',
                    error_message TEXT,
                    started_at DATETIME,
                    finished_at DATETIME,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL
                )
                """
            )

        stale_dir = data_dir / "temp" / "orphaned_job_temp"
        stale_dir.mkdir(parents=True)
        (stale_dir / "stale.jpg").write_bytes(b"stale")

        with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as tc:
            resp = tc.get("/health")
            assert resp.status_code == 200
            assert resp.json()["db_ok"] is True

        # Startup lifespan cleared stale temp directory and added cancelled_items column
        assert not stale_dir.exists()
        cols = {row[1] for row in engine.connect().exec_driver_sql("PRAGMA table_info(jobs)").fetchall()}
        assert "cancelled_items" in cols

        with Session(engine) as session:
            job = Job(
                job_uid="cancelled-count-job",
                label="cancelled-check",
                status=JobStatus.STOPPED,
                total_items=2,
                completed_items=1,
                cancelled_items=1,
            )
            session.add(job)
            session.commit()
            session.refresh(job)
            assert job.cancelled_items == 1
    finally:
        reset_engine()
        reset_settings_cache()


def test_reveal_keys_endpoint_auth_scoping_no_logging_and_masked_settings(
    client: TestClient,
    unauth_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    try:
        _isolated_db_env(monkeypatch, tmp_path)
        reset_settings_cache()
        monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "reveal-test-safe-key-999")

        assert unauth_client.post("/api/settings/reveal-keys", json={"provider": "OpenAI"}).status_code == 401
        assert (
            unauth_client.post(
                "/api/settings/reveal-keys",
                headers={"X-Bridge-Token": "wrong-token"},
                json={"provider": "OpenAI"},
            ).status_code
            == 403
        )
        assert client.post("/api/settings/reveal-keys", json={"provider": "   "}).status_code == 422

        bad_provider = client.post("/api/settings/reveal-keys", json={"provider": "NonExistent"})
        assert bad_provider.status_code == 400
        assert bad_provider.headers.get("X-Error-Code") == "PROVIDER_NOT_CONFIGURED"

        openai_key_1 = "sk-openai-reveal-alpha-111111"
        openai_key_2 = "sk-openai-reveal-beta-222222"
        koboi_key = "kb-koboillm-reveal-gamma-333333"

        saved = client.put(
            "/api/settings",
            json={
                "provider": "OpenAI",
                "api_keys_by_provider": {
                    "OpenAI": [openai_key_1, openai_key_2],
                    "KoboiLLM": [koboi_key],
                },
            },
        )
        assert saved.status_code == 200
        assert openai_key_1 not in saved.text
        assert koboi_key not in saved.text

        # GET /api/settings remains strictly masked and exposes non-sensitive key lengths
        masked_get = client.get("/api/settings")
        assert masked_get.status_code == 200
        assert openai_key_1 not in masked_get.text
        assert masked_get.json()["api_keys_by_provider"]["OpenAI"] == ["sk-o...1111", "sk-o...2222"]
        assert masked_get.json()["api_key_lengths_by_provider"]["OpenAI"] == [
            len(openai_key_1),
            len(openai_key_2),
        ]
        assert masked_get.json()["api_key_lengths_by_provider"]["KoboiLLM"] == [len(koboi_key)]

        # Reveal returns decrypted keys strictly for requested provider with Cache-Control: no-store
        revealed = client.post("/api/settings/reveal-keys", json={"provider": "OpenAI"})
        assert revealed.status_code == 200
        assert revealed.headers.get("Cache-Control") == "no-store"
        body = revealed.json()
        assert body["provider"] == "OpenAI"
        assert body["api_keys"] == [openai_key_1, openai_key_2]
        assert body["count"] == 2
        assert koboi_key not in revealed.text

        # Case-insensitive provider id lookup resolves canonical preset name
        revealed_id = client.post("/api/settings/reveal-keys", json={"provider": "openai"})
        assert revealed_id.status_code == 200
        assert revealed_id.json()["provider"] == "OpenAI"
        assert revealed_id.json()["api_keys"] == [openai_key_1, openai_key_2]

        # Provider with no keys returns empty list cleanly
        empty_rev = client.post("/api/settings/reveal-keys", json={"provider": "Aivene"})
        assert empty_rev.status_code == 200
        assert empty_rev.json() == {"provider": "Aivene", "api_keys": [], "count": 0}

        # GET /api/settings and PUT /api/settings still mask after reveal
        after_get = client.get("/api/settings")
        assert after_get.status_code == 200
        assert openai_key_1 not in after_get.text

        # Plaintext revealed secrets must never be written to disk logs
        for log_path in (get_system_log_path(), get_debug_log_path()):
            if log_path.is_file():
                log_text = log_path.read_text(encoding="utf-8", errors="replace")
                assert openai_key_1 not in log_text
                assert openai_key_2 not in log_text
                assert koboi_key not in log_text

        # Undecryptable enc:v1:... blobs (when RJ_SAFE_STORAGE_KEY is absent) are never exposed
        monkeypatch.delenv("RJ_SAFE_STORAGE_KEY")
        opaque_cipher = "enc:v1:ElectronSafeStorageOnlyBlobXYZ=="
        client.put("/api/settings", json={"api_keys_by_provider": {"Custom": [opaque_cipher]}})
        opaque_get = client.get("/api/settings")
        assert opaque_get.status_code == 200
        assert opaque_get.json()["api_key_lengths_by_provider"]["Custom"] == [0]
        opaque_rev = client.post("/api/settings/reveal-keys", json={"provider": "Custom"})
        assert opaque_rev.status_code == 200
        assert opaque_rev.json() == {"provider": "Custom", "api_keys": [], "count": 0}
        assert opaque_cipher not in opaque_rev.text
    finally:
        reset_engine()


def test_removed_legacy_providers_normalize_gracefully_and_key_lengths_are_read_only(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.services.pipeline_service import build_pipeline_config

    try:
        _isolated_db_env(monkeypatch, tmp_path)
        monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "legacy-provider-fallback-key")

        # 1. Existing SQLite row referencing removed provider without custom_base_url -> Gemini
        with Session(get_engine()) as session:
            session.add(AppSetting(key="provider", value=json.dumps("Groq")))
            session.add(AppSetting(key="model", value=json.dumps("stale-groq-vision")))
            session.add(
                AppSetting(
                    key="selected_model_by_provider",
                    value=json.dumps({"Gemini": "gemini-vision-test"}),
                )
            )
            session.commit()

        loaded = client.get("/api/settings")
        assert loaded.status_code == 200
        assert loaded.json()["provider"] == "Gemini"
        assert loaded.json()["model"] == "gemini-vision-test"

        # 2. Existing SQLite row referencing removed provider WITH custom_base_url -> Custom
        with Session(get_engine()) as session:
            rec_p = session.get(AppSetting, "provider")
            assert rec_p is not None
            rec_p.value = json.dumps("iLabs")
            session.add(rec_p)
            session.add(
                AppSetting(
                    key="custom_base_url",
                    value=json.dumps("https://proxy.example.com/v1"),
                )
            )
            session.commit()

        loaded_custom = client.get("/api/settings")
        assert loaded_custom.status_code == 200
        assert loaded_custom.json()["provider"] == "Custom"

        # 3. Echoing read-only api_key_lengths_by_provider on PUT is silently ignored (not dropped)
        put_resp = client.put(
            "/api/settings",
            json={
                "provider": "Aivene",
                "api_key_lengths_by_provider": {"Aivene": [99]},
            },
        )
        assert put_resp.status_code == 200
        assert "api_key_lengths_by_provider" not in put_resp.json()["dropped_keys"]
        assert put_resp.json()["settings"]["provider"] == "Aivene"

        # 4. build_pipeline_config normalizes removed legacy providers safely
        cfg_gemini = build_pipeline_config({"provider": "Mistral", "custom_base_url": ""})
        assert cfg_gemini.provider == "Gemini"
        cfg_custom = build_pipeline_config(
            {"provider": "Blackbox", "custom_base_url": "https://my.proxy/v1"}
        )
        assert cfg_custom.provider == "Custom"
    finally:
        reset_engine()
        reset_settings_cache()


def test_subphase67_settings_reset_factory_reset_and_tools_path_consolidation(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import sys

    from app.core.config import (
        get_legacy_windows_tools_dir,
        get_settings,
        migrate_legacy_tools_dir,
        reset_settings_cache,
    )
    from app.services import dependency_service
    from app.services.queue_service import reset_queue_service

    # 1. Consolidated tools_dir resolves to app_data_dir/tools and honors RJ_TOOLS_DIR + legacy migration
    local_root = tmp_path / "localappdata_root"
    monkeypatch.setenv("LOCALAPPDATA", str(local_root))
    monkeypatch.delenv("RJ_APP_DATA_DIR", raising=False)
    monkeypatch.delenv("RJ_TOOLS_DIR", raising=False)
    reset_settings_cache()
    if sys.platform == "win32":
        assert get_settings().tools_dir == local_root / ".rjautometadata" / "tools"
        legacy_dir = get_legacy_windows_tools_dir()
        assert legacy_dir == local_root / "RJ Auto Metadata" / "tools"
        assert legacy_dir is not None
        (legacy_dir / "exiftool").mkdir(parents=True, exist_ok=True)
        (legacy_dir / "exiftool" / "exiftool.exe").write_bytes(b"legacy-exif")
        assert migrate_legacy_tools_dir() is True
        assert (get_settings().tools_dir / "exiftool" / "exiftool.exe").is_file()
        assert not legacy_dir.exists()

        # Electron injects RJ_APP_DATA_DIR and RJ_TOOLS_DIR pointing to default app_data_dir/tools;
        # legacy migration and per-tool fallback for remaining legacy tools must still execute.
        default_app_data = local_root / ".rjautometadata"
        default_tools = default_app_data / "tools"
        monkeypatch.setenv("RJ_APP_DATA_DIR", str(default_app_data))
        monkeypatch.setenv("RJ_TOOLS_DIR", str(default_tools))
        reset_settings_cache()
        assert get_legacy_windows_tools_dir() == legacy_dir
        (legacy_dir / "exiftool").mkdir(parents=True, exist_ok=True)
        (legacy_dir / "exiftool" / "exiftool.exe").write_bytes(b"stale-duplicate")
        (legacy_dir / "ffmpeg").mkdir(parents=True, exist_ok=True)
        (legacy_dir / "ffmpeg" / "ffmpeg.exe").write_bytes(b"legacy-ffmpeg")
        assert migrate_legacy_tools_dir() is True
        assert (default_tools / "exiftool" / "exiftool.exe").read_bytes() == b"legacy-exif"
        assert (default_tools / "ffmpeg" / "ffmpeg.exe").read_bytes() == b"legacy-ffmpeg"

    custom_tools = tmp_path / "custom_tools_override"
    monkeypatch.setenv("RJ_TOOLS_DIR", str(custom_tools))
    reset_settings_cache()
    assert get_settings().tools_dir == custom_tools
    if sys.platform == "win32":
        assert get_legacy_windows_tools_dir() is None
        assert migrate_legacy_tools_dir() is False

    custom_data = tmp_path / "custom_appdata_override"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(custom_data))
    monkeypatch.delenv("RJ_TOOLS_DIR", raising=False)
    reset_settings_cache()
    if sys.platform == "win32":
        assert get_legacy_windows_tools_dir() is None
        assert migrate_legacy_tools_dir() is False

    # 2. skip_move_originals_confirm persistence + POST /api/settings/reset + POST /api/system/factory-reset
    try:
        data_root = _isolated_db_env(monkeypatch, tmp_path)
        tools_dir = data_root / "tools"
        monkeypatch.setenv("RJ_TOOLS_DIR", str(tools_dir))
        monkeypatch.setenv("RJ_SAFE_STORAGE_KEY", "subphase67-reset-master-key")
        reset_settings_cache()
        tools_dir.mkdir(parents=True, exist_ok=True)
        (tools_dir / "exiftool").mkdir(parents=True, exist_ok=True)
        (tools_dir / "exiftool" / "exiftool.exe").write_bytes(b"dummy-exif")

        # Sentinel files outside wiped dirs (safe_storage.bin + user output file) must remain intact
        safe_bin = data_root / "safe_storage.bin"
        safe_bin.write_bytes(b"sealed-key-sentinel")
        user_out_dir = tmp_path / "user_output"
        user_out_dir.mkdir(parents=True, exist_ok=True)
        user_asset = user_out_dir / "keep_me.jpg"
        user_asset.write_bytes(b"keep-user-media")

        # Cache & temp & logs sentinels inside AppData
        (data_root / "cache" / "thumbs").mkdir(parents=True, exist_ok=True)
        (data_root / "cache" / "thumbs" / "abc.jpg").write_bytes(b"thumb")
        (data_root / "temp" / "old_run").mkdir(parents=True, exist_ok=True)
        (data_root / "temp" / "old_run" / "scratch.jpg").write_bytes(b"tmp")

        assert client.get("/api/settings").json()["skip_move_originals_confirm"] is False
        save_resp = client.put(
            "/api/settings",
            json={
                "provider": "OpenAI",
                "model": "gpt-5-mini",
                "api_keys_by_provider": {"OpenAI": ["sk-reset-me-123456"]},
                "move_processed_originals": True,
                "skip_move_originals_confirm": True,
                "vision_max_edge_px": 1536,
            },
        )
        assert save_resp.status_code == 200
        assert save_resp.json()["settings"]["skip_move_originals_confirm"] is True

        # Seed a job so reset-settings preserves history while factory-reset wipes it
        with Session(get_engine()) as session:
            job = Job(
                job_uid="reset-check-job",
                label="keep-during-settings-reset",
                status=JobStatus.COMPLETED,
                total_items=1,
                completed_items=1,
            )
            session.add(job)
            session.commit()
            session.refresh(job)
            assert job.id is not None
            saved_job_id = job.id

            # Active DB job blocks both /api/settings/reset and /api/system/factory-reset with 409
            job.status = JobStatus.RUNNING
            session.add(job)
            session.commit()

        assert client.post("/api/settings/reset").status_code == 409
        assert client.post("/api/system/factory-reset").status_code == 409

        with Session(get_engine()) as session:
            rec = session.get(Job, saved_job_id)
            assert rec is not None
            rec.status = JobStatus.COMPLETED
            session.add(rec)
            session.commit()

        # Reset Settings restores defaults & clears keys, while keeping jobs & tools intact
        reset_resp = client.post("/api/settings/reset")
        assert reset_resp.status_code == 200
        reset_data = reset_resp.json()["settings"]
        assert reset_data["provider"] == "Gemini"
        assert reset_data["model"] == ""
        assert reset_data["api_keys_by_provider"] == {}
        assert reset_data["move_processed_originals"] is False
        assert reset_data["skip_move_originals_confirm"] is False
        assert reset_data["vision_max_edge_px"] == 1024
        with Session(get_engine()) as session:
            assert session.get(Job, saved_job_id) is not None
        assert (tools_dir / "exiftool" / "exiftool.exe").is_file()

        # Active download blocks factory-reset with 409
        monkeypatch.setattr(dependency_service, "_DOWNLOAD_STATUS", {"ffmpeg": {"status": "downloading"}})
        # system.py imported is_download_active, which checks dependency_service._DOWNLOAD_STATUS
        assert client.post("/api/system/factory-reset").status_code == 409
        dependency_service.reset_download_state()

        # Factory Reset wipes SQLite, cache, temp, logs, and AppData tools cleanly while preserving safe_storage.bin & user files
        factory_resp = client.post("/api/system/factory-reset")
        assert factory_resp.status_code == 200
        f_body = factory_resp.json()
        assert f_body["status"] == "ok"
        assert f_body["settings"]["provider"] == "Gemini"
        assert f_body["settings"]["skip_move_originals_confirm"] is False

        with Session(get_engine()) as session:
            assert session.exec(select(Job)).all() == []
            assert session.exec(select(AppSetting)).all() == []

        assert not (data_root / "cache" / "thumbs" / "abc.jpg").exists()
        assert not (data_root / "temp" / "old_run").exists()
        assert not (tools_dir / "exiftool" / "exiftool.exe").exists()
        assert safe_bin.is_file()
        assert user_asset.is_file()
    finally:
        reset_queue_service()
        reset_engine()
        reset_settings_cache()


def test_factory_reset_checkpoints_wal_unlinks_main_before_sidecars_and_surfaces_db_errors(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from sqlalchemy.exc import OperationalError

    from app.api import system as system_api
    from app.services.queue_service import reset_queue_service

    # Case 1: PRAGMA wal_checkpoint(TRUNCATE) executes before engine disposal,
    # and metadata.sqlite3 is unlinked strictly before -wal and -shm.
    with monkeypatch.context() as mp:
        try:
            data_root = _isolated_db_env(mp, tmp_path / "case1")
            mp.setenv("RJ_SAFE_STORAGE_KEY", "subphase74-reset-key")
            reset_settings_cache()

            resp_save = client.put(
                "/api/settings",
                json={
                    "provider": "OpenAI",
                    "api_keys_by_provider": {"OpenAI": ["sk-wal-test-123456"]},
                },
            )
            assert resp_save.status_code == 200

            db_path = data_root / "metadata.sqlite3"
            wal_path = Path(f"{db_path}-wal")
            shm_path = Path(f"{db_path}-shm")
            if not wal_path.exists():
                wal_path.write_bytes(b"wal-sentinel")
            if not shm_path.exists():
                shm_path.write_bytes(b"shm-sentinel")

            events: list[tuple[str, str]] = []
            real_reset_engine = system_api.reset_engine
            real_get_engine = system_api.get_engine
            real_unlink = Path.unlink

            class _RecordingConn:
                def __init__(self, inner):
                    self._inner = inner

                def exec_driver_sql(self, sql, *args, **kwargs):
                    if "wal_checkpoint(TRUNCATE)" in str(sql):
                        events.append(("checkpoint", str(sql)))
                    return self._inner.exec_driver_sql(sql, *args, **kwargs)

                def __enter__(self):
                    self._inner.__enter__()
                    return self

                def __exit__(self, *args):
                    return self._inner.__exit__(*args)

                def execution_options(self, **kwargs):
                    return _RecordingConn(self._inner.execution_options(**kwargs))

            class _RecordingEngine:
                def __init__(self, inner):
                    self._inner = inner

                def connect(self):
                    return _RecordingConn(self._inner.connect())

                def __getattr__(self, item):
                    return getattr(self._inner, item)

            get_engine_call_count = 0

            def spy_get_engine():
                nonlocal get_engine_call_count
                get_engine_call_count += 1
                eng = real_get_engine()
                # Call 1 is the active-job Session check; Call 2 is the pre-dispose WAL checkpoint
                if get_engine_call_count == 2:
                    return _RecordingEngine(eng)
                return eng

            def spy_reset_engine():
                events.append(("reset_engine", "disposed"))
                real_reset_engine()
                # Re-seed dummy sidecars right after engine disposal if SQLite auto-cleaned them
                # so we explicitly verify main DB unlink precedes sidecar unlinks.
                if db_path.exists():
                    if not wal_path.exists():
                        wal_path.write_bytes(b"wal-after-dispose")
                    if not shm_path.exists():
                        shm_path.write_bytes(b"shm-after-dispose")

            def spy_unlink(self: Path, *args, **kwargs):
                if self.name.startswith("metadata.sqlite3"):
                    events.append(("unlink", self.name))
                return real_unlink(self, *args, **kwargs)

            mp.setattr(system_api, "get_engine", spy_get_engine)
            mp.setattr(system_api, "reset_engine", spy_reset_engine)
            mp.setattr(Path, "unlink", spy_unlink)

            reset_resp = client.post("/api/system/factory-reset")
            assert reset_resp.status_code == 200

            checkpoint_idx = next(i for i, e in enumerate(events) if e[0] == "checkpoint")
            reset_idx = next(i for i, e in enumerate(events) if e[0] == "reset_engine")
            main_unlink_idx = next(
                i for i, e in enumerate(events) if e == ("unlink", "metadata.sqlite3")
            )
            wal_unlink_idx = next(
                i for i, e in enumerate(events) if e == ("unlink", "metadata.sqlite3-wal")
            )
            shm_unlink_idx = next(
                i for i, e in enumerate(events) if e == ("unlink", "metadata.sqlite3-shm")
            )
            assert checkpoint_idx < reset_idx < main_unlink_idx < wal_unlink_idx < shm_unlink_idx
        finally:
            reset_queue_service()
            reset_engine()
            reset_settings_cache()

    # Case 2: When metadata.sqlite3 unlink raises OSError (file locked on Windows),
    # -wal and -shm are NOT unlinked, and the fallback SQL DELETE + VACUUM wipes DB cleanly.
    with monkeypatch.context() as mp:
        try:
            _isolated_db_env(mp, tmp_path / "case2")
            mp.setenv("RJ_SAFE_STORAGE_KEY", "subphase74-reset-key-2")
            reset_settings_cache()

            assert (
                client.put(
                    "/api/settings",
                    json={
                        "provider": "OpenAI",
                        "api_keys_by_provider": {"OpenAI": ["sk-locked-123456"]},
                    },
                ).status_code
                == 200
            )
            with Session(get_engine()) as session:
                session.add(
                    Job(job_uid="locked-fallback-job", label="locked", status=JobStatus.COMPLETED)
                )
                session.commit()

            unlink_attempts: list[str] = []
            real_unlink = Path.unlink

            def lock_main_db_unlink(self: Path, *args, **kwargs):
                if self.name.startswith("metadata.sqlite3"):
                    unlink_attempts.append(self.name)
                if self.name == "metadata.sqlite3":
                    raise PermissionError("Simulated Windows lock on metadata.sqlite3")
                return real_unlink(self, *args, **kwargs)

            mp.setattr(Path, "unlink", lock_main_db_unlink)

            resp = client.post("/api/system/factory-reset")
            assert resp.status_code == 200
            assert unlink_attempts == ["metadata.sqlite3"]
            with Session(get_engine()) as session:
                assert session.exec(select(Job)).all() == []
                assert session.exec(select(AppSetting)).all() == []
        finally:
            reset_queue_service()
            reset_engine()
            reset_settings_cache()

    # Case 3: DB wipe errors during fallback DELETE/VACUUM are NOT silently masked (HTTP 500).
    with monkeypatch.context() as mp:
        try:
            _isolated_db_env(mp, tmp_path / "case3")
            mp.setenv("RJ_SAFE_STORAGE_KEY", "subphase74-reset-key-3")
            reset_settings_cache()

            assert (
                client.put(
                    "/api/settings",
                    json={
                        "provider": "OpenAI",
                        "api_keys_by_provider": {"OpenAI": ["sk-err-123456"]},
                    },
                ).status_code
                == 200
            )

            real_unlink = Path.unlink

            def always_lock_main_db(self: Path, *args, **kwargs):
                if self.name == "metadata.sqlite3":
                    raise PermissionError("Simulated locked main DB")
                return real_unlink(self, *args, **kwargs)

            real_get_engine = system_api.get_engine
            get_engine_calls = 0

            class _FailingDeleteConn:
                def __init__(self, ctx):
                    self._ctx = ctx
                    self._conn = None

                def exec_driver_sql(self, sql, *args, **kwargs):
                    if str(sql).startswith("DELETE FROM settings"):
                        raise OperationalError(
                            "DELETE FROM settings", {}, Exception("database is locked")
                        )
                    return self._conn.exec_driver_sql(sql, *args, **kwargs)

                def __enter__(self):
                    self._conn = self._ctx.__enter__()
                    return self

                def __exit__(self, *args):
                    return self._ctx.__exit__(*args)

            class _FailingEngine:
                def __init__(self, inner):
                    self._inner = inner

                def begin(self):
                    return _FailingDeleteConn(self._inner.begin())

                def __getattr__(self, item):
                    return getattr(self._inner, item)

            def fail_fallback_engine():
                nonlocal get_engine_calls
                get_engine_calls += 1
                eng = real_get_engine()
                # Call 1 = running_job check, Call 2 = pre-dispose WAL checkpoint, Call 3 = fallback wipe
                if get_engine_calls == 3:
                    return _FailingEngine(eng)
                return eng

            mp.setattr(Path, "unlink", always_lock_main_db)
            mp.setattr(system_api, "get_engine", fail_fallback_engine)

            err_resp = client.post("/api/system/factory-reset")
            assert err_resp.status_code == 500
            assert err_resp.headers.get("X-Error-Code") == "FACTORY_RESET_DB_FAILED"
            assert "could not wipe" in err_resp.json()["detail"].lower()
        finally:
            reset_queue_service()
            reset_engine()
            reset_settings_cache()

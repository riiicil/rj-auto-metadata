"""Shared pytest fixtures and isolated test environment setup for RJ Auto Metadata."""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest
from sqlmodel import Session

_TMP_APPDATA = tempfile.mkdtemp(prefix="rj_meta_test_")
_TMP_DATA_DIR = str(Path(_TMP_APPDATA) / ".rjautometadata")
_TMP_LOGS_DIR = str(Path(_TMP_APPDATA) / ".rjautometadata" / "logs")
_TMP_TOOLS_DIR = str(Path(_TMP_APPDATA) / "RJ Auto Metadata" / "tools")

os.environ["APPDATA"] = _TMP_APPDATA
os.environ["LOCALAPPDATA"] = _TMP_APPDATA
os.environ["RJ_APP_DATA_DIR"] = _TMP_DATA_DIR
os.environ["RJ_LOGS_DIR"] = _TMP_LOGS_DIR
os.environ["RJ_TOOLS_DIR"] = _TMP_TOOLS_DIR
os.environ["RJ_BRIDGE_TOKEN"] = "test-bridge-token-rjautometadata"

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi.testclient import TestClient

from app.core.config import ensure_app_dirs, reset_settings_cache
from app.core.logger import clear_event_history, clear_job_log_cache
from app.core.security import get_bridge_token
from app.db.database import get_engine, init_db, reset_engine
from app.main import app


@pytest.fixture(scope="session", autouse=True)
def setup_test_environment():
    """Isolate app data, SQLite DB, logs, and tools directories into a temporary root."""
    reset_settings_cache()
    reset_engine()
    clear_job_log_cache()
    clear_event_history()
    ensure_app_dirs()
    init_db()
    yield
    reset_engine()
    clear_job_log_cache()
    clear_event_history()
    shutil.rmtree(_TMP_APPDATA, ignore_errors=True)


@pytest.fixture
def db_session():
    """Yield an isolated SQLModel Session bound to the temporary test database."""
    with Session(get_engine()) as session:
        yield session


@pytest.fixture
def client():
    """Authenticated FastAPI TestClient carrying X-Bridge-Token."""
    with TestClient(app, headers={"X-Bridge-Token": get_bridge_token()}) as c:
        yield c


@pytest.fixture
def unauth_client():
    """Unauthenticated FastAPI TestClient without X-Bridge-Token."""
    with TestClient(app) as c:
        yield c

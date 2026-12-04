"""RJ Auto Metadata runtime configuration.

Resolves local app data, logs, temp scratch, and on-demand tool directories dynamically
so environment variable overrides in tests and Electron launches always apply cleanly.
"""

from __future__ import annotations

import contextlib
import importlib.metadata
import json
import os
import shutil
import sys
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


def resolve_app_version() -> str:
    """Resolve app version dynamically from env, root package.json (dev), or package metadata."""
    env_ver = (os.environ.get("RJ_APP_VERSION") or "").strip()
    if env_ver:
        return env_ver

    repo_pkg = Path(__file__).resolve().parents[3] / "package.json"
    if repo_pkg.is_file():
        try:
            payload = json.loads(repo_pkg.read_text(encoding="utf-8"))
            if isinstance(payload, dict) and payload.get("name") == "rj-auto-metadata":
                ver = str(payload.get("version") or "").strip()
                if ver:
                    return ver
        except (OSError, ValueError):
            pass

    try:
        dist_ver = importlib.metadata.version("rj-auto-metadata-backend")
        if dist_ver and dist_ver.strip():
            return dist_ver.strip()
    except importlib.metadata.PackageNotFoundError:
        pass

    return "0.0.0-dev"


class Settings(BaseSettings):
    """Application settings loaded from environment variables or defaults."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "RJ Auto Metadata"
    app_version: str = Field(default_factory=resolve_app_version)
    debug: bool = False

    host: str = Field(default="127.0.0.1")
    port: int = Field(default=8765)

    @property
    def app_data_dir(self) -> Path:
        override = (os.environ.get("RJ_APP_DATA_DIR") or "").strip()
        if override:
            return Path(override)
        if sys.platform == "win32":
            base = (os.environ.get("LOCALAPPDATA") or "").strip() or str(Path.home())
            return Path(base) / ".rjautometadata"
        if sys.platform == "darwin":
            return Path.home() / "Library" / "Application Support" / "RJ Auto Metadata"
        xdg = (os.environ.get("XDG_DATA_HOME") or "").strip()
        base_dir = Path(xdg) if xdg else (Path.home() / ".local" / "share")
        return base_dir / "rj-auto-metadata"

    @property
    def app_data_root(self) -> Path:
        return self.app_data_dir

    @property
    def db_path(self) -> Path:
        return self.app_data_dir / "metadata.sqlite3"

    @property
    def logs_dir(self) -> Path:
        override = (os.environ.get("RJ_LOGS_DIR") or "").strip()
        if override:
            return Path(override)
        return self.app_data_dir / "logs"

    @property
    def temp_dir(self) -> Path:
        return self.app_data_dir / "temp"

    @property
    def cache_dir(self) -> Path:
        return self.app_data_dir / "cache"

    @property
    def tools_dir(self) -> Path:
        override = (os.environ.get("RJ_TOOLS_DIR") or "").strip()
        if override:
            return Path(override)
        return self.app_data_dir / "tools"


def _paths_equal(a: Path, b: Path) -> bool:
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return os.path.normcase(os.path.normpath(str(a))) == os.path.normcase(
            os.path.normpath(str(b))
        )


def get_legacy_windows_tools_dir() -> Path | None:
    """Return the pre-consolidation Windows tools directory unless pointing to custom overrides."""
    if sys.platform != "win32":
        return None
    base = (os.environ.get("LOCALAPPDATA") or "").strip() or str(Path.home())
    default_app_data = Path(base) / ".rjautometadata"
    default_tools_dir = default_app_data / "tools"

    app_data_override = (os.environ.get("RJ_APP_DATA_DIR") or "").strip()
    if app_data_override and not _paths_equal(Path(app_data_override), default_app_data):
        return None

    tools_override = (os.environ.get("RJ_TOOLS_DIR") or "").strip()
    if tools_override and not _paths_equal(Path(tools_override), default_tools_dir):
        return None

    return Path(base) / "RJ Auto Metadata" / "tools"


def migrate_legacy_tools_dir() -> bool:
    """Migrate tools from legacy %LOCALAPPDATA%/RJ Auto Metadata/tools/ into app_data_dir/tools/."""
    legacy_dir = get_legacy_windows_tools_dir()
    if legacy_dir is None or not legacy_dir.is_dir():
        return False

    target_dir = get_settings().tools_dir
    if _paths_equal(legacy_dir, target_dir):
        return False

    tool_names = ("exiftool", "ghostscript", "ffmpeg")
    moved_any = False
    for name in tool_names:
        src = legacy_dir / name
        dst = target_dir / name
        if src.exists() and not dst.exists():
            try:
                target_dir.mkdir(parents=True, exist_ok=True)
                shutil.move(str(src), str(dst))
                moved_any = True
            except OSError:
                continue

    with contextlib.suppress(OSError):
        if legacy_dir.is_dir() and not any(legacy_dir.iterdir()):
            legacy_dir.rmdir()
            parent = legacy_dir.parent
            if parent.name == "RJ Auto Metadata" and parent.is_dir() and not any(parent.iterdir()):
                parent.rmdir()

    return moved_any


settings = Settings()


def get_settings() -> Settings:
    """Return the active runtime settings instance."""
    return settings


def reset_settings_cache() -> Settings:
    """Refresh the global settings instance (primarily for test isolation)."""
    global settings
    settings = Settings()
    return settings


def ensure_app_dirs() -> None:
    """Create local runtime directories if they do not exist."""
    active = get_settings()
    active.app_data_dir.mkdir(parents=True, exist_ok=True)
    active.logs_dir.mkdir(parents=True, exist_ok=True)
    active.temp_dir.mkdir(parents=True, exist_ok=True)
    active.cache_dir.mkdir(parents=True, exist_ok=True)
    active.tools_dir.mkdir(parents=True, exist_ok=True)

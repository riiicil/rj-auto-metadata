"""RJ Auto Metadata runtime configuration.

Resolves local app data, logs, temp scratch, and on-demand tool directories dynamically
so environment variable overrides in tests and Electron launches always apply cleanly.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables or defaults."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "RJ Auto Metadata"
    app_version: str = "4.0.0-dev.0"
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
        if sys.platform == "win32":
            base = (os.environ.get("LOCALAPPDATA") or "").strip() or str(Path.home())
            return Path(base) / "RJ Auto Metadata" / "tools"
        return self.app_data_dir / "tools"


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

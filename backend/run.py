"""RJ Auto Metadata — Backend Startup Script.

Run this instead of 'python -m uvicorn app.main:app' so WindowsProactorEventLoopPolicy
and UTF-8 stdio are configured before uvicorn initializes an event loop.
"""

from __future__ import annotations

import asyncio
import os
import sys
from contextlib import suppress
from pathlib import Path

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

with suppress(AttributeError, OSError, ValueError):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

_BACKEND_DIR = Path(__file__).parent.resolve()
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

import uvicorn

from app.api import health
from app.core.config import get_settings
from app.main import app as fastapi_app


def parse_bridge_port(raw_port: str, fallback: int) -> int:
    """Parse an ASCII TCP port within 1..65535, returning fallback otherwise."""
    cleaned = str(raw_port or "").strip()
    if cleaned.isascii() and cleaned.isdigit():
        parsed = int(cleaned)
        if 1 <= parsed <= 65535:
            return parsed
    return fallback


def create_uvicorn_server(host: str, port: int) -> uvicorn.Server:
    """Create a Uvicorn server wired to exit cleanly on POST /api/system/shutdown."""
    config = uvicorn.Config(
        fastapi_app,
        host=host,
        port=port,
        log_level="info",
        access_log=False,
        log_config=None,
        timeout_graceful_shutdown=1,
    )
    server = uvicorn.Server(config)

    def _signal_server_exit() -> None:
        server.should_exit = True

    health.register_server_exit_callback(_signal_server_exit)
    return server


if __name__ == "__main__":
    settings = get_settings()
    bridge_host = (os.environ.get("RJ_BRIDGE_HOST") or "").strip() or settings.host
    raw_port = (os.environ.get("RJ_BRIDGE_PORT") or "").strip()
    bridge_port = parse_bridge_port(raw_port, int(settings.port))
    server = create_uvicorn_server(bridge_host, bridge_port)
    server.run()

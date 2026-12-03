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

from app.core.config import get_settings
from app.main import app as fastapi_app

if __name__ == "__main__":
    settings = get_settings()
    bridge_host = (os.environ.get("RJ_BRIDGE_HOST") or "").strip() or settings.host
    raw_port = (os.environ.get("RJ_BRIDGE_PORT") or "").strip()
    bridge_port = int(raw_port) if raw_port.isdigit() else int(settings.port)
    uvicorn.run(
        fastapi_app,
        host=bridge_host,
        port=bridge_port,
        log_level="info",
        access_log=False,
        log_config=None,
    )

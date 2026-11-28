"""Health probe, system control, and WebSocket job event endpoints."""

from __future__ import annotations

import asyncio
import logging
import os
import queue
import sys
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.core.config import get_settings
from app.core.logger import (
    emit_system_log,
    get_logs_root,
    get_recent_events,
    register_listener,
    unregister_listener,
)
from app.db.database import check_db_health

logger = logging.getLogger(__name__)
router = APIRouter(tags=["system"])
ws_router = APIRouter(tags=["websocket"])

_shutdown_hooks: list[Callable[[], Any]] = []


def register_shutdown_hook(fn: Callable[[], Any]) -> None:
    """Register an async or sync hook invoked on POST /api/system/shutdown."""
    if fn not in _shutdown_hooks:
        _shutdown_hooks.append(fn)


def _utc_z_now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


@router.get("/health")
def health_check() -> dict:
    """Public bridge health probe used by Electron main process and tests."""
    active = get_settings()
    return {
        "status": "ok",
        "app_name": active.app_name,
        "version": active.app_version,
        "db_ok": check_db_health(),
        "timestamp": _utc_z_now(),
    }


@router.post("/api/system/shutdown")
async def trigger_system_shutdown() -> dict:
    """Run registered shutdown hooks gracefully before Electron process-tree teardown."""
    emit_system_log("Shutdown requested via /api/system/shutdown", level="INFO")
    for hook in tuple(_shutdown_hooks):
        try:
            res = hook()
            if asyncio.iscoroutine(res):
                await res
        except Exception as exc:
            logger.warning("Shutdown hook error: %s", exc)
    return {"status": "shutting_down"}


@router.post("/api/system/open-logs")
def open_logs_folder() -> dict:
    """Ensure the root logs directory exists and open it in OS Explorer."""
    logs_root = get_logs_root()
    logs_root.mkdir(parents=True, exist_ok=True)
    if (
        sys.platform == "win32"
        and hasattr(os, "startfile")
        and not os.environ.get("PYTEST_CURRENT_TEST")
    ):
        try:
            os.startfile(str(logs_root))
        except OSError as exc:
            logger.warning("Failed to open logs folder via os.startfile: %s", exc)
    return {"status": "ok", "path": str(logs_root)}


@ws_router.websocket("/ws/jobs")
async def jobs_websocket(websocket: WebSocket) -> None:
    """Stream structured job progress, item transitions, and redacted logs."""
    await websocket.accept()
    listener_q = register_listener("jobs")
    try:
        await websocket.send_json(
            {
                "type": "connected",
                "recent_events": get_recent_events("jobs"),
            }
        )

        async def _pump_outbound() -> None:
            while True:
                try:
                    event = listener_q.get_nowait()
                except queue.Empty:
                    await asyncio.sleep(0.05)
                    continue
                await websocket.send_json(event)

        async def _pump_inbound() -> None:
            while True:
                msg = await websocket.receive_text()
                if msg.strip().lower() == "ping":
                    await websocket.send_json({"type": "pong"})

        outbound_task = asyncio.create_task(_pump_outbound())
        inbound_task = asyncio.create_task(_pump_inbound())
        try:
            done, pending = await asyncio.wait(
                {outbound_task, inbound_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in done:
                exc = task.exception()
                if exc is not None and not isinstance(exc, WebSocketDisconnect):
                    raise exc
        finally:
            for task in (outbound_task, inbound_task):
                if not task.done():
                    task.cancel()
    except WebSocketDisconnect:
        pass
    finally:
        unregister_listener("jobs", listener_q)

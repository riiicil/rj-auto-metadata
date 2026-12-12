"""Health probe, system control, and WebSocket job event endpoints."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import queue
import sys
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Response, WebSocket, WebSocketDisconnect
from sqlmodel import Session

from app.core.config import get_settings
from app.core.logger import (
    emit_system_log,
    get_logs_root,
    get_recent_events,
    register_listener,
    unregister_listener,
)
from app.core.security import is_safe_storage_configured
from app.db.database import check_db_health, get_engine
from app.db.models import Job
from app.services.queue_service import get_queue_service

logger = logging.getLogger(__name__)
router = APIRouter(tags=["system"])
ws_router = APIRouter(tags=["websocket"])

_shutdown_hooks: list[Callable[[], Any]] = []
_server_exit_callback: Callable[[], None] | None = None
_server_exit_delay_seconds: float = 0.01
_active_websockets: set[WebSocket] = set()


def register_shutdown_hook(fn: Callable[[], Any]) -> None:
    """Register an async or sync hook invoked on POST /api/system/shutdown."""
    if fn not in _shutdown_hooks:
        _shutdown_hooks.append(fn)


def register_server_exit_callback(fn: Callable[[], None] | None) -> None:
    """Register or clear the callback that signals Uvicorn server exit on shutdown."""
    global _server_exit_callback
    _server_exit_callback = fn


def _should_trigger_server_exit() -> bool:
    return not bool(os.environ.get("PYTEST_CURRENT_TEST"))


def _invoke_server_exit() -> None:
    if _server_exit_callback is None:
        return
    try:
        _server_exit_callback()
    except Exception as exc:
        logger.warning("Server exit callback error: %s", exc)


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
        "safe_storage_ok": is_safe_storage_configured(),
        "timestamp": _utc_z_now(),
    }


@router.post("/api/system/shutdown")
async def trigger_system_shutdown(response: Response) -> dict:
    """Run registered shutdown hooks gracefully and schedule clean server exit."""
    emit_system_log("Shutdown requested via /api/system/shutdown", level="INFO")
    for hook in tuple(_shutdown_hooks):
        try:
            res = hook()
            if asyncio.iscoroutine(res):
                await res
        except Exception as exc:
            logger.warning("Shutdown hook error: %s", exc)
    for ws in tuple(_active_websockets):
        with contextlib.suppress(Exception):
            await ws.close(code=1001, reason="Server shutting down")
    response.headers["Connection"] = "close"
    if _server_exit_callback is not None and _should_trigger_server_exit():
        loop = asyncio.get_running_loop()
        loop.call_later(_server_exit_delay_seconds, _invoke_server_exit)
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


def _resolve_job_uid(job_id: int | None) -> str | None:
    if job_id is None:
        return None
    try:
        with Session(get_engine()) as session:
            job = session.get(Job, job_id)
            return job.job_uid if job is not None else None
    except Exception:
        return None


def _event_matches_job(
    event: dict[str, Any],
    *,
    job_id_filter: int | None,
    job_uid_filter: str | None,
) -> bool:
    if job_id_filter is None:
        return True
    evt_job_id = event.get("job_id")
    evt_job_uid = event.get("job_uid")
    if evt_job_id == job_id_filter or str(evt_job_id) == str(job_id_filter):
        return True
    return bool(
        job_uid_filter is not None
        and (evt_job_uid == job_uid_filter or evt_job_id == job_uid_filter)
    )


async def _stream_jobs_websocket(
    websocket: WebSocket,
    *,
    job_id_filter: int | None = None,
) -> None:
    await websocket.accept()
    _active_websockets.add(websocket)
    if job_id_filter is None:
        raw_qid = websocket.query_params.get("job_id")
        if raw_qid and raw_qid.isdigit():
            job_id_filter = int(raw_qid)

    job_uid_filter = _resolve_job_uid(job_id_filter)
    listener_q = register_listener("jobs")
    try:
        recent = [
            evt
            for evt in get_recent_events("jobs")
            if _event_matches_job(
                evt,
                job_id_filter=job_id_filter,
                job_uid_filter=job_uid_filter,
            )
        ]
        await websocket.send_json(
            {
                "type": "connected",
                "job_id": job_id_filter,
                "active_job_id": get_queue_service().active_job_id,
                "recent_events": recent,
            }
        )

        async def _pump_outbound() -> None:
            nonlocal job_uid_filter
            while True:
                try:
                    event = listener_q.get_nowait()
                except queue.Empty:
                    await asyncio.sleep(0.05)
                    continue
                if job_id_filter is not None and job_uid_filter is None:
                    job_uid_filter = _resolve_job_uid(job_id_filter)
                if _event_matches_job(
                    event,
                    job_id_filter=job_id_filter,
                    job_uid_filter=job_uid_filter,
                ):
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
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            for task in done:
                exc = task.exception()
                if exc is not None and not isinstance(exc, WebSocketDisconnect):
                    raise exc
        finally:
            remaining = [t for t in (outbound_task, inbound_task) if not t.done()]
            for task in remaining:
                task.cancel()
            if remaining:
                await asyncio.gather(*remaining, return_exceptions=True)
    except WebSocketDisconnect:
        pass
    finally:
        _active_websockets.discard(websocket)
        unregister_listener("jobs", listener_q)


@ws_router.websocket("/ws/jobs")
async def jobs_websocket(websocket: WebSocket) -> None:
    """Stream structured job progress, item transitions, and redacted logs."""
    await _stream_jobs_websocket(websocket)


@ws_router.websocket("/ws/jobs/{job_id}")
async def job_scoped_websocket(websocket: WebSocket, job_id: int) -> None:
    """Stream structured progress, item transitions, and redacted logs for a single job."""
    await _stream_jobs_websocket(websocket, job_id_filter=job_id)

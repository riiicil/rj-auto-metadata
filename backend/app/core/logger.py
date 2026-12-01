"""Date-foldered job/system logger with secret redaction and WebSocket fan-out."""

from __future__ import annotations

import contextlib
import os
import queue
import re
import threading
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import Any

from app.core.config import get_settings
from app.core.security import redact_secrets

_listeners: dict[str, list[queue.Queue]] = {}
_listeners_lock = threading.Lock()

_job_log_paths: dict[str, Path] = {}
_file_lock = threading.Lock()

_RECENT_EVENTS: dict[str, deque[dict[str, Any]]] = {}
_RECENT_EVENTS_LIMIT = 100

_NON_SLUG_RE = re.compile(r"[^a-z0-9]+")


def get_logs_root() -> Path:
    """Return the root logs directory."""
    return get_settings().logs_dir


def get_date_log_dir(dt: datetime | None = None) -> Path:
    """Return and create the YYYY-MM-DD directory under the logs root."""
    target_dt = dt or datetime.now()
    date_dir = get_logs_root() / target_dt.strftime("%Y-%m-%d")
    os.makedirs(date_dir, exist_ok=True)
    return date_dir


def slugify_label(label: str | None, max_length: int = 40) -> str:
    """Convert an arbitrary label into a filesystem-safe lowercase slug."""
    if not label:
        return "job"
    slug = _NON_SLUG_RE.sub("_", str(label).lower()).strip("_")
    if len(slug) > max_length:
        slug = slug[:max_length].rstrip("_")
    return slug or "job"


def _short_job_id(job_id: str) -> str:
    cleaned = "".join(ch for ch in str(job_id) if ch.isalnum() or ch in "-_")
    return cleaned[:8] or "unknown"


def clear_job_log_cache(job_id: str | None = None) -> None:
    """Clear cached log path mappings (intended for test isolation)."""
    with _file_lock:
        if job_id is None:
            _job_log_paths.clear()
        else:
            _job_log_paths.pop(job_id, None)


def clear_event_history(channel: str | None = None) -> None:
    """Clear recent WebSocket event ring buffers (intended for test isolation)."""
    with _listeners_lock:
        if channel is None:
            _RECENT_EVENTS.clear()
        else:
            _RECENT_EVENTS.pop(channel, None)


def _is_path_under_root(candidate: Path, root: Path) -> bool:
    try:
        return candidate.resolve().is_relative_to(root.resolve())
    except (OSError, ValueError):
        return False


def get_system_log_path(dt: datetime | None = None) -> Path:
    """Return the path to the date-foldered system.log file."""
    return get_date_log_dir(dt) / "system.log"


def get_debug_log_path(dt: datetime | None = None) -> Path:
    """Return the path to the date-foldered app_debug.log file."""
    return get_date_log_dir(dt) / "app_debug.log"


def get_job_log_path(
    job_id: str,
    label: str | None = None,
    dt: datetime | None = None,
) -> Path:
    """Return the path to a job's date-foldered log file (logs/YYYY-MM-DD/<slug>_<short_id>.log)."""
    short_id = _short_job_id(job_id)
    slug = slugify_label(label)
    logs_root = get_logs_root()

    with _file_lock:
        cached = _job_log_paths.get(job_id)
        if cached is not None and _is_path_under_root(cached, logs_root):
            os.makedirs(cached.parent, exist_ok=True)
            if label and cached.name.startswith("job_") and slug != "job":
                target = cached.parent / f"{slug}_{short_id}.log"
                if cached.exists() and not target.exists():
                    try:
                        cached.replace(target)
                    except OSError:
                        return cached
                _job_log_paths[job_id] = target
                return target
            return cached

        date_dir = get_date_log_dir(dt)
        resolved = date_dir / f"{slug}_{short_id}.log"
        _job_log_paths[job_id] = resolved
        return resolved


def _format_local_timestamp(dt: datetime | None = None) -> str:
    target = dt.astimezone() if dt is not None else datetime.now().astimezone()
    return target.strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def emit_system_log(message: str, level: str = "INFO", *, dt: datetime | None = None) -> Path:
    """Append a secret-redacted diagnostic line to logs/YYYY-MM-DD/system.log."""
    timestamp = _format_local_timestamp(dt)
    clean_msg = redact_secrets(message)
    formatted = f"[{timestamp}] [{level}] {clean_msg}"
    sys_log = get_system_log_path(dt)
    try:
        with _file_lock, open(sys_log, "a", encoding="utf-8") as fh:
            fh.write(formatted + "\n")
    except OSError as exc:
        print(f"Failed to write system log: {redact_secrets(exc)}")
    return sys_log


def emit_raw_debug_log(
    source: str,
    message: str,
    *,
    level: str = "INFO",
    dt: datetime | None = None,
) -> Path:
    """Append secret-redacted debug lines to logs/YYYY-MM-DD/app_debug.log."""
    debug_log = get_debug_log_path(dt)
    clean_source = str(source or "backend").strip() or "backend"
    clean_msg = redact_secrets(message)
    raw_lines = clean_msg.splitlines() or [clean_msg]
    timestamp = _format_local_timestamp(dt)
    formatted_block = "".join(
        f"[{timestamp}] [{level}] [{clean_source}] {ln}\n"
        for ln in raw_lines
        if ln != ""
    )
    if not formatted_block:
        formatted_block = f"[{timestamp}] [{level}] [{clean_source}] \n"
    try:
        with _file_lock, open(debug_log, "a", encoding="utf-8") as fh:
            fh.write(formatted_block)
    except OSError as exc:
        print(f"Failed to write debug log: {redact_secrets(exc)}")
    return debug_log


def register_listener(channel: str = "jobs") -> queue.Queue:
    """Register a WebSocket subscriber queue for a channel."""
    q: queue.Queue = queue.Queue()
    with _listeners_lock:
        _listeners.setdefault(channel, []).append(q)
    return q


def unregister_listener(channel: str, q: queue.Queue) -> None:
    """Unregister a WebSocket subscriber queue."""
    with _listeners_lock:
        listeners = _listeners.get(channel)
        if not listeners:
            return
        if q in listeners:
            listeners.remove(q)
        if not listeners:
            del _listeners[channel]


def get_recent_events(channel: str = "jobs", limit: int = 50) -> list[dict[str, Any]]:
    """Return recent structured events emitted on the given WebSocket channel."""
    with _listeners_lock:
        buf = list(_RECENT_EVENTS.get(channel, ()))
    if limit <= 0:
        return []
    return buf[-limit:]


def _redact_payload(obj: Any) -> Any:
    if isinstance(obj, str):
        return redact_secrets(obj)
    if isinstance(obj, dict):
        return {k: _redact_payload(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_redact_payload(item) for item in obj]
    return obj


def emit_log(
    job_id: str,
    message: str,
    level: str = "INFO",
    *,
    label: str | None = None,
    dt: datetime | None = None,
    db_job_id: int | None = None,
) -> Path:
    """Write a secret-redacted log line to logs/YYYY-MM-DD/<slug>_<short_id>.log and broadcast."""
    timestamp = _format_local_timestamp(dt)
    clean_msg = redact_secrets(message)
    formatted_msg = f"[{timestamp}] [{level}] {clean_msg}"

    log_file = get_job_log_path(job_id, label=label, dt=dt)
    try:
        with _file_lock, open(log_file, "a", encoding="utf-8") as fh:
            fh.write(formatted_msg + "\n")
    except OSError as exc:
        print(f"Failed to write log for job {job_id}: {redact_secrets(exc)}")

    emit_job_event(
        "jobs",
        {
            "type": "log",
            "job_id": job_id,
            "db_job_id": db_job_id,
            "level": level,
            "timestamp": timestamp,
            "message": clean_msg,
        },
    )
    return log_file


def emit_job_event(channel: str, payload: dict[str, Any]) -> None:
    """Broadcast a structured event dictionary to active listeners and ring buffer."""
    event_payload = _redact_payload(dict(payload))
    with _listeners_lock:
        buf = _RECENT_EVENTS.setdefault(channel, deque(maxlen=_RECENT_EVENTS_LIMIT))
        buf.append(event_payload)
        subscribers = list(_listeners.get(channel, ()))

    for q in subscribers:
        with contextlib.suppress(queue.Full):
            q.put_nowait(event_payload)

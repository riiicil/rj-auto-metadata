"""RJ Auto Metadata FastAPI Application Entry Point."""

from __future__ import annotations

import logging
import sys
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import exports, folders, health, jobs, logs, providers, system
from app.api import settings as settings_router
from app.core.config import ensure_app_dirs, get_settings, migrate_legacy_tools_dir
from app.core.logger import emit_raw_debug_log, emit_system_log, flush_db_log_queue
from app.core.security import BridgeAuthMiddleware
from app.db.database import init_db, reset_engine
from app.services.media_prep_service import cleanup_stale_temp_dirs
from app.services.queue_service import get_queue_service


class _RawDebugLogHandler(logging.Handler):
    """Mirror Python stdlib logs (secret-redacted) into daily app_debug.log."""

    def emit(self, record: logging.LogRecord) -> None:
        try:
            msg = self.format(record)
            emit_raw_debug_log(f"python:{record.name}", msg, level=record.levelname)
        except (OSError, ValueError):
            self.handleError(record)


if not logging.getLogger().handlers:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=[logging.StreamHandler(sys.stdout)],
    )

_root_logger = logging.getLogger()
if not any(isinstance(h, _RawDebugLogHandler) for h in _root_logger.handlers):
    _raw_handler = _RawDebugLogHandler()
    _raw_handler.setLevel(logging.INFO)
    _raw_handler.setFormatter(logging.Formatter("%(message)s"))
    _root_logger.addHandler(_raw_handler)

logger = logging.getLogger("rjautometadata")


async def _shutdown_runtime() -> None:
    await get_queue_service().shutdown()
    flush_db_log_queue()
    reset_engine()
    logger.info("Runtime shutdown hook executed")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Ensure runtime folders exist, initialize SQLite WAL DB, and emit lifecycle logs."""
    active = get_settings()
    ensure_app_dirs()
    migrate_legacy_tools_dir()
    cleaned_temp = cleanup_stale_temp_dirs()
    recovery = init_db()
    health.register_shutdown_hook(_shutdown_runtime)
    emit_system_log(
        (
            f"RJ Auto Metadata backend started (v{active.app_version}) "
            f"data_dir={active.app_data_dir} cleaned_temp={cleaned_temp} recovered={recovery}"
        ),
        level="INFO",
    )
    logger.info("RJ Auto Metadata backend started (v%s)", active.app_version)
    yield
    await _shutdown_runtime()
    emit_system_log("RJ Auto Metadata backend shutting down", level="INFO")
    logger.info("RJ Auto Metadata backend shutting down")


settings = get_settings()

app = FastAPI(
    title="RJ Auto Metadata API",
    description="Local-first AI microstock metadata generator, ExifTool embedder, and CSV exporter API",
    version=settings.app_version,
    lifespan=lifespan,
    docs_url="/docs" if settings.debug else None,
    redoc_url="/redoc" if settings.debug else None,
    openapi_url="/openapi.json" if settings.debug else None,
)

# Inner middleware: enforce X-Bridge-Token on all /api/* and /ws/* routes
app.add_middleware(BridgeAuthMiddleware)

# Outer middleware: restrict origins to Electron protocol and local bridge dev ports (exclude "null")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "app://rjam",
        "app://.",
    ],
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost):(876[5-9]|87[7-8]\d|8790|5173)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Total-Count", "X-Error-Code"],
)

app.include_router(health.router)
app.include_router(settings_router.router)
app.include_router(providers.router)
app.include_router(system.router)
app.include_router(folders.router)
app.include_router(jobs.router)
app.include_router(jobs.assets_router)
app.include_router(logs.router)
app.include_router(exports.router)
app.include_router(health.ws_router)


@app.get("/")
def root() -> dict:
    active = get_settings()
    return {
        "app": active.app_name,
        "version": active.app_version,
        "status": "running",
    }

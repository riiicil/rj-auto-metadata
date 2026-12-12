"""Persistent disk-cached JPEG thumbnail generator for staged and processed media assets."""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import os
import shutil
import threading
import time
import uuid
from pathlib import Path
from weakref import WeakKeyDictionary

from PIL import Image

from app.core.config import get_settings
from app.services.dependency_service import get_tool_path
from app.services.media_prep_service import (
    MediaPrepError,
    _run_bounded_subprocess,
    _save_pil_for_vision,
    classify_media_type,
    extract_video_frames,
    prepare_image_for_vision,
    rasterize_eps_ai_to_thumbnail_jpg,
    rasterize_svg_to_vision_jpg,
)

CANONICAL_THUMB_SIZE_PX = 560
DEFAULT_THUMB_SIZE_PX = CANONICAL_THUMB_SIZE_PX
MIN_THUMB_SIZE_PX = 96
MAX_THUMB_SIZE_PX = 640
THUMB_JPEG_QUALITY = 80
VIDEO_THUMB_CONCURRENCY = 4
THUMB_CACHE_MAX_FILES = 1500
THUMB_CACHE_MAX_BYTES = 150 * 1024 * 1024
THUMB_EVICTION_MIN_INTERVAL_SECONDS = 30.0
THUMB_EVICTION_WRITE_THRESHOLD = 25

_EVICTION_LOCK = threading.Lock()
_eviction_writes_since_last = 0
_last_eviction_monotonic = 0.0
_eviction_running = False

_VIDEO_THUMB_SEMAPHORES: WeakKeyDictionary[
    asyncio.AbstractEventLoop, asyncio.Semaphore
] = WeakKeyDictionary()


def get_video_thumbnail_semaphore(limit: int = VIDEO_THUMB_CONCURRENCY) -> asyncio.Semaphore:
    """Return an event-loop-scoped semaphore capping concurrent FFmpeg video thumbnails."""
    loop = asyncio.get_running_loop()
    sem = _VIDEO_THUMB_SEMAPHORES.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(max(1, int(limit)))
        _VIDEO_THUMB_SEMAPHORES[loop] = sem
    return sem


def build_ffmpeg_thumbnail_args(
    ffmpeg_exe: str,
    video_path: Path | str,
    dest_jpg: Path | str,
    max_edge_px: int,
    *,
    seek_seconds: float = 0.5,
) -> list[str]:
    """Build single-pass FFmpeg direct-to-JPEG video thumbnail extraction arguments."""
    safe_size = _clamp_thumb_size(max_edge_px)
    return [
        ffmpeg_exe,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "2",
        "-ss",
        f"{max(0.0, float(seek_seconds)):.3f}",
        "-i",
        str(Path(video_path).resolve()),
        "-frames:v",
        "1",
        "-vf",
        f"scale='min({safe_size},iw)':'min({safe_size},ih)':force_original_aspect_ratio=decrease",
        "-q:v",
        "5",
        "-y",
        str(Path(dest_jpg)),
    ]


class ThumbnailError(RuntimeError):
    """Structured error raised when a media thumbnail cannot be generated."""

    def __init__(self, message: str, *, code: str = "THUMBNAIL_FAILED", status_code: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


def _clamp_thumb_size(max_size: int) -> int:
    try:
        parsed = int(max_size)
    except (TypeError, ValueError):
        parsed = DEFAULT_THUMB_SIZE_PX
    return max(MIN_THUMB_SIZE_PX, min(MAX_THUMB_SIZE_PX, parsed))


def _build_canonical_cache_key(resolved: Path, stat_result: os.stat_result) -> str:
    payload = (
        f"{resolved}|{stat_result.st_mtime_ns}|{stat_result.st_size}|v2|{CANONICAL_THUMB_SIZE_PX}"
    )
    return hashlib.sha256(payload.encode("utf-8", errors="replace")).hexdigest()


def _thumbs_cache_dir() -> Path:
    cache_dir = (get_settings().cache_dir / "thumbs").resolve()
    cache_dir.mkdir(parents=True, exist_ok=True)
    return cache_dir


def reset_thumbnail_eviction_state() -> None:
    """Reset thumbnail cache eviction throttle state (for tests and factory reset)."""
    global _eviction_writes_since_last, _last_eviction_monotonic, _eviction_running
    with _EVICTION_LOCK:
        _eviction_writes_since_last = 0
        _last_eviction_monotonic = 0.0
        _eviction_running = False


def _should_run_throttled_eviction(now: float | None = None) -> bool:
    global _eviction_writes_since_last, _eviction_running
    current = time.monotonic() if now is None else float(now)
    with _EVICTION_LOCK:
        _eviction_writes_since_last += 1
        if _eviction_running:
            return False
        due_by_count = _eviction_writes_since_last >= THUMB_EVICTION_WRITE_THRESHOLD
        due_by_time = (
            _last_eviction_monotonic <= 0.0
            or (current - _last_eviction_monotonic) >= THUMB_EVICTION_MIN_INTERVAL_SECONDS
        )
        if not (due_by_count or due_by_time):
            return False
        _eviction_running = True
        return True


def _run_throttled_eviction(cache_dir: Path) -> int:
    global _eviction_writes_since_last, _last_eviction_monotonic, _eviction_running
    try:
        return evict_thumbnail_cache_if_needed(cache_dir)
    finally:
        with _EVICTION_LOCK:
            _eviction_writes_since_last = 0
            _last_eviction_monotonic = time.monotonic()
            _eviction_running = False


def evict_thumbnail_cache_if_needed(
    cache_dir: Path | None = None,
    *,
    max_files: int = THUMB_CACHE_MAX_FILES,
    max_bytes: int = THUMB_CACHE_MAX_BYTES,
) -> int:
    """Evict oldest-touched thumbnail JPEGs when cache size or file count exceeds bounds."""
    target_dir = cache_dir or _thumbs_cache_dir()
    if not target_dir.is_dir():
        return 0
    file_cap = max(1, int(max_files))
    byte_cap = max(1024, int(max_bytes))

    entries: list[tuple[int, int, Path]] = []
    total_bytes = 0
    for item in target_dir.iterdir():
        if not item.is_file() or item.suffix.lower() != ".jpg" or item.name.startswith("."):
            continue
        try:
            st = item.stat()
        except OSError:
            continue
        entries.append((st.st_mtime_ns, st.st_size, item))
        total_bytes += st.st_size

    if len(entries) <= file_cap and total_bytes <= byte_cap:
        return 0

    entries.sort(key=lambda rec: rec[0])
    total_files = len(entries)
    evicted = 0
    for _mtime_ns, size_bytes, path in entries:
        if total_files <= file_cap and total_bytes <= byte_cap:
            break
        try:
            path.unlink(missing_ok=True)
            total_files -= 1
            total_bytes = max(0, total_bytes - size_bytes)
            evicted += 1
        except OSError:
            continue
    return evicted


def seed_thumbnail_from_preview(
    media_path: Path | str,
    preview_jpg_path: Path | str,
) -> Path | None:
    """Seed canonical 560px disk thumbnail cache for ``media_path`` from an existing JPEG preview."""
    src = Path(media_path)
    preview = Path(preview_jpg_path)
    if not src.is_file() or not preview.is_file():
        return None
    if classify_media_type(src) == "unsupported":
        return None

    try:
        resolved = src.resolve()
        st = resolved.stat()
    except OSError:
        return None

    cache_dir = _thumbs_cache_dir()
    cache_path = cache_dir / f"{_build_canonical_cache_key(resolved, st)}.jpg"
    if cache_path.is_file() and cache_path.stat().st_size > 0:
        with contextlib.suppress(OSError):
            os.utime(cache_path, None)
        return cache_path

    tmp_path = cache_dir / f".seed_{uuid.uuid4().hex[:10]}.tmp.jpg"
    try:
        with Image.open(preview) as img:
            if max(img.size) <= CANONICAL_THUMB_SIZE_PX and img.mode == "RGB" and img.format == "JPEG":
                shutil.copy2(preview, tmp_path)
            else:
                _save_pil_for_vision(
                    img,
                    tmp_path,
                    max_edge_px=CANONICAL_THUMB_SIZE_PX,
                    jpeg_quality=THUMB_JPEG_QUALITY,
                )
        if not tmp_path.is_file() or tmp_path.stat().st_size == 0:
            tmp_path.unlink(missing_ok=True)
            return None
        os.replace(tmp_path, cache_path)
        if _should_run_throttled_eviction():
            _run_throttled_eviction(cache_dir)
        return cache_path
    except (OSError, ValueError, Image.DecompressionBombError):
        tmp_path.unlink(missing_ok=True)
        return None


async def get_or_create_thumbnail(
    source_path: Path | str,
    *,
    max_size: int = DEFAULT_THUMB_SIZE_PX,
    ghostscript_path: str | None = None,
    ffmpeg_path: str | None = None,
    ffprobe_path: str | None = None,
) -> Path:
    """Return path to the canonical 560px cached JPEG thumbnail for an image, vector, or video."""
    _ = _clamp_thumb_size(max_size)
    src = Path(source_path)
    if not src.is_file():
        raise ThumbnailError(
            f"Media file not found: {src}",
            code="THUMBNAIL_SOURCE_NOT_FOUND",
            status_code=404,
        )

    media_type = classify_media_type(src)
    if media_type == "unsupported":
        raise ThumbnailError(
            f"Unsupported media format for thumbnail: {src.suffix or 'unknown'}",
            code="THUMBNAIL_UNSUPPORTED",
            status_code=422,
        )

    resolved = src.resolve()
    try:
        st = resolved.stat()
    except OSError as exc:
        raise ThumbnailError(
            f"Unable to stat media file '{src.name}': {exc}",
            code="THUMBNAIL_STAT_FAILED",
            status_code=404,
        ) from exc

    cache_dir = _thumbs_cache_dir()
    cache_key = _build_canonical_cache_key(resolved, st)
    cache_path = cache_dir / f"{cache_key}.jpg"
    if cache_path.is_file() and cache_path.stat().st_size > 0:
        with contextlib.suppress(OSError):
            os.utime(cache_path, None)
        return cache_path

    canonical_edge = CANONICAL_THUMB_SIZE_PX
    work_dir = cache_dir / f".work_{uuid.uuid4().hex[:10]}"
    work_dir.mkdir(parents=True, exist_ok=True)
    tmp_out = work_dir / "thumb.jpg"

    try:
        ext = resolved.suffix.lower()
        if media_type == "image":
            await asyncio.to_thread(
                prepare_image_for_vision,
                resolved,
                tmp_out,
                max_edge_px=canonical_edge,
                jpeg_quality=THUMB_JPEG_QUALITY,
            )
        elif ext == ".svg":
            await asyncio.to_thread(
                rasterize_svg_to_vision_jpg,
                resolved,
                tmp_out,
                max_edge_px=canonical_edge,
                jpeg_quality=THUMB_JPEG_QUALITY,
            )
        elif ext in (".eps", ".ai"):
            await rasterize_eps_ai_to_thumbnail_jpg(
                resolved,
                tmp_out,
                work_dir=work_dir,
                max_edge_px=canonical_edge,
                jpeg_quality=THUMB_JPEG_QUALITY,
                ghostscript_path=ghostscript_path,
                timeout_seconds=20.0,
            )
        elif media_type == "video":
            async with get_video_thumbnail_semaphore():
                resolved_ffmpeg = (ffmpeg_path or get_tool_path("ffmpeg") or "").strip()
                is_gif = ext == ".gif"
                extracted_via_fast_ffmpeg = False
                last_stderr = ""
                if resolved_ffmpeg:
                    for seek_sec in (0.5, 0.0):
                        cmd = build_ffmpeg_thumbnail_args(
                            resolved_ffmpeg,
                            resolved,
                            tmp_out,
                            canonical_edge,
                            seek_seconds=seek_sec,
                        )
                        rc, _stdout, stderr = await _run_bounded_subprocess(
                            cmd,
                            timeout_seconds=20.0,
                            cancel_event=None,
                            timeout_code="VIDEO_EXTRACT_TIMEOUT",
                            error_code="VIDEO_EXTRACT_FAILED",
                            label=f"FFmpeg Thumbnail ({src.name})",
                        )
                        if rc == 0 and tmp_out.is_file() and tmp_out.stat().st_size > 0:
                            extracted_via_fast_ffmpeg = True
                            break
                        last_stderr = stderr.decode("utf-8", errors="replace").strip()[:300]
                        tmp_out.unlink(missing_ok=True)
                    if not extracted_via_fast_ffmpeg and not is_gif:
                        raise ThumbnailError(
                            f"Video thumbnail extraction failed for '{src.name}': {last_stderr or 'empty output'}",
                            code="VIDEO_THUMBNAIL_EMPTY",
                            status_code=422,
                        )
                if not extracted_via_fast_ffmpeg:
                    frames = await extract_video_frames(
                        resolved,
                        work_dir,
                        num_frames=1,
                        max_edge_px=canonical_edge,
                        jpeg_quality=THUMB_JPEG_QUALITY,
                        ffmpeg_path=None if is_gif else ffmpeg_path,
                        ffprobe_path=ffprobe_path,
                        timeout_seconds=20.0,
                    )
                    if not frames or not frames[0].is_file():
                        raise ThumbnailError(
                            f"Video frame extraction yielded no thumbnail for '{src.name}'.",
                            code="VIDEO_THUMBNAIL_EMPTY",
                            status_code=422,
                        )
                    os.replace(frames[0], tmp_out)
        else:
            raise ThumbnailError(
                f"Unsupported media format for thumbnail: {ext}",
                code="THUMBNAIL_UNSUPPORTED",
                status_code=422,
            )

        if not tmp_out.is_file() or tmp_out.stat().st_size == 0:
            raise ThumbnailError(
                f"Failed to produce thumbnail image for '{src.name}'.",
                code="THUMBNAIL_EMPTY",
                status_code=422,
            )
        os.replace(tmp_out, cache_path)
        if _should_run_throttled_eviction():
            await asyncio.to_thread(_run_throttled_eviction, cache_dir)
        return cache_path
    except ThumbnailError:
        raise
    except MediaPrepError as exc:
        status = 503 if exc.code in ("GHOSTSCRIPT_NOT_FOUND", "VIDEO_BACKEND_MISSING") else 422
        raise ThumbnailError(str(exc), code=exc.code, status_code=status) from exc
    except Image.DecompressionBombError as exc:
        raise ThumbnailError(
            f"Image '{src.name}' exceeds Pillow's safe pixel limit: {exc}",
            code="IMAGE_TOO_LARGE",
            status_code=422,
        ) from exc
    except OSError as exc:
        raise ThumbnailError(
            f"Thumbnail write failed for '{src.name}': {exc}",
            code="THUMBNAIL_IO_FAILED",
            status_code=500,
        ) from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

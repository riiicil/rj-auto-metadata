"""Disk-cached JPEG thumbnail generator for staged and processed media assets."""

from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
import uuid
from pathlib import Path
from weakref import WeakKeyDictionary

from app.core.config import get_settings
from app.services.dependency_service import get_tool_path
from app.services.media_prep_service import (
    MediaPrepError,
    _run_bounded_subprocess,
    classify_media_type,
    extract_video_frames,
    prepare_image_for_vision,
    rasterize_eps_ai_to_vision_jpg,
    rasterize_svg_to_vision_jpg,
)

DEFAULT_THUMB_SIZE_PX = 320
MIN_THUMB_SIZE_PX = 96
MAX_THUMB_SIZE_PX = 640
THUMB_JPEG_QUALITY = 80
VIDEO_THUMB_CONCURRENCY = 4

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
        f"scale={safe_size}:-2",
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


def _build_cache_key(resolved: Path, stat_result: os.stat_result, safe_size: int) -> str:
    payload = f"{resolved}|{stat_result.st_mtime_ns}|{stat_result.st_size}|{safe_size}"
    return hashlib.sha256(payload.encode("utf-8", errors="replace")).hexdigest()


def _thumbs_cache_dir() -> Path:
    cache_dir = (get_settings().temp_dir / "thumbs").resolve()
    cache_dir.mkdir(parents=True, exist_ok=True)
    return cache_dir


async def get_or_create_thumbnail(
    source_path: Path | str,
    *,
    max_size: int = DEFAULT_THUMB_SIZE_PX,
    ghostscript_path: str | None = None,
    ffmpeg_path: str | None = None,
    ffprobe_path: str | None = None,
) -> Path:
    """Return path to a cached JPEG thumbnail for an image, vector, or video file."""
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

    safe_size = _clamp_thumb_size(max_size)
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
    cache_key = _build_cache_key(resolved, st, safe_size)
    cache_path = cache_dir / f"{cache_key}.jpg"
    if cache_path.is_file() and cache_path.stat().st_size > 0:
        return cache_path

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
                max_edge_px=safe_size,
                jpeg_quality=THUMB_JPEG_QUALITY,
            )
        elif ext == ".svg":
            await asyncio.to_thread(
                rasterize_svg_to_vision_jpg,
                resolved,
                tmp_out,
                max_edge_px=safe_size,
                jpeg_quality=THUMB_JPEG_QUALITY,
            )
        elif ext in (".eps", ".ai"):
            await rasterize_eps_ai_to_vision_jpg(
                resolved,
                tmp_out,
                work_dir=work_dir,
                max_edge_px=safe_size,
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
                            safe_size,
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
                        max_edge_px=safe_size,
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
        return cache_path
    except ThumbnailError:
        raise
    except MediaPrepError as exc:
        status = 503 if exc.code in ("GHOSTSCRIPT_NOT_FOUND", "VIDEO_BACKEND_MISSING") else 422
        raise ThumbnailError(str(exc), code=exc.code, status_code=status) from exc
    except OSError as exc:
        raise ThumbnailError(
            f"Thumbnail write failed for '{src.name}': {exc}",
            code="THUMBNAIL_IO_FAILED",
            status_code=500,
        ) from exc
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

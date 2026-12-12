"""Single-pass media preparation for AI vision inference with scoped temp cleanup."""

from __future__ import annotations

import asyncio
import contextlib
import html
import io
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from weakref import WeakKeyDictionary

import resvg_py
from PIL import Image, ImageOps

from app.core.config import get_settings
from app.core.logger import slugify_label
from app.services.dependency_service import get_ffmpeg_info, get_tool_path

IMAGE_EXTENSIONS: frozenset[str] = frozenset({".jpg", ".jpeg", ".png", ".tiff", ".tif", ".psd"})
VECTOR_EXTENSIONS: frozenset[str] = frozenset({".svg", ".eps", ".ai"})
VIDEO_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".mp4",
        ".mov",
        ".mkv",
        ".avi",
        ".flv",
        ".wmv",
        ".mpeg",
        ".mpg",
        ".m2ts",
        ".asf",
        ".dv",
        ".gif",
        ".3gp",
    }
)
SUPPORTED_MEDIA_EXTENSIONS: frozenset[str] = (
    IMAGE_EXTENSIONS | VECTOR_EXTENSIONS | VIDEO_EXTENSIONS
)

DEFAULT_VISION_MAX_EDGE_PX = 1024
DEFAULT_VISION_JPEG_QUALITY = 82
DEFAULT_VIDEO_FRAME_COUNT = 3

_HEAVY_SUBPROCESS_SEMAPHORES: WeakKeyDictionary[
    asyncio.AbstractEventLoop, asyncio.Semaphore
] = WeakKeyDictionary()
_LIGHT_MEDIA_SEMAPHORES: WeakKeyDictionary[
    asyncio.AbstractEventLoop, asyncio.Semaphore
] = WeakKeyDictionary()


def compute_heavy_subprocess_limit() -> int:
    """Return adaptive heavy-subprocess cap ``max(2, min(4, cpu_count // 2))``."""
    return max(2, min(4, (os.cpu_count() or 4) // 2))


def compute_light_media_limit() -> int:
    """Return lightweight threadpool prep cap ``min(6, cpu_count)``."""
    return max(1, min(6, os.cpu_count() or 4))


def get_heavy_subprocess_semaphore() -> asyncio.Semaphore:
    """Return an event-loop-scoped semaphore protecting CPU-heavy FFmpeg/Ghostscript runs."""
    loop = asyncio.get_running_loop()
    sem = _HEAVY_SUBPROCESS_SEMAPHORES.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(compute_heavy_subprocess_limit())
        _HEAVY_SUBPROCESS_SEMAPHORES[loop] = sem
    return sem


def get_light_media_semaphore() -> asyncio.Semaphore:
    """Return an event-loop-scoped semaphore for threaded Pillow/SVG preprocessing."""
    loop = asyncio.get_running_loop()
    sem = _LIGHT_MEDIA_SEMAPHORES.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(compute_light_media_limit())
        _LIGHT_MEDIA_SEMAPHORES[loop] = sem
    return sem

_DOCTYPE_RE = re.compile(r"<!DOCTYPE[^>\[]*(?:\[[\s\S]*?\])?>", re.IGNORECASE)
_ENTITY_RE = re.compile(r"<!ENTITY[\s\S]*?>", re.IGNORECASE)
_CSS_IMPORT_RE = re.compile(r"@import\s+(?:url\([^)]*\)|[\"'][^\"']*[\"'])\s*[^;]*;?", re.IGNORECASE)
_SVG_HREF_QUOTED_RE = re.compile(
    r"(\b(?:xlink:)?href\s*=\s*)([\"'])([\s\S]*?)\2",
    re.IGNORECASE,
)
_SVG_HREF_UNQUOTED_RE = re.compile(
    r"(\b(?:xlink:)?href\s*=\s*)([^\s>\"']+)",
    re.IGNORECASE,
)
_SVG_CSS_URL_RE = re.compile(
    r"url\(\s*(?:([\"'])([\s\S]*?)\1|([^)\"'\s]+))\s*\)",
    re.IGNORECASE,
)
_SAFE_INLINE_DATA_IMAGE_RE = re.compile(
    r"^data:image/(?:png|jpeg|jpg|webp|gif)(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/=\s]+$",
    re.IGNORECASE,
)


class MediaPrepError(RuntimeError):
    """Structured error raised during image, vector, or video preprocessing."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "MEDIA_PREP_FAILED",
        is_item_fatal: bool = False,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.is_item_fatal = bool(is_item_fatal)


@dataclass(frozen=True)
class PreparedMedia:
    """Normalized vision-ready artifact paths produced for a single source asset."""

    source_path: Path
    media_type: str
    extension: str
    vision_paths: tuple[Path, ...]
    temp_dir: Path
    is_png: bool
    is_vector: bool
    is_video: bool


def classify_media_type(file_path: Path | str) -> str:
    """Return ``image``, ``vector``, ``video``, or ``unsupported`` for ``file_path``."""
    ext = Path(file_path).suffix.lower()
    if ext in IMAGE_EXTENSIONS:
        return "image"
    if ext in VECTOR_EXTENSIONS:
        return "vector"
    if ext in VIDEO_EXTENSIONS:
        return "video"
    return "unsupported"


@contextlib.contextmanager
def job_temp_dir(
    job_id: str,
    *,
    base_temp_dir: Path | None = None,
) -> Iterator[Path]:
    """Create a per-job scratch folder inside ``temp_dir`` and remove it in ``finally``."""
    root = (base_temp_dir or get_settings().temp_dir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    slug = slugify_label(job_id, max_length=32)
    run_dir = (root / f"{slug}_{uuid.uuid4().hex[:8]}").resolve()
    if not run_dir.is_relative_to(root):
        raise MediaPrepError("Invalid job temp directory path.", code="MEDIA_PREP_FAILED")
    run_dir.mkdir(parents=True, exist_ok=True)
    try:
        yield run_dir
    finally:
        shutil.rmtree(run_dir, ignore_errors=True)


def cleanup_stale_temp_dirs(base_temp_dir: Path | None = None) -> int:
    """Remove orphaned per-job scratch folders left behind by an unexpected crash."""
    root = (base_temp_dir or get_settings().temp_dir).resolve()
    if not root.is_dir():
        return 0
    removed = 0
    for entry in root.iterdir():
        try:
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
            removed += 1
        except OSError:
            continue
    return removed


async def terminate_process_tree(proc: asyncio.subprocess.Process) -> None:
    """Terminate a child subprocess and its descendants safely across platforms."""
    if proc.returncode is not None:
        return

    if os.name == "nt" and proc.pid:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            killer = await asyncio.create_subprocess_exec(
                "taskkill",
                "/PID",
                str(proc.pid),
                "/T",
                "/F",
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
                creationflags=creationflags,
            )
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(killer.wait(), timeout=5.0)
        except OSError:
            pass
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError, OSError):
                proc.kill()
    else:
        with contextlib.suppress(ProcessLookupError, OSError):
            proc.terminate()
        with contextlib.suppress(TimeoutError, ProcessLookupError, OSError):
            await asyncio.wait_for(proc.wait(), timeout=0.5)
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError, OSError):
                proc.kill()

    with contextlib.suppress(TimeoutError, ProcessLookupError, OSError):
        await asyncio.wait_for(proc.wait(), timeout=3.0)


async def _run_bounded_subprocess(
    cmd: list[str],
    *,
    timeout_seconds: float,
    cancel_event: asyncio.Event | None,
    timeout_code: str,
    error_code: str,
    label: str,
) -> tuple[int, bytes, bytes]:
    if cancel_event is not None and cancel_event.is_set():
        raise MediaPrepError(f"{label} cancelled by user.", code="MEDIA_PREP_CANCELLED")

    kwargs: dict[str, Any] = {
        "stdout": asyncio.subprocess.PIPE,
        "stderr": asyncio.subprocess.PIPE,
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    try:
        proc = await asyncio.create_subprocess_exec(*cmd, **kwargs)
    except FileNotFoundError as exc:
        raise MediaPrepError(f"Executable not found for {label}: {cmd[0]}", code=error_code) from exc
    except OSError as exc:
        raise MediaPrepError(f"Failed to start {label}: {exc}", code=error_code) from exc

    comm_task = asyncio.create_task(proc.communicate())
    cancel_task: asyncio.Task[bool] | None = (
        asyncio.create_task(cancel_event.wait()) if cancel_event is not None else None
    )

    wait_set: set[asyncio.Task[Any]] = {comm_task}
    if cancel_task is not None:
        wait_set.add(cancel_task)

    try:
        done, _pending = await asyncio.wait(
            wait_set,
            timeout=max(0.05, float(timeout_seconds)),
            return_when=asyncio.FIRST_COMPLETED,
        )

        if cancel_task is not None and cancel_task in done:
            await terminate_process_tree(proc)
            comm_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await comm_task
            raise MediaPrepError(f"{label} cancelled by user.", code="MEDIA_PREP_CANCELLED")

        if comm_task not in done:
            await terminate_process_tree(proc)
            comm_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await comm_task
            raise MediaPrepError(
                f"{label} timed out after {timeout_seconds:.1f}s.",
                code=timeout_code,
            )

        stdout_data, stderr_data = await comm_task
        return int(proc.returncode or 0), stdout_data, stderr_data
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await cancel_task


def _save_pil_for_vision(
    opened: Image.Image,
    dest_path: Path,
    *,
    max_edge_px: int = DEFAULT_VISION_MAX_EDGE_PX,
    jpeg_quality: int = DEFAULT_VISION_JPEG_QUALITY,
) -> Path:
    safe_edge = max(64, int(max_edge_px))
    safe_quality = max(1, min(95, int(jpeg_quality)))
    dest_path.parent.mkdir(parents=True, exist_ok=True)

    transposed = ImageOps.exif_transpose(opened)
    working = transposed if transposed is not None else opened

    rgb_img: Image.Image | None = None
    try:
        if working.mode in ("RGBA", "LA", "PA") or (
            working.mode == "P" and "transparency" in working.info
        ):
            rgba = working.convert("RGBA")
            try:
                canvas = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                composited = Image.alpha_composite(canvas, rgba)
                rgb_img = composited.convert("RGB")
                composited.close()
                canvas.close()
            finally:
                rgba.close()
        elif working.mode in ("I", "F") or working.mode.startswith("I;16"):
            gray = working.point(lambda px: int(px) >> 8).convert("L") if working.mode.startswith("I;16") else working.convert("L")
            try:
                rgb_img = gray.convert("RGB")
            finally:
                gray.close()
        elif working.mode != "RGB":
            rgb_img = working.convert("RGB")
        else:
            rgb_img = working.copy()

        width, height = rgb_img.size
        longest = max(width, height)
        if longest > safe_edge and longest > 0:
            scale = safe_edge / float(longest)
            new_size = (
                max(1, round(width * scale)),
                max(1, round(height * scale)),
            )
            resized = rgb_img.resize(new_size, Image.Resampling.LANCZOS)
            rgb_img.close()
            rgb_img = resized

        fd, tmp_name = tempfile.mkstemp(
            prefix=".vision_",
            suffix=".tmp.jpg",
            dir=str(dest_path.parent),
        )
        os.close(fd)
        tmp_path = Path(tmp_name)
        try:
            rgb_img.save(tmp_path, format="JPEG", quality=safe_quality, optimize=True)
            os.replace(tmp_path, dest_path)
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise
    finally:
        if rgb_img is not None:
            rgb_img.close()
        if transposed is not None and transposed is not opened:
            transposed.close()

    return dest_path


def prepare_image_for_vision(
    source_path: Path | str,
    dest_path: Path | str,
    *,
    max_edge_px: int = DEFAULT_VISION_MAX_EDGE_PX,
    jpeg_quality: int = DEFAULT_VISION_JPEG_QUALITY,
) -> Path:
    """Resize/convert a raster image (including PSD composite preview) in a single pass."""
    src = Path(source_path)
    if not src.is_file():
        raise MediaPrepError(f"Source media file not found: {src}", code="SOURCE_NOT_FOUND")
    dest = Path(dest_path)
    is_psd = src.suffix.lower() == ".psd"

    try:
        with Image.open(src) as img:
            if is_psd:
                img.load()
            return _save_pil_for_vision(
                img,
                dest,
                max_edge_px=max_edge_px,
                jpeg_quality=jpeg_quality,
            )
    except MediaPrepError:
        raise
    except Image.DecompressionBombError as exc:
        raise MediaPrepError(
            f"Image '{src.name}' exceeds Pillow's safe pixel limit: {exc}",
            code="IMAGE_TOO_LARGE",
            is_item_fatal=True,
        ) from exc
    except (OSError, ValueError, EOFError, SyntaxError, NotImplementedError, AttributeError) as exc:
        if is_psd:
            raise MediaPrepError(
                f"Failed to read PSD composite preview from '{src.name}' ({exc}). "
                "Re-save the PSD in Photoshop with 'Maximize Compatibility' enabled.",
                code="PSD_PREP_FAILED",
            ) from exc
        raise MediaPrepError(
            f"Failed to preprocess image '{src.name}': {exc}",
            code="IMAGE_PREP_FAILED",
        ) from exc


def _is_safe_inline_svg_uri(uri: str) -> bool:
    cleaned = html.unescape(uri or "").strip()
    if not cleaned:
        return True
    if cleaned.startswith("#"):
        return True
    return bool(_SAFE_INLINE_DATA_IMAGE_RE.match(cleaned))


def strip_external_svg_references(svg_text: str) -> tuple[str, list[str]]:
    """Neutralize DTD entities and external/file URIs inside SVG markup before rasterization."""
    blocked: list[str] = []
    cleaned = str(svg_text or "")

    def _record_dtd(match: re.Match[str], tag: str) -> str:
        blocked.append(tag)
        return ""

    cleaned = _DOCTYPE_RE.sub(lambda m: _record_dtd(m, "<!DOCTYPE>"), cleaned)
    cleaned = _ENTITY_RE.sub(lambda m: _record_dtd(m, "<!ENTITY>"), cleaned)

    def _replace_import(match: re.Match[str]) -> str:
        blocked.append(match.group(0).strip())
        return ""

    cleaned = _CSS_IMPORT_RE.sub(_replace_import, cleaned)

    def _replace_href_quoted(match: re.Match[str]) -> str:
        prefix, quote, val = match.group(1), match.group(2), match.group(3)
        if _is_safe_inline_svg_uri(val):
            return match.group(0)
        blocked.append(val.strip())
        return f"{prefix}{quote}{quote}"

    cleaned = _SVG_HREF_QUOTED_RE.sub(_replace_href_quoted, cleaned)

    def _replace_href_unquoted(match: re.Match[str]) -> str:
        prefix, val = match.group(1), match.group(2)
        if _is_safe_inline_svg_uri(val):
            return match.group(0)
        blocked.append(val.strip())
        return f'{prefix}""'

    cleaned = _SVG_HREF_UNQUOTED_RE.sub(_replace_href_unquoted, cleaned)

    def _replace_css_url(match: re.Match[str]) -> str:
        raw_val = match.group(2) if match.group(2) is not None else (match.group(3) or "")
        if _is_safe_inline_svg_uri(raw_val):
            return match.group(0)
        blocked.append(raw_val.strip())
        return "none"

    cleaned = _SVG_CSS_URL_RE.sub(_replace_css_url, cleaned)
    return cleaned, blocked


_SVG_TAG_RE = re.compile(r"<svg\b([^>]*)>", re.IGNORECASE)
_SVG_VIEWBOX_RE = re.compile(
    r"""\bviewBox\s*=\s*["']\s*[+-]?(?:\d+\.?\d*|\.\d+)\s+[+-]?(?:\d+\.?\d*|\.\d+)\s+([+-]?(?:\d+\.?\d*|\.\d+))\s+([+-]?(?:\d+\.?\d*|\.\d+))\s*["']""",
    re.IGNORECASE,
)
_SVG_WIDTH_ATTR_RE = re.compile(
    r"""\bwidth\s*=\s*["']\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:px)?\s*["']""",
    re.IGNORECASE,
)
_SVG_HEIGHT_ATTR_RE = re.compile(
    r"""\bheight\s*=\s*["']\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:px)?\s*["']""",
    re.IGNORECASE,
)


def _parse_svg_dimensions(svg_text: str) -> tuple[float, float] | None:
    """Extract positive pixel/user-unit (width, height) from <svg> width/height or viewBox."""
    match = _SVG_TAG_RE.search(svg_text or "")
    if not match:
        return None
    attrs = match.group(1) or ""
    w_m = _SVG_WIDTH_ATTR_RE.search(attrs)
    h_m = _SVG_HEIGHT_ATTR_RE.search(attrs)
    if w_m and h_m:
        try:
            w = float(w_m.group(1))
            h = float(h_m.group(1))
            if w > 0.0 and h > 0.0:
                return w, h
        except ValueError:
            pass
    vb_m = _SVG_VIEWBOX_RE.search(attrs)
    if vb_m:
        try:
            w = float(vb_m.group(1))
            h = float(vb_m.group(2))
            if w > 0.0 and h > 0.0:
                return w, h
        except ValueError:
            pass
    return None


def rasterize_svg_to_vision_jpg(
    svg_path: Path | str,
    dest_path: Path | str,
    *,
    max_edge_px: int = DEFAULT_VISION_MAX_EDGE_PX,
    jpeg_quality: int = DEFAULT_VISION_JPEG_QUALITY,
) -> tuple[Path, list[str]]:
    """Rasterize SVG via ``resvg-py`` (zero GTK3, zero external fetches) into one JPEG pass."""
    src = Path(svg_path)
    if not src.is_file():
        raise MediaPrepError(f"Source SVG file not found: {src}", code="SOURCE_NOT_FOUND")

    raw_svg = src.read_text(encoding="utf-8", errors="replace")
    if not raw_svg.strip():
        raise MediaPrepError(f"SVG file is empty: {src.name}", code="SVG_RASTER_FAILED")

    sanitized_svg, blocked_uris = strip_external_svg_references(raw_svg)
    safe_edge = max(64, int(max_edge_px))
    render_kwargs: dict[str, Any] = {
        "svg_string": sanitized_svg,
        "background": "#ffffff",
        "resources_dir": None,
    }
    dims = _parse_svg_dimensions(sanitized_svg)
    if dims is not None:
        svg_w, svg_h = dims
        if max(svg_w, svg_h) > float(safe_edge):
            if svg_w >= svg_h:
                render_kwargs["width"] = safe_edge
            else:
                render_kwargs["height"] = safe_edge

    try:
        png_bytes = resvg_py.svg_to_bytes(**render_kwargs)
    except (ValueError, RuntimeError, OSError) as exc:
        raise MediaPrepError(
            f"Failed to rasterize SVG '{src.name}': {exc}",
            code="SVG_RASTER_FAILED",
        ) from exc

    dest = Path(dest_path)
    try:
        with Image.open(io.BytesIO(png_bytes)) as img:
            out_path = _save_pil_for_vision(
                img,
                dest,
                max_edge_px=safe_edge,
                jpeg_quality=jpeg_quality,
            )
    except Image.DecompressionBombError as exc:
        raise MediaPrepError(
            f"Rasterized SVG '{src.name}' exceeds Pillow's safe pixel limit: {exc}",
            code="IMAGE_TOO_LARGE",
            is_item_fatal=True,
        ) from exc
    except (OSError, ValueError) as exc:
        raise MediaPrepError(
            f"Failed to encode rasterized SVG '{src.name}': {exc}",
            code="SVG_RASTER_FAILED",
        ) from exc

    return out_path, blocked_uris


def build_ghostscript_args(gs_exe: str, source_path: Path | str, raw_png_path: Path | str) -> list[str]:
    """Build hardened Ghostscript rasterization args enforcing ``-dSAFER`` and ``--``."""
    src = Path(source_path)
    crop_flag = "-dEPSCrop" if src.suffix.lower() == ".eps" else "-dUseCropBox"
    return [
        gs_exe,
        "-dSAFER",
        "-dBATCH",
        "-dNOPAUSE",
        "-sDEVICE=png16m",
        crop_flag,
        "-r150",
        "-dGraphicsAlphaBits=4",
        "-dTextAlphaBits=4",
        f"-sOutputFile={Path(raw_png_path)}",
        "--",
        str(src.resolve()),
    ]


def build_ghostscript_thumbnail_args(
    gs_exe: str,
    source_path: Path | str,
    dest_jpg_path: Path | str,
) -> list[str]:
    """Build fast direct-to-JPEG Ghostscript args enforcing ``-dSAFER`` and ``--``."""
    src = Path(source_path)
    crop_flag = "-dEPSCrop" if src.suffix.lower() == ".eps" else "-dUseCropBox"
    return [
        gs_exe,
        "-dSAFER",
        "-dBATCH",
        "-dNOPAUSE",
        "-sDEVICE=jpeg",
        "-dJPEGQ=80",
        crop_flag,
        "-r96",
        "-dGraphicsAlphaBits=2",
        "-dTextAlphaBits=2",
        f"-sOutputFile={Path(dest_jpg_path)}",
        "--",
        str(src.resolve()),
    ]


async def rasterize_eps_ai_to_vision_jpg(
    source_path: Path | str,
    dest_path: Path | str,
    *,
    work_dir: Path,
    max_edge_px: int = DEFAULT_VISION_MAX_EDGE_PX,
    jpeg_quality: int = DEFAULT_VISION_JPEG_QUALITY,
    ghostscript_path: str | None = None,
    timeout_seconds: float = 60.0,
    cancel_event: asyncio.Event | None = None,
) -> Path:
    """Rasterize ``.eps`` or ``.ai`` via bounded Ghostscript into a single-pass vision JPEG."""
    src = Path(source_path)
    if not src.is_file():
        raise MediaPrepError(f"Source vector file not found: {src}", code="SOURCE_NOT_FOUND")

    gs_exe = (ghostscript_path or get_tool_path("ghostscript") or "").strip()
    if not gs_exe:
        raise MediaPrepError(
            "Ghostscript executable not found. Download Ghostscript in Settings -> External CLI Dependencies.",
            code="GHOSTSCRIPT_NOT_FOUND",
        )

    work_dir.mkdir(parents=True, exist_ok=True)
    raw_png = work_dir / f"{uuid.uuid4().hex}_gs_raw.png"
    cmd = build_ghostscript_args(gs_exe, src, raw_png)

    async with get_heavy_subprocess_semaphore():
        try:
            rc, _stdout, stderr = await _run_bounded_subprocess(
                cmd,
                timeout_seconds=timeout_seconds,
                cancel_event=cancel_event,
                timeout_code="GHOSTSCRIPT_TIMEOUT",
                error_code="GHOSTSCRIPT_FAILED",
                label=f"Ghostscript ({src.name})",
            )
            if rc != 0:
                err_msg = stderr.decode("utf-8", errors="replace").strip()[:300]
                raise MediaPrepError(
                    f"Ghostscript failed (code {rc}) for '{src.name}': {err_msg}",
                    code="GHOSTSCRIPT_FAILED",
                )
            if not raw_png.is_file() or raw_png.stat().st_size == 0:
                raise MediaPrepError(
                    f"Ghostscript completed without producing output for '{src.name}'.",
                    code="GHOSTSCRIPT_FAILED",
                )
            return await asyncio.to_thread(
                prepare_image_for_vision,
                raw_png,
                dest_path,
                max_edge_px=max_edge_px,
                jpeg_quality=jpeg_quality,
            )
        finally:
            raw_png.unlink(missing_ok=True)


async def rasterize_eps_ai_to_thumbnail_jpg(
    source_path: Path | str,
    dest_path: Path | str,
    *,
    work_dir: Path,
    max_edge_px: int = 560,
    jpeg_quality: int = 80,
    ghostscript_path: str | None = None,
    timeout_seconds: float = 20.0,
    cancel_event: asyncio.Event | None = None,
) -> Path:
    """Rasterize ``.eps`` or ``.ai`` via fast direct-JPEG Ghostscript for thumbnail caching."""
    src = Path(source_path)
    if not src.is_file():
        raise MediaPrepError(f"Source vector file not found: {src}", code="SOURCE_NOT_FOUND")

    gs_exe = (ghostscript_path or get_tool_path("ghostscript") or "").strip()
    if not gs_exe:
        raise MediaPrepError(
            "Ghostscript executable not found. Download Ghostscript in Settings -> External CLI Dependencies.",
            code="GHOSTSCRIPT_NOT_FOUND",
        )

    work_dir.mkdir(parents=True, exist_ok=True)
    raw_jpg = work_dir / f"{uuid.uuid4().hex}_gs_thumb.jpg"
    dest = Path(dest_path)
    cmd = build_ghostscript_thumbnail_args(gs_exe, src, raw_jpg)

    async with get_heavy_subprocess_semaphore():
        try:
            rc, _stdout, stderr = await _run_bounded_subprocess(
                cmd,
                timeout_seconds=timeout_seconds,
                cancel_event=cancel_event,
                timeout_code="GHOSTSCRIPT_TIMEOUT",
                error_code="GHOSTSCRIPT_FAILED",
                label=f"Ghostscript Thumbnail ({src.name})",
            )
            if rc != 0:
                err_msg = stderr.decode("utf-8", errors="replace").strip()[:300]
                raise MediaPrepError(
                    f"Ghostscript failed (code {rc}) for '{src.name}': {err_msg}",
                    code="GHOSTSCRIPT_FAILED",
                )
            if not raw_jpg.is_file() or raw_jpg.stat().st_size == 0:
                raise MediaPrepError(
                    f"Ghostscript completed without producing output for '{src.name}'.",
                    code="GHOSTSCRIPT_FAILED",
                )

            def _finalize_thumb() -> Path:
                safe_edge = max(64, int(max_edge_px))
                use_direct = False
                try:
                    with Image.open(raw_jpg) as img:
                        if max(img.size) <= safe_edge and img.mode == "RGB":
                            use_direct = True
                        else:
                            return _save_pil_for_vision(
                                img,
                                dest,
                                max_edge_px=safe_edge,
                                jpeg_quality=jpeg_quality,
                            )
                    if use_direct:
                        dest.parent.mkdir(parents=True, exist_ok=True)
                        os.replace(raw_jpg, dest)
                        return dest
                    return dest
                except MediaPrepError:
                    raise
                except Image.DecompressionBombError as exc:
                    raise MediaPrepError(
                        f"Rasterized vector thumbnail for '{src.name}' exceeds Pillow's safe pixel limit: {exc}",
                        code="IMAGE_TOO_LARGE",
                        is_item_fatal=True,
                    ) from exc
                except (OSError, ValueError) as exc:
                    raise MediaPrepError(
                        f"Failed to finalize vector thumbnail for '{src.name}': {exc}",
                        code="GHOSTSCRIPT_FAILED",
                    ) from exc

            return await asyncio.to_thread(_finalize_thumb)
        finally:
            raw_jpg.unlink(missing_ok=True)


def compute_sample_timestamps(
    duration_seconds: float,
    num_frames: int = DEFAULT_VIDEO_FRAME_COUNT,
) -> list[float]:
    """Compute representative frame timestamps across a video duration."""
    count = max(1, int(num_frames))
    if duration_seconds <= 0.0:
        return [0.0]

    if count == 1:
        ratios = [0.5]
    elif count == 2:
        ratios = [0.25, 0.75]
    elif count == 3:
        ratios = [0.2, 0.5, 0.8]
    elif count == 4:
        ratios = [0.2, 0.4, 0.6, 0.8]
    else:
        ratios = [i / (count + 1) for i in range(1, count + 1)]

    max_ts = max(0.0, float(duration_seconds) - 0.05)
    timestamps: list[float] = []
    for ratio in ratios:
        ts = round(min(max_ts, max(0.0, float(duration_seconds) * ratio)), 3)
        if not timestamps or ts > timestamps[-1]:
            timestamps.append(ts)
    return timestamps or [0.0]


def _resolve_ffprobe_path(ffprobe_path: str | None, ffmpeg_path: str | None) -> str | None:
    if ffprobe_path and ffprobe_path.strip():
        return ffprobe_path.strip()
    if ffmpeg_path and ffmpeg_path.strip():
        ffmpeg_p = Path(ffmpeg_path.strip())
        sibling_name = "ffprobe.exe" if ffmpeg_p.suffix.lower() == ".exe" else "ffprobe"
        sibling = ffmpeg_p.parent / sibling_name
        if sibling.is_file():
            return str(sibling)
    info = get_ffmpeg_info()
    return info.get("ffprobe_path")


async def probe_video_duration_seconds(
    video_path: Path | str,
    *,
    ffprobe_path: str | None = None,
    ffmpeg_path: str | None = None,
    timeout_seconds: float = 15.0,
    cancel_event: asyncio.Event | None = None,
) -> float | None:
    """Return container duration in seconds via ``ffprobe``, or ``None`` if unavailable."""
    resolved_probe = _resolve_ffprobe_path(ffprobe_path, ffmpeg_path)
    if not resolved_probe:
        return None
    src = Path(video_path).resolve()
    cmd = [
        resolved_probe,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(src),
    ]
    rc, stdout, _stderr = await _run_bounded_subprocess(
        cmd,
        timeout_seconds=timeout_seconds,
        cancel_event=cancel_event,
        timeout_code="VIDEO_EXTRACT_TIMEOUT",
        error_code="VIDEO_EXTRACT_FAILED",
        label=f"FFprobe ({src.name})",
    )
    if rc != 0:
        return None
    raw = stdout.decode("utf-8", errors="replace").strip()
    try:
        duration = float(raw)
        return duration if duration > 0.0 else None
    except ValueError:
        return None


def build_ffmpeg_frame_args(
    ffmpeg_exe: str,
    video_path: Path | str,
    timestamp_seconds: float,
    raw_png_path: Path | str,
) -> list[str]:
    """Build single-frame FFmpeg extraction arguments capped to 2 decoder threads."""
    return [
        ffmpeg_exe,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "2",
        "-ss",
        f"{max(0.0, float(timestamp_seconds)):.3f}",
        "-i",
        str(Path(video_path).resolve()),
        "-frames:v",
        "1",
        "-y",
        str(Path(raw_png_path)),
    ]


def _extract_frames_opencv_sync(
    src: Path,
    work_dir: Path,
    *,
    num_frames: int,
    max_edge_px: int,
    jpeg_quality: int,
    cancel_event: asyncio.Event | None,
) -> list[Path]:
    import cv2  # Optional fallback dependency (`video-cv` extra)

    cap = cv2.VideoCapture(str(src))
    if not cap.isOpened():
        raise MediaPrepError(f"Failed to open video file: {src.name}", code="VIDEO_EXTRACT_FAILED")

    extracted: list[Path] = []
    try:
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if total_frames <= 0:
            raise MediaPrepError(f"Video has no frames: {src.name}", code="VIDEO_EXTRACT_FAILED")

        count = min(max(1, int(num_frames)), total_frames)
        if count == 1:
            positions = [total_frames // 2]
        elif count == 2:
            positions = [int(total_frames * 0.25), int(total_frames * 0.75)]
        elif count == 3:
            positions = [int(total_frames * 0.2), int(total_frames * 0.5), int(total_frames * 0.8)]
        else:
            positions = [min(total_frames - 1, int(total_frames * (i / (count + 1)))) for i in range(1, count + 1)]
        unique_positions = sorted(set(positions))

        stem = slugify_label(src.stem, max_length=40)
        for idx, pos in enumerate(unique_positions, start=1):
            if cancel_event is not None and cancel_event.is_set():
                raise MediaPrepError(
                    f"Video extraction cancelled for {src.name}.",
                    code="MEDIA_PREP_CANCELLED",
                )
            cap.set(cv2.CAP_PROP_POS_FRAMES, pos)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            dest_jpg = work_dir / f"{stem}_frame_{idx}.jpg"
            pil_img = Image.fromarray(rgb_frame)
            try:
                _save_pil_for_vision(
                    pil_img,
                    dest_jpg,
                    max_edge_px=max_edge_px,
                    jpeg_quality=jpeg_quality,
                )
            finally:
                pil_img.close()
            extracted.append(dest_jpg)

        if not extracted:
            raise MediaPrepError(
                f"No video frames could be decoded from '{src.name}'.",
                code="VIDEO_EXTRACT_FAILED",
            )
        return extracted
    except Exception:
        for path in extracted:
            path.unlink(missing_ok=True)
        raise
    finally:
        cap.release()


def _extract_gif_frames_pillow_sync(
    src: Path,
    work_dir: Path,
    *,
    num_frames: int,
    max_edge_px: int,
    jpeg_quality: int,
    cancel_event: asyncio.Event | None,
) -> list[Path]:
    """Decode static or animated GIF frame(s) via Pillow as fallback vision JPEGs."""
    if cancel_event is not None and cancel_event.is_set():
        raise MediaPrepError(
            f"GIF extraction cancelled for {src.name}.",
            code="MEDIA_PREP_CANCELLED",
        )

    extracted: list[Path] = []
    try:
        with Image.open(src) as img:
            total_frames = max(1, int(getattr(img, "n_frames", 1) or 1))
            count = min(max(1, int(num_frames)), total_frames)
            if total_frames == 1 or count == 1:
                positions = [0 if total_frames == 1 else total_frames // 2]
            elif count == 2:
                positions = [int(total_frames * 0.25), int(total_frames * 0.75)]
            elif count == 3:
                positions = [
                    int(total_frames * 0.2),
                    int(total_frames * 0.5),
                    int(total_frames * 0.8),
                ]
            else:
                positions = [
                    min(total_frames - 1, int(total_frames * (i / (count + 1))))
                    for i in range(1, count + 1)
                ]
            unique_positions = sorted(set(positions))
            stem = slugify_label(src.stem, max_length=40)
            for idx, pos in enumerate(unique_positions, start=1):
                if cancel_event is not None and cancel_event.is_set():
                    raise MediaPrepError(
                        f"GIF extraction cancelled for {src.name}.",
                        code="MEDIA_PREP_CANCELLED",
                    )
                if pos > 0:
                    img.seek(pos)
                frame_img = img.convert("RGBA")
                dest_jpg = work_dir / f"{stem}_frame_{idx}.jpg"
                try:
                    _save_pil_for_vision(
                        frame_img,
                        dest_jpg,
                        max_edge_px=max_edge_px,
                        jpeg_quality=jpeg_quality,
                    )
                finally:
                    frame_img.close()
                extracted.append(dest_jpg)

        if not extracted:
            raise MediaPrepError(
                f"No frames could be decoded from '{src.name}'.",
                code="VIDEO_EXTRACT_FAILED",
            )
        return extracted
    except MediaPrepError:
        for path in extracted:
            path.unlink(missing_ok=True)
        raise
    except Image.DecompressionBombError as exc:
        for path in extracted:
            path.unlink(missing_ok=True)
        raise MediaPrepError(
            f"GIF '{src.name}' exceeds Pillow's safe pixel limit: {exc}",
            code="IMAGE_TOO_LARGE",
            is_item_fatal=True,
        ) from exc
    except (OSError, ValueError, EOFError) as exc:
        for path in extracted:
            path.unlink(missing_ok=True)
        raise MediaPrepError(
            f"Failed to decode GIF frames from '{src.name}': {exc}",
            code="VIDEO_EXTRACT_FAILED",
        ) from exc


async def extract_video_frames(
    video_path: Path | str,
    work_dir: Path,
    *,
    num_frames: int = DEFAULT_VIDEO_FRAME_COUNT,
    max_edge_px: int = DEFAULT_VISION_MAX_EDGE_PX,
    jpeg_quality: int = DEFAULT_VISION_JPEG_QUALITY,
    ffmpeg_path: str | None = None,
    ffprobe_path: str | None = None,
    timeout_seconds: float = 60.0,
    cancel_event: asyncio.Event | None = None,
) -> list[Path]:
    """Extract representative video frames via FFmpeg (or GIF Pillow / OpenCV fallback) as vision JPEGs."""
    src = Path(video_path)
    if not src.is_file():
        raise MediaPrepError(f"Source video file not found: {src}", code="SOURCE_NOT_FOUND")
    work_dir.mkdir(parents=True, exist_ok=True)
    is_gif = src.suffix.lower() == ".gif"

    ffmpeg_exe = (ffmpeg_path or get_tool_path("ffmpeg") or "").strip()
    if ffmpeg_exe:
        async with get_heavy_subprocess_semaphore():
            try:
                duration = await probe_video_duration_seconds(
                    src,
                    ffprobe_path=ffprobe_path,
                    ffmpeg_path=ffmpeg_exe,
                    timeout_seconds=min(15.0, float(timeout_seconds)),
                    cancel_event=cancel_event,
                )
                timestamps = (
                    compute_sample_timestamps(duration, num_frames)
                    if duration is not None and duration > 0.0
                    else [0.0]
                )

                stem = slugify_label(src.stem, max_length=40)
                extracted: list[Path] = []
                try:
                    for idx, ts in enumerate(timestamps, start=1):
                        raw_png = work_dir / f"{uuid.uuid4().hex}_frame_{idx}.png"
                        dest_jpg = work_dir / f"{stem}_frame_{idx}.jpg"
                        cmd = build_ffmpeg_frame_args(ffmpeg_exe, src, ts, raw_png)
                        try:
                            rc, _stdout, stderr = await _run_bounded_subprocess(
                                cmd,
                                timeout_seconds=timeout_seconds,
                                cancel_event=cancel_event,
                                timeout_code="VIDEO_EXTRACT_TIMEOUT",
                                error_code="VIDEO_EXTRACT_FAILED",
                                label=f"FFmpeg ({src.name})",
                            )
                            if rc != 0 or not raw_png.is_file() or raw_png.stat().st_size == 0:
                                err_msg = stderr.decode("utf-8", errors="replace").strip()[:300]
                                raise MediaPrepError(
                                    f"FFmpeg failed extracting frame {idx} from '{src.name}': {err_msg}",
                                    code="VIDEO_EXTRACT_FAILED",
                                )
                            await asyncio.to_thread(
                                prepare_image_for_vision,
                                raw_png,
                                dest_jpg,
                                max_edge_px=max_edge_px,
                                jpeg_quality=jpeg_quality,
                            )
                            extracted.append(dest_jpg)
                        finally:
                            raw_png.unlink(missing_ok=True)
                    return extracted
                except Exception:
                    for path in extracted:
                        path.unlink(missing_ok=True)
                    raise
            except MediaPrepError as exc:
                if is_gif and exc.code != "MEDIA_PREP_CANCELLED":
                    return await asyncio.to_thread(
                        _extract_gif_frames_pillow_sync,
                        src,
                        work_dir,
                        num_frames=num_frames,
                        max_edge_px=max_edge_px,
                        jpeg_quality=jpeg_quality,
                        cancel_event=cancel_event,
                    )
                raise

    if is_gif:
        return await asyncio.to_thread(
            _extract_gif_frames_pillow_sync,
            src,
            work_dir,
            num_frames=num_frames,
            max_edge_px=max_edge_px,
            jpeg_quality=jpeg_quality,
            cancel_event=cancel_event,
        )

    try:
        import cv2  # noqa: F401
    except ImportError as exc:
        raise MediaPrepError(
            "Neither FFmpeg nor OpenCV is available for video frame extraction. Download FFmpeg in Settings -> External CLI Dependencies.",
            code="VIDEO_BACKEND_MISSING",
        ) from exc

    return await asyncio.to_thread(
        _extract_frames_opencv_sync,
        src,
        work_dir,
        num_frames=num_frames,
        max_edge_px=max_edge_px,
        jpeg_quality=jpeg_quality,
        cancel_event=cancel_event,
    )


async def prepare_media(
    source_path: Path | str,
    work_dir: Path | str,
    *,
    max_edge_px: int = DEFAULT_VISION_MAX_EDGE_PX,
    jpeg_quality: int = DEFAULT_VISION_JPEG_QUALITY,
    num_video_frames: int = DEFAULT_VIDEO_FRAME_COUNT,
    ghostscript_path: str | None = None,
    ffmpeg_path: str | None = None,
    ffprobe_path: str | None = None,
    timeout_seconds: float = 60.0,
    cancel_event: asyncio.Event | None = None,
) -> PreparedMedia:
    """Prepare any supported stock asset into single-pass vision-ready JPEG input(s)."""
    src = Path(source_path)
    if not src.is_file():
        raise MediaPrepError(f"Source media file not found: {src}", code="SOURCE_NOT_FOUND")

    ext = src.suffix.lower()
    media_type = classify_media_type(src)
    if media_type == "unsupported":
        raise MediaPrepError(
            f"Unsupported media format '{ext or 'none'}': {src.name}",
            code="UNSUPPORTED_MEDIA_FORMAT",
        )

    scratch = Path(work_dir)
    scratch.mkdir(parents=True, exist_ok=True)
    stem = slugify_label(src.stem, max_length=40)
    dest_jpg = scratch / f"{stem}_{uuid.uuid4().hex[:6]}_vision.jpg"

    if media_type == "image":
        async with get_light_media_semaphore():
            out_jpg = await asyncio.to_thread(
                prepare_image_for_vision,
                src,
                dest_jpg,
                max_edge_px=max_edge_px,
                jpeg_quality=jpeg_quality,
            )
        return PreparedMedia(
            source_path=src,
            media_type="image",
            extension=ext,
            vision_paths=(out_jpg,),
            temp_dir=scratch,
            is_png=(ext == ".png"),
            is_vector=False,
            is_video=False,
        )

    if media_type == "vector":
        if ext == ".svg":
            async with get_light_media_semaphore():
                out_jpg, _blocked = await asyncio.to_thread(
                    rasterize_svg_to_vision_jpg,
                    src,
                    dest_jpg,
                    max_edge_px=max_edge_px,
                    jpeg_quality=jpeg_quality,
                )
        else:
            out_jpg = await rasterize_eps_ai_to_vision_jpg(
                src,
                dest_jpg,
                work_dir=scratch,
                max_edge_px=max_edge_px,
                jpeg_quality=jpeg_quality,
                ghostscript_path=ghostscript_path,
                timeout_seconds=timeout_seconds,
                cancel_event=cancel_event,
            )
        return PreparedMedia(
            source_path=src,
            media_type="vector",
            extension=ext,
            vision_paths=(out_jpg,),
            temp_dir=scratch,
            is_png=False,
            is_vector=True,
            is_video=False,
        )

    frame_paths = await extract_video_frames(
        src,
        scratch,
        num_frames=num_video_frames,
        max_edge_px=max_edge_px,
        jpeg_quality=jpeg_quality,
        ffmpeg_path=ffmpeg_path,
        ffprobe_path=ffprobe_path,
        timeout_seconds=timeout_seconds,
        cancel_event=cancel_event,
    )
    return PreparedMedia(
        source_path=src,
        media_type="video",
        extension=ext,
        vision_paths=tuple(frame_paths),
        temp_dir=scratch,
        is_png=False,
        is_vector=False,
        is_video=True,
    )

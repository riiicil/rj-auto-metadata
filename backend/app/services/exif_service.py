"""Declarative ExifTool embedding service with -@ argfiles and bounded worker support."""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import subprocess
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any

from app.core.sanitizer import sanitize_keywords, sanitize_manual_keywords, smart_clamp
from app.services.dependency_service import get_tool_path
from app.services.media_prep_service import terminate_process_tree

_READY_TOKEN_RE = re.compile(r"\{ready(\d+)\}")


class ExifStatus(StrEnum):
    """Typed status codes returned by the ExifTool embedding pipeline."""

    OK = "exif_ok"
    SKIPPED_DISABLED = "skipped_disabled"
    SKIPPED_CSV_ONLY = "skipped_csv_only"
    SKIPPED_UNSUPPORTED = "skipped_unsupported"
    NO_METADATA = "no_metadata"
    EXIFTOOL_NOT_FOUND = "exiftool_not_found"
    TIMEOUT = "exif_timeout"
    FAILED = "exif_failed"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class EmbedProfile:
    """Declarative ExifTool tag-writing profile keyed by lowercase file extension."""

    name: str
    supported: bool
    opt_in_png_xmp: bool = False
    is_video: bool = False


@dataclass(frozen=True)
class ExifMetadata:
    """Metadata payload passed to the ExifTool embedder."""

    title: str = ""
    description: str = ""
    keywords: tuple[str, ...] | list[str] = ()
    keyword_count: int = 49
    inject_keywords: str | list[str] | None = None
    preserve_manual_keywords: bool = False


@dataclass(frozen=True)
class ExifWriteResult:
    """Typed result object returned on every embed_metadata exit branch."""

    ok: bool
    status: ExifStatus
    profile: str
    args_count: int = 0
    stderr: str = ""
    error: str | None = None
    error_category: str | None = None


EMBED_PROFILES: dict[str, EmbedProfile] = {
    ".jpg": EmbedProfile(name="xmp_iptc", supported=True),
    ".jpeg": EmbedProfile(name="xmp_iptc", supported=True),
    ".tiff": EmbedProfile(name="xmp_iptc", supported=True),
    ".tif": EmbedProfile(name="xmp_iptc", supported=True),
    ".psd": EmbedProfile(name="psd_xmp", supported=True),
    ".png": EmbedProfile(name="png_xmp", supported=True, opt_in_png_xmp=True),
    ".ai": EmbedProfile(name="ai_xmp", supported=True),
    ".eps": EmbedProfile(name="eps_postscript_xmp", supported=True),
    ".mp4": EmbedProfile(name="video_quicktime_xmp", supported=True, is_video=True),
    ".mov": EmbedProfile(name="video_quicktime_xmp", supported=True, is_video=True),
    ".svg": EmbedProfile(name="unsupported", supported=False),
    ".mkv": EmbedProfile(name="unsupported", supported=False),
    ".avi": EmbedProfile(name="unsupported", supported=False),
    ".flv": EmbedProfile(name="unsupported", supported=False),
    ".wmv": EmbedProfile(name="unsupported", supported=False),
    ".mpeg": EmbedProfile(name="unsupported", supported=False),
    ".mpg": EmbedProfile(name="unsupported", supported=False),
    ".m2ts": EmbedProfile(name="unsupported", supported=False),
    ".asf": EmbedProfile(name="unsupported", supported=False),
    ".dv": EmbedProfile(name="unsupported", supported=False),
    ".gif": EmbedProfile(name="unsupported", supported=False),
    ".3gp": EmbedProfile(name="unsupported", supported=False),
}

_UNSUPPORTED_PROFILE = EmbedProfile(name="unsupported", supported=False)

_MINOR_ERROR_RETRY_EXTENSIONS: frozenset[str] = frozenset(
    {".jpg", ".jpeg", ".tiff", ".tif", ".psd", ".eps", ".ai"}
)

_EXPECTED_MAGIC_BY_EXT: dict[str, frozenset[str]] = {
    ".jpg": frozenset({"jpeg"}),
    ".jpeg": frozenset({"jpeg"}),
    ".tiff": frozenset({"tiff"}),
    ".tif": frozenset({"tiff"}),
    ".psd": frozenset({"psd"}),
    ".png": frozenset({"png"}),
    ".ai": frozenset({"pdf", "postscript"}),
    ".eps": frozenset({"postscript", "pdf"}),
    ".mp4": frozenset({"mp4_mov"}),
    ".mov": frozenset({"mp4_mov"}),
}

_FRIENDLY_FORMAT_NAMES: dict[str, str] = {
    "jpeg": "JPEG",
    "png": "PNG",
    "psd": "PSD",
    "webp": "WebP",
    "heic": "HEIC/HEIF",
    "avif": "AVIF",
    "gif": "GIF",
    "tiff": "TIFF",
    "bmp": "BMP",
    "pdf": "PDF",
    "postscript": "PostScript/EPS",
    "svg_xml": "SVG/XML",
    "html": "HTML",
    "mp4_mov": "MP4/MOV",
    "mkv_webm": "MKV/WebM",
    "avi": "AVI",
}

_HEIC_FTYP_BRANDS: frozenset[bytes] = frozenset(
    {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1"}
)
_AVIF_FTYP_BRANDS: frozenset[bytes] = frozenset({b"avif", b"avis"})
_MP4_MOV_FTYP_BRANDS: frozenset[bytes] = frozenset(
    {
        b"qt  ",
        b"isom",
        b"iso2",
        b"mp41",
        b"mp42",
        b"avc1",
        b"M4V ",
        b"M4A ",
        b"3gp4",
        b"3gp5",
        b"3gp6",
        b"dash",
        b"MSNV",
    }
)


def detect_magic_format(header: bytes) -> str | None:
    """Identify the actual container/image format from leading file magic bytes."""
    if not header or len(header) < 4:
        return None
    if header.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if header.startswith(b"8BPS"):
        return "psd"
    if len(header) >= 12 and header[:4] == b"RIFF":
        riff_type = header[8:12]
        if riff_type == b"WEBP":
            return "webp"
        if riff_type == b"AVI ":
            return "avi"
    if header[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if header[:4] in (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"):
        return "tiff"
    if header.startswith(b"BM"):
        return "bmp"
    if header.startswith(b"%PDF-"):
        return "pdf"
    if header.startswith(b"%!PS") or header.startswith(b"\xc5\xd0\xd3\xc6"):
        return "postscript"
    if header.startswith(b"\x1a\x45\xdf\xa3"):
        return "mkv_webm"
    if len(header) >= 12 and header[4:8] == b"ftyp":
        brand = header[8:12]
        if brand in _AVIF_FTYP_BRANDS:
            return "avif"
        if brand in _HEIC_FTYP_BRANDS:
            return "heic"
        if brand in _MP4_MOV_FTYP_BRANDS:
            return "mp4_mov"

    trimmed = header.lstrip(b"\xef\xbb\xbf \t\r\n").lower()
    if trimmed.startswith(b"<!doctype html") or trimmed.startswith(b"<html"):
        return "html"
    if trimmed.startswith(b"<svg") or trimmed.startswith(b"<?xml"):
        return "svg_xml"
    return None


def detect_format_mismatch(file_path: Path | str) -> tuple[str, str] | None:
    """Return ``(detected_format, diagnostic_message)`` when file magic bytes conflict with extension."""
    path = Path(file_path)
    ext = path.suffix.lower()
    expected = _EXPECTED_MAGIC_BY_EXT.get(ext)
    if expected is None or not path.is_file():
        return None
    try:
        with path.open("rb") as handle:
            header = handle.read(64)
    except OSError:
        return None

    detected = detect_magic_format(header)
    if detected is None or detected in expected:
        return None
    friendly = _FRIENDLY_FORMAT_NAMES.get(detected, detected.upper())
    msg = (
        f"Format mismatch: '{path.name}' has extension '{ext}' but actual file header is {friendly}. "
        "Re-save or rename the asset to match its real format before embedding EXIF."
    )
    return detected, msg


def classify_exif_error(raw_error: str) -> tuple[str, str]:
    """Classify ExifTool error text into a diagnostic category and concise message."""
    cleaned = re.sub(r"\s+", " ", str(raw_error or "")).strip()
    if len(cleaned) > 400:
        cleaned = f"{cleaned[:397]}..."
    lower = cleaned.lower()

    if any(
        tok in lower
        for tok in (
            "worker pipe error",
            "worker terminated unexpectedly",
            "pipes unavailable",
            "broken exiftool pipe",
        )
    ):
        return "worker_error", cleaned

    if any(
        tok in lower
        for tok in (
            "format mismatch",
            "not a valid",
            "looks more like a",
            "unknown file type",
            "file format error",
            "cannot write",
        )
    ):
        msg = cleaned if lower.startswith("format mismatch") else f"Format mismatch: {cleaned}"
        return "format_mismatch", msg

    if any(
        tok in lower
        for tok in (
            "permission denied",
            "access is denied",
            "read-only",
            "read only",
            "error renaming temporary file",
            "error creating temporary file",
            "cannot open",
            "error opening",
            "being used by another process",
            "sharing violation",
            "resource busy",
        )
    ):
        return "read_only_or_locked", f"File is read-only or locked by another application: {cleaned}"

    if any(
        tok in lower
        for tok in (
            "corrupt",
            "truncated",
            "premature end",
            "bad format",
            "bad makernote",
            "bad ifd",
            "invalid atom",
            "moov",
            "mdat",
            "format error in file",
            "error reading",
            "xref",
            "trailer",
            "minor",
        )
    ):
        return (
            "corrupted_container",
            f"Corrupted or unreadable container/metadata structure: {cleaned}",
        )

    return "exiftool_error", cleaned


def build_minor_error_retry_args(args: list[str]) -> list[str]:
    """Return a copy of ``args`` with ExifTool ``-m`` (ignore minor errors) enabled."""
    if "-m" in args:
        return list(args)
    retry_args = list(args)
    try:
        insert_idx = retry_args.index("-overwrite_original") + 1
    except ValueError:
        insert_idx = 0
    retry_args.insert(insert_idx, "-m")
    return retry_args


class _ExifTimeoutError(TimeoutError):
    pass


class _ExifCancelledError(RuntimeError):
    pass


class _ExifBinaryMissingError(FileNotFoundError):
    pass


def get_embed_profile(file_path: Path | str) -> EmbedProfile:
    """Return the declarative ``EmbedProfile`` for ``file_path``."""
    ext = Path(file_path).suffix.lower()
    return EMBED_PROFILES.get(ext, _UNSUPPORTED_PROFILE)


def _normalize_exif_text(text: str) -> str:
    cleaned = re.sub(r"[\r\n\t]+", " ", str(text or ""))
    cleaned = cleaned.replace(":", " -")
    cleaned = re.sub(r"[^\w\s\-\.\,]", "", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def format_exif_title(title: str, max_length: int = 200) -> str:
    """Sanitize and smart-clamp title text for EXIF/XMP/IPTC embedding."""
    cleaned = _normalize_exif_text(title)
    if not cleaned:
        return ""
    return smart_clamp(cleaned, max_length, ensure_trailing_period=True)


def format_exif_description(text: str, max_length: int = 2000) -> str:
    """Sanitize and smart-clamp description text for image/video EXIF tags."""
    cleaned = _normalize_exif_text(text)
    if not cleaned:
        return ""
    return smart_clamp(cleaned, max_length, ensure_trailing_period=False)


def format_exif_keywords(
    keywords: Sequence[str] | str | None,
    *,
    keyword_count: int = 49,
    inject_keywords: str | list[str] | None = None,
    preserve_manual_keywords: bool = False,
) -> list[str]:
    """Apply pre-EXIF ``inject_keywords``, dedup, preserve spaces, and cap each tag at 64 chars."""
    try:
        target_kw = int(keyword_count)
    except (TypeError, ValueError):
        target_kw = 49
    if target_kw < 1:
        target_kw = 49

    if preserve_manual_keywords:
        combined: list[Any] = []
        if inject_keywords:
            if isinstance(inject_keywords, (list, tuple, set)):
                combined.extend(inject_keywords)
            else:
                combined.append(inject_keywords)
        if keywords is not None:
            if isinstance(keywords, (list, tuple, set)):
                combined.extend(keywords)
            else:
                combined.append(keywords)
        normalized = sanitize_manual_keywords(
            combined,
            target_count=min(target_kw, 50),
            platform="default",
        )
    else:
        normalized = sanitize_keywords(
            keywords,
            target_count=min(target_kw, 50),
            inject_keywords=inject_keywords,
            platform="default",
        )

    seen_lower: set[str] = set()
    final_tags: list[str] = []
    for raw_tag in normalized:
        cleaned = re.sub(r"[^\w\s\-]", "", str(raw_tag)).strip()
        cleaned = re.sub(r"\s+", " ", cleaned)[:64].strip()
        if not cleaned:
            continue
        key = cleaned.casefold()
        if key in seen_lower:
            continue
        seen_lower.add(key)
        final_tags.append(cleaned)
    return final_tags


def build_exiftool_args(
    target_path: Path | str,
    metadata: ExifMetadata,
    *,
    profile: EmbedProfile | None = None,
) -> list[str]:
    """Build deterministic single-pass clear-then-write ExifTool arguments ending with ``--``."""
    active_profile = profile or get_embed_profile(target_path)
    if not active_profile.supported:
        return []

    proc_title = format_exif_title(metadata.title, max_length=200) if metadata.title else ""
    desc_limit = 200 if active_profile.is_video else 2000
    proc_desc = (
        format_exif_description(metadata.description, max_length=desc_limit)
        if metadata.description
        else ""
    )
    proc_tags = format_exif_keywords(
        metadata.keywords,
        keyword_count=metadata.keyword_count,
        inject_keywords=metadata.inject_keywords,
        preserve_manual_keywords=metadata.preserve_manual_keywords,
    )

    if not proc_title and not proc_desc and not proc_tags:
        return []

    args: list[str] = [
        "-overwrite_original",
        "-charset",
        "UTF8",
        "-codedcharacterset=utf8",
    ]

    pname = active_profile.name
    if pname == "xmp_iptc":
        args.extend(
            [
                "-XMP-dc:Title=",
                "-XMP-dc:Description=",
                "-XMP-dc:Subject=",
                "-IPTC:ObjectName=",
                "-IPTC:Headline=",
                "-IPTC:Caption-Abstract=",
                "-IPTC:Keywords=",
                "-XMP-photoshop:Headline=",
                "-EXIF:ImageDescription=",
                "-EXIF:XPTitle=",
                "-EXIF:XPSubject=",
                "-EXIF:XPKeywords=",
                "-EXIF:XPComment=",
            ]
        )
        if proc_title:
            args.extend(
                [
                    f"-XMP-dc:Title={proc_title}",
                    f"-IPTC:ObjectName={proc_title[:64]}",
                    f"-IPTC:Headline={proc_title[:200]}",
                    f"-XMP-photoshop:Headline={proc_title}",
                ]
            )
        if proc_desc:
            args.extend(
                [
                    f"-XMP-dc:Description={proc_desc}",
                    f"-IPTC:Caption-Abstract={proc_desc[:2000]}",
                    f"-EXIF:ImageDescription={proc_desc[:2000]}",
                    f"-EXIF:XPComment={proc_desc[:2000]}",
                ]
            )
        for tag in proc_tags:
            args.append(f"-XMP-dc:Subject+={tag}")
            args.append(f"-IPTC:Keywords+={tag[:64]}")
        args.append("-Photoshop:IPTCDigest=new")

    elif pname == "psd_xmp":
        args.extend(
            [
                "-XMP-dc:Title=",
                "-XMP-dc:Description=",
                "-XMP-dc:Subject=",
                "-XMP-photoshop:Headline=",
                "-IPTC:ObjectName=",
                "-IPTC:Headline=",
                "-IPTC:Caption-Abstract=",
                "-IPTC:Keywords=",
            ]
        )
        if proc_title:
            args.extend(
                [
                    f"-XMP-dc:Title={proc_title}",
                    f"-XMP-photoshop:Headline={proc_title}",
                    f"-IPTC:ObjectName={proc_title[:64]}",
                    f"-IPTC:Headline={proc_title[:200]}",
                ]
            )
        if proc_desc:
            args.extend(
                [
                    f"-XMP-dc:Description={proc_desc}",
                    f"-IPTC:Caption-Abstract={proc_desc[:2000]}",
                ]
            )
        for tag in proc_tags:
            args.append(f"-XMP-dc:Subject+={tag}")
            args.append(f"-IPTC:Keywords+={tag[:64]}")
        args.append("-Photoshop:IPTCDigest=new")

    elif pname == "png_xmp":
        args.extend(["-XMP-dc:Title=", "-XMP-dc:Description=", "-XMP-dc:Subject="])
        if proc_title:
            args.append(f"-XMP-dc:Title={proc_title}")
        if proc_desc:
            args.append(f"-XMP-dc:Description={proc_desc}")
        for tag in proc_tags:
            args.append(f"-XMP-dc:Subject+={tag}")

    elif pname == "ai_xmp":
        args.extend(
            [
                "-XMP-dc:Title=",
                "-XMP-dc:Description=",
                "-XMP-dc:Subject=",
                "-XMP:Title=",
                "-XMP:Description=",
                "-XMP:Keywords=",
                "-XMP:Subject=",
                "-Title=",
                "-Description=",
                "-Keywords=",
                "-Subject=",
            ]
        )
        if proc_title:
            args.append(f"-XMP-dc:Title={proc_title}")
        if proc_desc:
            args.append(f"-XMP-dc:Description={proc_desc}")
        for tag in proc_tags:
            args.append(f"-XMP-dc:Subject+={tag}")

    elif pname == "eps_postscript_xmp":
        args.extend(
            [
                "-PostScript:Title=",
                "-PostScript:Subject=",
                "-PostScript:Keywords=",
                "-XMP-dc:Title=",
                "-XMP-dc:Description=",
                "-XMP-dc:Subject=",
                "-IPTC:ObjectName=",
                "-IPTC:Headline=",
                "-IPTC:Caption-Abstract=",
                "-IPTC:Keywords=",
                "-Title=",
                "-Subject=",
                "-Keywords=",
            ]
        )
        if proc_title:
            eps_title = proc_title[:160].strip()
            args.extend(
                [
                    f"-PostScript:Title={eps_title}",
                    f"-XMP-dc:Title={proc_title}",
                    f"-IPTC:ObjectName={eps_title[:64]}",
                    f"-IPTC:Headline={eps_title[:64]}",
                ]
            )
        if proc_desc:
            args.extend(
                [
                    f"-XMP-dc:Description={proc_desc}",
                    f"-IPTC:Caption-Abstract={proc_desc[:2000]}",
                ]
            )
        if proc_tags:
            for tag in proc_tags:
                args.append(f"-XMP-dc:Subject+={tag}")
                args.append(f"-IPTC:Keywords+={tag[:64]}")
            args.append(f"-PostScript:Keywords={', '.join(proc_tags)}")

    elif pname == "video_quicktime_xmp":
        args.extend(
            [
                "-XMP-dc:Title=",
                "-XMP-dc:Description=",
                "-XMP-dc:Subject=",
                "-XMP:Subject=",
                "-XMP:Keywords=",
                "-QuickTime:Title=",
                "-QuickTime:Description=",
                "-ItemList:Title=",
                "-ItemList:Comment=",
                "-ItemList:Keywords=",
                "-Keys:Title=",
                "-Keys:Description=",
                "-Keys:Keywords=",
                "-Microsoft:Category=",
                "-Microsoft:Subtitle=",
                "-Keywords=",
                "-Subject=",
            ]
        )
        if proc_title:
            args.extend(
                [
                    f"-XMP-dc:Title={proc_title}",
                    f"-QuickTime:Title={proc_title}",
                    f"-ItemList:Title={proc_title}",
                    f"-Keys:Title={proc_title}",
                ]
            )
        if proc_desc:
            args.extend(
                [
                    f"-XMP-dc:Description={proc_desc}",
                    f"-QuickTime:Description={proc_desc}",
                    f"-ItemList:Comment={proc_desc}",
                    f"-Keys:Description={proc_desc}",
                ]
            )
        if proc_tags:
            for tag in proc_tags:
                args.extend(
                    [
                        f"-XMP-dc:Subject+={tag}",
                        f"-ItemList:Keywords+={tag}",
                        f"-Keys:Keywords+={tag}",
                    ]
                )
            args.append(f"-Microsoft:Category={'; '.join(proc_tags)}")

    args.extend(["--", str(Path(target_path).resolve())])
    return args


def build_minimal_video_exiftool_args(
    target_path: Path | str,
    title: str,
    description: str,
) -> list[str]:
    """Build minimal QuickTime/XMP video fallback args when full tagging fails or times out."""
    proc_title = format_exif_title(title, max_length=200) if title else ""
    proc_desc = format_exif_description(description, max_length=200) if description else ""
    if not proc_title and not proc_desc:
        return []

    args: list[str] = [
        "-overwrite_original",
        "-charset",
        "UTF8",
        "-codedcharacterset=utf8",
    ]
    if proc_title:
        args.extend(
            [
                f"-XMP-dc:Title={proc_title}",
                f"-QuickTime:Title={proc_title}",
                f"-ItemList:Title={proc_title}",
            ]
        )
    if proc_desc:
        args.extend(
            [
                f"-XMP-dc:Description={proc_desc}",
                f"-QuickTime:Description={proc_desc}",
                f"-ItemList:Comment={proc_desc}",
            ]
        )
    args.extend(["--", str(Path(target_path).resolve())])
    return args


class ExifToolWorker:
    """Persistent async ``exiftool -stay_open True -@ -`` worker with timeout/cancel safety."""

    def __init__(self, exiftool_path: str | None = None) -> None:
        self._explicit_path = exiftool_path
        self._proc: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()
        self._seq = 0

    async def _ensure_started(self) -> asyncio.subprocess.Process:
        if self._proc is not None and self._proc.returncode is None:
            return self._proc

        exe = (self._explicit_path or get_tool_path("exiftool") or "").strip()
        if not exe:
            raise _ExifBinaryMissingError("ExifTool executable not found.")

        kwargs: dict[str, Any] = {
            "stdin": asyncio.subprocess.PIPE,
            "stdout": asyncio.subprocess.PIPE,
            "stderr": asyncio.subprocess.STDOUT,
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)

        try:
            self._proc = await asyncio.create_subprocess_exec(
                exe,
                "-stay_open",
                "True",
                "-@",
                "-",
                **kwargs,
            )
        except FileNotFoundError as exc:
            raise _ExifBinaryMissingError(f"ExifTool executable not found: {exe}") from exc
        return self._proc

    async def execute(
        self,
        args: list[str],
        *,
        timeout_seconds: float = 30.0,
        cancel_event: asyncio.Event | None = None,
    ) -> tuple[int, str, str]:
        """Send one arg batch to the persistent ExifTool process and wait for ``{ready<N>}``."""
        async with self._lock:
            if cancel_event is not None and cancel_event.is_set():
                raise _ExifCancelledError("Cancelled before starting ExifTool command.")

            proc = await self._ensure_started()
            if proc.stdin is None or proc.stdout is None:
                await self.close()
                raise RuntimeError("ExifTool worker pipes unavailable.")

            self._seq += 1
            seq = self._seq
            # Filter standalone "--" in -stay_open stdin mode so ExifTool parses -execute{seq} instead of treating it as a filename.
            stdin_args = [arg for arg in args if arg != "--"]
            payload = "\n".join(stdin_args) + f"\n-execute{seq}\n"
            try:
                proc.stdin.write(payload.encode("utf-8"))
                await proc.stdin.drain()
            except OSError as exc:
                await terminate_process_tree(proc)
                self._proc = None
                return 1, "", f"ExifTool worker pipe error: {exc}"

            output_lines: list[str] = []
            ready_marker = f"{{ready{seq}}}"

            async def _read_until_ready() -> str:
                while True:
                    assert proc.stdout is not None
                    raw_line = await proc.stdout.readline()
                    if not raw_line:
                        raise EOFError("ExifTool worker closed stdout unexpectedly.")
                    line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                    if line == ready_marker:
                        return "\n".join(output_lines)
                    output_lines.append(line)

            read_task = asyncio.create_task(_read_until_ready())
            cancel_task: asyncio.Task[bool] | None = (
                asyncio.create_task(cancel_event.wait()) if cancel_event is not None else None
            )
            wait_set: set[asyncio.Task[Any]] = {read_task}
            if cancel_task is not None:
                wait_set.add(cancel_task)

            try:
                done, _ = await asyncio.wait(
                    wait_set,
                    timeout=max(0.05, float(timeout_seconds)),
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if cancel_task is not None and cancel_task in done:
                    await terminate_process_tree(proc)
                    self._proc = None
                    read_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError, Exception):
                        await read_task
                    raise _ExifCancelledError("ExifTool command cancelled by user.")

                if read_task not in done:
                    await terminate_process_tree(proc)
                    self._proc = None
                    read_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError, Exception):
                        await read_task
                    raise _ExifTimeoutError(f"ExifTool timed out after {timeout_seconds:.1f}s.")

                text_out = await read_task
                has_error = bool(re.search(r"(?:^|\n)\s*Error:", text_out, re.IGNORECASE))
                return (1 if has_error else 0), text_out, (text_out if has_error else "")
            except EOFError:
                await terminate_process_tree(proc)
                self._proc = None
                return 1, "\n".join(output_lines), "ExifTool worker terminated unexpectedly."
            finally:
                if cancel_task is not None and not cancel_task.done():
                    cancel_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await cancel_task

    async def close(self) -> None:
        """Ask ExifTool to exit cleanly via ``-stay_open False`` or terminate its tree."""
        proc = self._proc
        self._proc = None
        if proc is None or proc.returncode is not None:
            return
        if proc.stdin is not None:
            with contextlib.suppress(OSError, BrokenPipeError):
                proc.stdin.write(b"-stay_open\nFalse\n")
                await proc.stdin.drain()
                proc.stdin.close()
        try:
            await asyncio.wait_for(proc.wait(), timeout=2.0)
        except TimeoutError:
            await terminate_process_tree(proc)


async def _run_exiftool_argfile(
    exiftool_exe: str,
    args: list[str],
    *,
    timeout_seconds: float,
    cancel_event: asyncio.Event | None,
) -> tuple[int, str, str]:
    if cancel_event is not None and cancel_event.is_set():
        raise _ExifCancelledError("Cancelled before running ExifTool.")

    fd, tmp_name = tempfile.mkstemp(prefix="rjam_exif_", suffix=".args")
    argfile_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            for arg in args:
                fh.write(f"{arg}\n")

        kwargs: dict[str, Any] = {
            "stdout": asyncio.subprocess.PIPE,
            "stderr": asyncio.subprocess.PIPE,
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)

        try:
            proc = await asyncio.create_subprocess_exec(
                exiftool_exe,
                "-@",
                str(argfile_path),
                **kwargs,
            )
        except FileNotFoundError as exc:
            raise _ExifBinaryMissingError(f"ExifTool executable not found: {exiftool_exe}") from exc

        comm_task = asyncio.create_task(proc.communicate())
        cancel_task: asyncio.Task[bool] | None = (
            asyncio.create_task(cancel_event.wait()) if cancel_event is not None else None
        )
        wait_set: set[asyncio.Task[Any]] = {comm_task}
        if cancel_task is not None:
            wait_set.add(cancel_task)

        try:
            done, _ = await asyncio.wait(
                wait_set,
                timeout=max(0.05, float(timeout_seconds)),
                return_when=asyncio.FIRST_COMPLETED,
            )
            if cancel_task is not None and cancel_task in done:
                await terminate_process_tree(proc)
                comm_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await comm_task
                raise _ExifCancelledError("ExifTool cancelled by user.")

            if comm_task not in done:
                await terminate_process_tree(proc)
                comm_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await comm_task
                raise _ExifTimeoutError(f"ExifTool timed out after {timeout_seconds:.1f}s.")

            stdout_b, stderr_b = await comm_task
            return (
                int(proc.returncode or 0),
                stdout_b.decode("utf-8", errors="replace"),
                stderr_b.decode("utf-8", errors="replace"),
            )
        finally:
            if cancel_task is not None and not cancel_task.done():
                cancel_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await cancel_task
    finally:
        argfile_path.unlink(missing_ok=True)


async def embed_metadata(
    file_path: Path | str,
    metadata: ExifMetadata,
    *,
    embedding_enabled: bool = True,
    embed_png_xmp: bool = False,
    exiftool_path: str | None = None,
    timeout_seconds: float = 30.0,
    cancel_event: asyncio.Event | None = None,
    worker: ExifToolWorker | None = None,
) -> ExifWriteResult:
    """Embed metadata into ``file_path`` using declarative ``EMBED_PROFILES`` and bounded execution."""
    profile = get_embed_profile(file_path)

    if not embedding_enabled:
        return ExifWriteResult(
            ok=True,
            status=ExifStatus.SKIPPED_DISABLED,
            profile=profile.name,
        )

    if not profile.supported:
        return ExifWriteResult(
            ok=True,
            status=ExifStatus.SKIPPED_UNSUPPORTED,
            profile=profile.name,
        )

    if profile.opt_in_png_xmp and not embed_png_xmp:
        return ExifWriteResult(
            ok=True,
            status=ExifStatus.SKIPPED_CSV_ONLY,
            profile=profile.name,
        )

    if cancel_event is not None and cancel_event.is_set():
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.CANCELLED,
            profile=profile.name,
            error="Cancelled before ExifTool execution.",
        )

    mismatch = detect_format_mismatch(file_path)
    if mismatch is not None:
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.FAILED,
            profile=profile.name,
            stderr=mismatch[1],
            error=mismatch[1],
            error_category="format_mismatch",
        )

    args = build_exiftool_args(file_path, metadata, profile=profile)
    if not args:
        return ExifWriteResult(
            ok=True,
            status=ExifStatus.NO_METADATA,
            profile=profile.name,
        )

    exiftool_exe = (exiftool_path or get_tool_path("exiftool") or "").strip()
    if worker is None and not exiftool_exe:
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.EXIFTOOL_NOT_FOUND,
            profile=profile.name,
            args_count=len(args),
            error="ExifTool executable not found. Download it in Settings -> External CLI Dependencies.",
        )

    async def _dispatch(cmd_args: list[str], *, run_timeout: float) -> tuple[int, str, str]:
        if worker is not None:
            return await worker.execute(
                cmd_args,
                timeout_seconds=run_timeout,
                cancel_event=cancel_event,
            )
        return await _run_exiftool_argfile(
            exiftool_exe,
            cmd_args,
            timeout_seconds=run_timeout,
            cancel_event=cancel_event,
        )

    primary_timeout = max(0.05, float(timeout_seconds))
    try:
        rc, _stdout, stderr = await _dispatch(args, run_timeout=primary_timeout)
        if rc == 0:
            return ExifWriteResult(
                ok=True,
                status=ExifStatus.OK,
                profile=profile.name,
                args_count=len(args),
                stderr=stderr.strip(),
            )
        primary_status = ExifStatus.FAILED
        primary_err = stderr.strip() or _stdout.strip() or f"ExifTool exited with code {rc}"
    except _ExifCancelledError as exc:
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.CANCELLED,
            profile=profile.name,
            args_count=len(args),
            error=str(exc),
        )
    except _ExifBinaryMissingError as exc:
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.EXIFTOOL_NOT_FOUND,
            profile=profile.name,
            args_count=len(args),
            error=str(exc),
        )
    except _ExifTimeoutError as exc:
        primary_status = ExifStatus.TIMEOUT
        primary_err = str(exc)
    except (OSError, RuntimeError) as exc:
        err_cat, err_diag = classify_exif_error(str(exc))
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.FAILED,
            profile=profile.name,
            args_count=len(args),
            stderr=str(exc),
            error=err_diag,
            error_category=err_cat,
        )

    ext_lower = Path(file_path).suffix.lower()
    if primary_status == ExifStatus.FAILED and ext_lower in _MINOR_ERROR_RETRY_EXTENSIONS:
        primary_cat, primary_diag = classify_exif_error(primary_err)
        if primary_cat not in ("format_mismatch", "read_only_or_locked", "worker_error"):
            retry_args = build_minor_error_retry_args(args)
            try:
                retry_rc, retry_out, retry_err = await _dispatch(
                    retry_args,
                    run_timeout=primary_timeout,
                )
                if retry_rc == 0:
                    return ExifWriteResult(
                        ok=True,
                        status=ExifStatus.OK,
                        profile=profile.name,
                        args_count=len(retry_args),
                        stderr=retry_err.strip(),
                    )
                retry_raw = retry_err.strip() or retry_out.strip() or primary_err
                retry_cat, retry_diag = classify_exif_error(retry_raw)
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.FAILED,
                    profile=profile.name,
                    args_count=len(retry_args),
                    stderr=retry_raw,
                    error=retry_diag,
                    error_category=retry_cat,
                )
            except _ExifCancelledError as exc:
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.CANCELLED,
                    profile=profile.name,
                    args_count=len(retry_args),
                    error=str(exc),
                )
            except _ExifTimeoutError as exc:
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.TIMEOUT,
                    profile=profile.name,
                    args_count=len(retry_args),
                    error=str(exc),
                    error_category="timeout",
                )
            except (OSError, RuntimeError) as exc:
                err_cat, err_diag = classify_exif_error(str(exc))
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.FAILED,
                    profile=profile.name,
                    args_count=len(retry_args),
                    stderr=str(exc),
                    error=err_diag,
                    error_category=err_cat,
                )
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.FAILED,
            profile=profile.name,
            args_count=len(args),
            stderr=primary_err,
            error=primary_diag,
            error_category=primary_cat,
        )

    if profile.is_video:
        minimal_args = build_minimal_video_exiftool_args(
            file_path,
            metadata.title,
            metadata.description,
        )
        if minimal_args:
            try:
                min_rc, min_out, min_err = await _dispatch(
                    minimal_args,
                    run_timeout=min(20.0, primary_timeout),
                )
                if min_rc == 0:
                    return ExifWriteResult(
                        ok=True,
                        status=ExifStatus.OK,
                        profile=profile.name,
                        args_count=len(minimal_args),
                        stderr=min_err.strip(),
                    )
                min_raw = min_err.strip() or min_out.strip() or f"Minimal video fallback failed (code {min_rc})"
                min_cat, min_diag = classify_exif_error(min_raw)
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.FAILED,
                    profile=profile.name,
                    args_count=len(minimal_args),
                    stderr=min_raw,
                    error=min_diag,
                    error_category=min_cat,
                )
            except _ExifCancelledError as exc:
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.CANCELLED,
                    profile=profile.name,
                    args_count=len(minimal_args),
                    error=str(exc),
                )
            except _ExifTimeoutError as exc:
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.TIMEOUT,
                    profile=profile.name,
                    args_count=len(minimal_args),
                    error=str(exc),
                    error_category="timeout",
                )
            except (OSError, RuntimeError) as exc:
                err_cat, err_diag = classify_exif_error(str(exc))
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.FAILED,
                    profile=profile.name,
                    args_count=len(minimal_args),
                    stderr=str(exc),
                    error=err_diag,
                    error_category=err_cat,
                )

    if primary_status == ExifStatus.TIMEOUT:
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.TIMEOUT,
            profile=profile.name,
            args_count=len(args),
            stderr=primary_err,
            error=primary_err,
            error_category="timeout",
        )

    final_cat, final_diag = classify_exif_error(primary_err)
    return ExifWriteResult(
        ok=False,
        status=primary_status,
        profile=profile.name,
        args_count=len(args),
        stderr=primary_err,
        error=final_diag,
        error_category=final_cat,
    )

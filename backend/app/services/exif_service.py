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

from app.core.sanitizer import sanitize_keywords, smart_clamp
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


@dataclass(frozen=True)
class ExifWriteResult:
    """Typed result object returned on every embed_metadata exit branch."""

    ok: bool
    status: ExifStatus
    profile: str
    args_count: int = 0
    stderr: str = ""
    error: str | None = None


EMBED_PROFILES: dict[str, EmbedProfile] = {
    ".jpg": EmbedProfile(name="xmp_iptc", supported=True),
    ".jpeg": EmbedProfile(name="xmp_iptc", supported=True),
    ".tiff": EmbedProfile(name="xmp_iptc", supported=True),
    ".tif": EmbedProfile(name="xmp_iptc", supported=True),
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
) -> list[str]:
    """Apply pre-EXIF ``inject_keywords``, dedup, preserve spaces, and cap each tag at 64 chars."""
    try:
        target_kw = int(keyword_count)
    except (TypeError, ValueError):
        target_kw = 49
    if target_kw < 1:
        target_kw = 49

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
                "-IPTC:Caption-Abstract=",
                "-IPTC:Keywords=",
            ]
        )
        if proc_title:
            args.append(f"-XMP-dc:Title={proc_title}")
        if proc_desc:
            args.append(f"-XMP-dc:Description={proc_desc}")
        for tag in proc_tags:
            args.append(f"-XMP-dc:Subject+={tag}")
        if proc_title:
            args.append(f"-IPTC:ObjectName={proc_title[:64]}")
        if proc_desc:
            args.append(f"-IPTC:Caption-Abstract={proc_desc[:2000]}")
        for tag in proc_tags:
            args.append(f"-IPTC:Keywords+={tag[:64]}")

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
                "-Keywords=",
                "-Subject=",
                "-XMP-dc:Subject=",
                "-XMP:Subject=",
                "-XMP:Keywords=",
            ]
        )
        if proc_title:
            args.extend(
                [
                    f"-Title={proc_title}",
                    f"-XMP:Title={proc_title}",
                    f"-XMP-dc:Title={proc_title}",
                    f"-QuickTime:Title={proc_title}",
                ]
            )
        if proc_desc:
            args.extend(
                [
                    f"-Description={proc_desc}",
                    f"-XMP:Description={proc_desc}",
                    f"-XMP-dc:Description={proc_desc}",
                    f"-Comment={proc_desc}",
                    f"-QuickTime:Description={proc_desc}",
                ]
            )
        if proc_tags:
            joined = ",".join(proc_tags)
            args.extend(
                [
                    f"-Keywords={joined}",
                    f"-Subject={joined}",
                    f"-XMP:Keywords={joined}",
                    f"-XMP:Subject={joined}",
                ]
            )
            for tag in proc_tags:
                args.append(f"-XMP-dc:Subject+={tag}")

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
                f"-Title={proc_title}",
                f"-XMP:Title={proc_title}",
                f"-QuickTime:Title={proc_title}",
            ]
        )
    if proc_desc:
        args.extend(
            [
                f"-Description={proc_desc}",
                f"-XMP:Description={proc_desc}",
                f"-QuickTime:Description={proc_desc}",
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
            error="ExifTool executable not found. Download it in Settings -> Dependencies.",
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
        primary_err = stderr.strip() or f"ExifTool exited with code {rc}"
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
        return ExifWriteResult(
            ok=False,
            status=ExifStatus.FAILED,
            profile=profile.name,
            args_count=len(args),
            stderr=str(exc),
            error=str(exc),
        )

    if profile.is_video:
        minimal_args = build_minimal_video_exiftool_args(
            file_path,
            metadata.title,
            metadata.description,
        )
        if minimal_args:
            try:
                min_rc, _min_out, min_err = await _dispatch(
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
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.FAILED,
                    profile=profile.name,
                    args_count=len(minimal_args),
                    stderr=min_err.strip(),
                    error=min_err.strip() or f"Minimal video fallback failed (code {min_rc})",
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
                )
            except (OSError, RuntimeError) as exc:
                return ExifWriteResult(
                    ok=False,
                    status=ExifStatus.FAILED,
                    profile=profile.name,
                    args_count=len(minimal_args),
                    stderr=str(exc),
                    error=str(exc),
                )

    return ExifWriteResult(
        ok=False,
        status=primary_status,
        profile=profile.name,
        args_count=len(args),
        stderr=primary_err,
        error=primary_err,
    )

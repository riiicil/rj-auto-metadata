"""On-demand discovery, version probing, and verified installation for external CLI tools."""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.logger import emit_system_log
from app.core.runtime_locks import LIFECYCLE_LOCK
from app.core.security import assert_safe_redirect, validate_ai_base_url

SUPPORTED_TOOLS: tuple[str, ...] = ("exiftool", "ghostscript", "ffmpeg")
_MAX_REDIRECTS = 5

_DOWNLOAD_LOCK = threading.Lock()
_VERSION_CACHE_LOCK = threading.Lock()
_VERSION_CACHE: dict[tuple[str, int], str] = {}
_STATUS_LOCK = threading.Lock()


class UnknownToolError(ValueError):
    """Raised when an unsupported tool identifier is requested."""


class DownloadConflictError(RuntimeError):
    """Raised when a tool download is already holding the active download lock."""


class DownloadVerificationError(ValueError):
    """Raised when archive SHA-256 verification or Zip Slip validation fails."""


@dataclass(frozen=True)
class ToolDownloadSpec:
    """Download specification for a verified external CLI dependency archive."""

    tool: str
    url: str
    expected_sha256: str | None = None
    archive_type: str = "zip"
    version: str = ""
    sha256_url: str | None = None


_DEFAULT_MANIFEST_PATH = Path(__file__).resolve().parents[1] / "data" / "tools_manifest.json"
_SHA256_HEX_RE = re.compile(r"\b([a-fA-F0-9]{64})\b")
_SHA256_EXACT_RE = re.compile(r"^[a-f0-9]{64}$")
_SEVEN_ZIP_MSI_SPEC = ToolDownloadSpec(
    tool="7zip",
    url="https://www.7-zip.org/a/7z2409-x64.msi",
    expected_sha256="ec6af1ea0367d16dde6639a89a080a524cebc4d4bedfe00ed0cac4b865a918d8",
    archive_type="msi",
    version="24.09",
)


def load_tool_manifest(manifest_path: Path | None = None) -> dict[str, ToolDownloadSpec]:
    """Load stable tool download URLs, archive types, and checksums from tools_manifest.json."""
    path = manifest_path or _DEFAULT_MANIFEST_PATH
    payload = json.loads(path.read_text(encoding="utf-8"))
    raw_tools = payload.get("tools")
    if not isinstance(raw_tools, dict):
        raise DownloadVerificationError(f"Invalid tools manifest structure in '{path}'.")

    specs: dict[str, ToolDownloadSpec] = {}
    for tool in SUPPORTED_TOOLS:
        entry = raw_tools.get(tool)
        if not isinstance(entry, dict) or not entry.get("url"):
            raise DownloadVerificationError(f"Missing manifest entry for tool '{tool}' in '{path}'.")
        expected = entry.get("expected_sha256")
        sha_url = entry.get("sha256_url")
        cleaned_expected = str(expected).strip().lower() if expected else None
        cleaned_sha_url = str(sha_url).strip() if sha_url else None
        if cleaned_expected is not None and not _SHA256_EXACT_RE.fullmatch(cleaned_expected):
            raise DownloadVerificationError(
                f"Invalid expected_sha256 for tool '{tool}' in '{path}'."
            )
        if not cleaned_expected and not cleaned_sha_url:
            raise DownloadVerificationError(
                f"Missing checksum configuration for tool '{tool}' in '{path}'."
            )
        specs[tool] = ToolDownloadSpec(
            tool=tool,
            url=str(entry["url"]).strip(),
            expected_sha256=cleaned_expected,
            archive_type=str(entry.get("archive_type") or "zip").strip().lower(),
            version=str(entry.get("version") or "").strip(),
            sha256_url=cleaned_sha_url,
        )
    return specs


DEFAULT_TOOL_SPECS: dict[str, ToolDownloadSpec] = load_tool_manifest()


def _initial_download_state() -> dict[str, dict[str, Any]]:
    return {
        tool: {"status": "idle", "progress": "0%", "error": None, "sha256": None}
        for tool in SUPPORTED_TOOLS
    }


_DOWNLOAD_STATUS: dict[str, dict[str, Any]] = _initial_download_state()


def clear_version_cache() -> None:
    """Clear the cached binary version probes (used across isolated test runs)."""
    with _VERSION_CACHE_LOCK:
        _VERSION_CACHE.clear()


def reset_download_state() -> None:
    """Reset download status snapshots cleanly when idle (intended for tests)."""
    with _STATUS_LOCK:
        _DOWNLOAD_STATUS.clear()
        _DOWNLOAD_STATUS.update(_initial_download_state())


def get_download_lock() -> threading.Lock:
    """Return the process-wide download concurrency lock."""
    return _DOWNLOAD_LOCK


def is_download_active() -> bool:
    """Return True when a runtime tool download/installation is actively in progress."""
    if _DOWNLOAD_LOCK.locked():
        return True
    active_states = {
        "connecting",
        "starting",
        "pending",
        "downloading",
        "extracting",
        "installing",
        "verifying",
        "running",
    }
    with _STATUS_LOCK:
        return any(
            str(entry.get("status") or "").strip().lower() in active_states
            for entry in _DOWNLOAD_STATUS.values()
        )


def get_tools_root() -> Path:
    """Return `%LOCALAPPDATA%/.rjautometadata/tools` (or `RJ_TOOLS_DIR`)."""
    return get_settings().tools_dir


def get_tool_dir(tool: str) -> Path:
    """Return the AppData installation subfolder for a supported CLI tool."""
    normalized = _normalize_tool_name(tool)
    return get_tools_root() / normalized


def _normalize_tool_name(tool: str) -> str:
    cleaned = str(tool or "").strip().lower()
    if cleaned not in SUPPORTED_TOOLS:
        raise UnknownToolError(
            f"Unsupported tool '{tool}'. Supported tools: {', '.join(SUPPORTED_TOOLS)}."
        )
    return cleaned


def _discover_binary(
    path_candidates: tuple[str, ...],
    appdata_candidates: list[Path],
) -> tuple[str | None, str]:
    for cmd in path_candidates:
        found = shutil.which(cmd)
        if found:
            return found, "path"
    for candidate in appdata_candidates:
        if candidate.is_file():
            return str(candidate), "appdata"
    return None, "missing"


def get_exiftool_info() -> dict[str, Any]:
    """Return path, discovery source, and version metadata for ExifTool."""
    tool_dir = get_tool_dir("exiftool")
    resolved, source = _discover_binary(
        ("exiftool", "exiftool.exe"),
        [tool_dir / "exiftool.exe", tool_dir / "exiftool(-k).exe"],
    )
    version = probe_tool_version("exiftool", resolved) if resolved else ""
    return {
        "installed": resolved is not None,
        "path": resolved,
        "source": source,
        "version": version,
        "required": True,
    }


def get_ghostscript_info() -> dict[str, Any]:
    """Return path, discovery source, and version metadata for Ghostscript."""
    tool_dir = get_tool_dir("ghostscript")
    resolved, source = _discover_binary(
        ("gswin64c", "gswin64c.exe", "gswin32c", "gswin32c.exe", "gs"),
        [tool_dir / "bin" / "gswin64c.exe", tool_dir / "bin" / "gswin32c.exe"],
    )
    version = probe_tool_version("ghostscript", resolved) if resolved else ""
    return {
        "installed": resolved is not None,
        "path": resolved,
        "source": source,
        "version": version,
        "required": False,
    }


def get_ffmpeg_info() -> dict[str, Any]:
    """Return path, discovery source, and version metadata for FFmpeg and FFprobe."""
    tool_dir = get_tool_dir("ffmpeg")
    ffmpeg_path, source = _discover_binary(
        ("ffmpeg", "ffmpeg.exe"),
        [tool_dir / "bin" / "ffmpeg.exe"],
    )
    ffprobe_path, _ = _discover_binary(
        ("ffprobe", "ffprobe.exe"),
        [tool_dir / "bin" / "ffprobe.exe"],
    )
    version = probe_tool_version("ffmpeg", ffmpeg_path) if ffmpeg_path else ""
    return {
        "installed": ffmpeg_path is not None,
        "path": ffmpeg_path,
        "ffprobe_path": ffprobe_path,
        "source": source,
        "version": version,
        "required": False,
    }


def get_tool_path(tool: str) -> str | None:
    """Resolve executable path for a supported tool (`PATH` first, then `RJ_TOOLS_DIR`)."""
    name = _normalize_tool_name(tool)
    if name == "exiftool":
        return get_exiftool_info()["path"]
    if name == "ghostscript":
        return get_ghostscript_info()["path"]
    return get_ffmpeg_info()["path"]


def get_dependencies_status() -> dict[str, dict[str, Any]]:
    """Return discovery and version summary for ExifTool, Ghostscript, and FFmpeg."""
    return {
        "exiftool": get_exiftool_info(),
        "ghostscript": get_ghostscript_info(),
        "ffmpeg": get_ffmpeg_info(),
    }


def get_downloads_status() -> dict[str, dict[str, Any]]:
    """Return a thread-safe snapshot of current download progress per tool."""
    with _STATUS_LOCK:
        return copy.deepcopy(_DOWNLOAD_STATUS)


def _set_download_status(
    tool: str,
    *,
    status: str,
    progress: str,
    error: str | None = None,
    sha256: str | None = None,
) -> None:
    with _STATUS_LOCK:
        _DOWNLOAD_STATUS[tool] = {
            "status": status,
            "progress": progress,
            "error": error,
            "sha256": sha256,
        }


def _parse_tool_version(tool: str, raw_output: str) -> str:
    text = (raw_output or "").strip()
    if not text:
        return ""
    first_line = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")

    if tool == "exiftool":
        match = re.search(r"(\d+\.\d+(?:\.\d+)?)", first_line)
        return match.group(1) if match else first_line[:24]

    if tool == "ghostscript":
        match = re.search(r"(\d+\.\d+(?:\.\d+)?)", first_line)
        return match.group(1) if match else first_line[:24]

    match_ff = re.search(r"ffmpeg\s+version\s+(\S+)", first_line, flags=re.IGNORECASE)
    token = match_ff.group(1) if match_ff else first_line
    sem = re.match(r"^[nv]?(\d+\.\d+(?:\.\d+)?)", token, flags=re.IGNORECASE)
    if sem:
        return sem.group(1)
    date_m = re.match(r"^(\d{4}-\d{2}-\d{2})", token)
    if date_m:
        return date_m.group(1)
    return token[:24]


def probe_tool_version(tool: str, binary_path: str | None) -> str:
    """Execute bounded `--version`/`-ver` subprocess check with mtime caching."""
    name = _normalize_tool_name(tool)
    if not binary_path:
        return ""
    try:
        mtime_ns = Path(binary_path).stat().st_mtime_ns
    except OSError:
        mtime_ns = 0

    cache_key = (binary_path, mtime_ns)
    with _VERSION_CACHE_LOCK:
        cached = _VERSION_CACHE.get(cache_key)
        if cached is not None:
            return cached

    args_map = {
        "exiftool": [binary_path, "-ver"],
        "ghostscript": [binary_path, "--version"],
        "ffmpeg": [binary_path, "-version"],
    }

    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "timeout": 3,
        "check": False,
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    version_str = ""
    try:
        proc = subprocess.run(args_map[name], **kwargs)
        combined = "\n".join(part for part in (proc.stdout, proc.stderr) if part)
        version_str = _parse_tool_version(name, combined)
    except (OSError, subprocess.SubprocessError):
        version_str = ""

    with _VERSION_CACHE_LOCK:
        _VERSION_CACHE[cache_key] = version_str
    return version_str


def _safe_extract_zip(archive_path: Path, extract_root: Path) -> None:
    resolved_root = extract_root.resolve()
    with zipfile.ZipFile(archive_path, "r") as zf:
        for member in zf.infolist():
            member_path = Path(member.filename)
            if member_path.is_absolute() or ".." in member_path.parts:
                raise DownloadVerificationError(
                    f"Blocked unsafe zip member path traversal: {member.filename}"
                )
            dest = (resolved_root / member_path).resolve()
            if not dest.is_relative_to(resolved_root):
                raise DownloadVerificationError(
                    f"Blocked zip member escaping staging directory: {member.filename}"
                )
        zf.extractall(resolved_root)


def _install_exiftool_from_staging(staging_dir: Path, dest_dir: Path) -> Path:
    candidates = [
        p
        for p in staging_dir.rglob("*")
        if p.is_file() and p.name.lower() in ("exiftool.exe", "exiftool(-k).exe")
    ]
    if not candidates:
        raise DownloadVerificationError("ExifTool executable not found inside downloaded archive.")
    exe_src = candidates[0]

    tmp_target = dest_dir.parent / f".staging_install_exiftool_{os.getpid()}"
    if tmp_target.exists():
        shutil.rmtree(tmp_target, ignore_errors=True)
    tmp_target.mkdir(parents=True, exist_ok=True)
    try:
        final_exe = tmp_target / "exiftool.exe"
        shutil.copy2(exe_src, final_exe)

        sibling_files = exe_src.parent / "exiftool_files"
        if sibling_files.is_dir():
            shutil.copytree(sibling_files, tmp_target / "exiftool_files", dirs_exist_ok=True)

        if dest_dir.exists():
            shutil.rmtree(dest_dir, ignore_errors=True)
        tmp_target.replace(dest_dir)
    except Exception:
        shutil.rmtree(tmp_target, ignore_errors=True)
        raise
    return dest_dir / "exiftool.exe"


def _install_ghostscript_from_staging(staging_dir: Path, dest_dir: Path) -> Path:
    exe_candidates = [
        p
        for p in staging_dir.rglob("*")
        if p.is_file() and p.name.lower() in ("gswin64c.exe", "gswin32c.exe")
    ]
    if not exe_candidates:
        raise DownloadVerificationError(
            "Ghostscript console executable (gswin64c.exe) not found inside archive."
        )
    exe_candidates.sort(key=lambda p: 0 if p.name.lower() == "gswin64c.exe" else 1)
    exe_src = exe_candidates[0]

    tmp_target = dest_dir.parent / f".staging_install_ghostscript_{os.getpid()}"
    if tmp_target.exists():
        shutil.rmtree(tmp_target, ignore_errors=True)
    bin_dir = tmp_target / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    try:
        shutil.copy2(exe_src, bin_dir / exe_src.name)
        for dll_name in ("gsdll64.dll", "gsdll32.dll"):
            dll_src = exe_src.parent / dll_name
            if dll_src.is_file():
                shutil.copy2(dll_src, bin_dir / dll_name)

        for sub_name in ("lib", "Resource", "iccprofiles"):
            sub_dir = exe_src.parent.parent / sub_name
            if sub_dir.is_dir():
                shutil.copytree(sub_dir, tmp_target / sub_name, dirs_exist_ok=True)

        if dest_dir.exists():
            shutil.rmtree(dest_dir, ignore_errors=True)
        tmp_target.replace(dest_dir)
    except Exception:
        shutil.rmtree(tmp_target, ignore_errors=True)
        raise
    return dest_dir / "bin" / exe_src.name


def _install_ffmpeg_from_staging(staging_dir: Path, dest_dir: Path) -> Path:
    ffmpeg_candidates = [
        p for p in staging_dir.rglob("*") if p.is_file() and p.name.lower() == "ffmpeg.exe"
    ]
    if not ffmpeg_candidates:
        raise DownloadVerificationError("ffmpeg.exe not found inside downloaded archive.")
    ffmpeg_src = ffmpeg_candidates[0]

    ffprobe_candidates = [
        p for p in staging_dir.rglob("*") if p.is_file() and p.name.lower() == "ffprobe.exe"
    ]

    tmp_target = dest_dir.parent / f".staging_install_ffmpeg_{os.getpid()}"
    if tmp_target.exists():
        shutil.rmtree(tmp_target, ignore_errors=True)
    bin_dir = tmp_target / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    try:
        shutil.copy2(ffmpeg_src, bin_dir / "ffmpeg.exe")
        if ffprobe_candidates:
            shutil.copy2(ffprobe_candidates[0], bin_dir / "ffprobe.exe")

        if dest_dir.exists():
            shutil.rmtree(dest_dir, ignore_errors=True)
        tmp_target.replace(dest_dir)
    except Exception:
        shutil.rmtree(tmp_target, ignore_errors=True)
        raise
    return dest_dir / "bin" / "ffmpeg.exe"


def _fetch_remote_sha256(
    sha256_url: str,
    *,
    transport: httpx.BaseTransport | None = None,
) -> str:
    """Fetch a companion SHA-256 digest file over SSRF-validated HTTPS URLs."""
    use_dns = transport is None
    current_url = validate_ai_base_url(sha256_url, allow_local_llm=False, resolve_dns=use_dns)
    client_kwargs: dict[str, Any] = {
        "follow_redirects": False,
        "timeout": httpx.Timeout(20.0),
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    with httpx.Client(**client_kwargs) as client:
        for _ in range(_MAX_REDIRECTS + 1):
            validate_ai_base_url(current_url, allow_local_llm=False, resolve_dns=use_dns)
            resp = client.get(current_url)
            next_url = assert_safe_redirect(resp, allow_local_llm=False, resolve_dns=use_dns)
            if next_url:
                current_url = next_url
                continue
            resp.raise_for_status()
            match = _SHA256_HEX_RE.search(resp.text or "")
            if not match:
                raise DownloadVerificationError(
                    f"Companion checksum endpoint '{current_url}' did not contain a valid SHA-256 hex digest."
                )
            return match.group(1).lower()

    raise DownloadVerificationError(
        f"Exceeded redirect limit fetching companion checksum from '{sha256_url}'."
    )


def _find_system_7z() -> Path | None:
    """Locate an existing 7z.exe binary on PATH or standard Windows install locations."""
    for cmd in ("7z", "7z.exe"):
        found = shutil.which(cmd)
        if found and Path(found).is_file():
            return Path(found)
    for env_key in ("ProgramFiles", "ProgramFiles(x86)"):
        root = (os.environ.get(env_key) or "").strip()
        if root:
            candidate = Path(root) / "7-Zip" / "7z.exe"
            if candidate.is_file():
                return candidate
    return None


_MSIEXEC_FORBIDDEN_CHARS: tuple[str, ...] = ('"', "%", "\r", "\n", "\x00")
_MSIEXEC_MAX_DIAGNOSTIC_CHARS = 240
_MSIEXEC_EXIT_CODE_HINTS: dict[int, str] = {
    1639: "invalid command-line argument or unsupported path quoting",
    1618: "another Windows Installer operation is already in progress; wait for it to finish and retry",
    1603: "fatal Windows Installer extraction error; verify disk space, permissions, or antivirus exclusions",
}


def _build_msiexec_admin_command(
    msi_path: Path,
    target_dir: Path,
    *,
    is_windows: bool | None = None,
) -> str | list[str]:
    """Build a safe ``msiexec /a`` command with inner ``TARGETDIR="..."`` quoting on Windows."""
    windows_mode = (os.name == "nt") if is_windows is None else bool(is_windows)
    msi_str = os.path.normpath(str(msi_path.resolve())).rstrip("\\/")
    target_str = os.path.normpath(str(target_dir.resolve())).rstrip("\\/")

    if not msi_str or not target_str or re.fullmatch(r"[A-Za-z]:", target_str):
        raise DownloadVerificationError(
            "Invalid msiexec extraction path: empty or drive-root target directory is not allowed."
        )
    for label, raw_value in (("MSI path", msi_str), ("TARGETDIR", target_str)):
        if any(ch in raw_value for ch in _MSIEXEC_FORBIDDEN_CHARS):
            raise DownloadVerificationError(
                f"Unsupported character in {label} for msiexec extraction; quotes, percent signs, and control characters are not allowed."
            )

    if windows_mode:
        return f'msiexec /a "{msi_str}" /qn TARGETDIR="{target_str}"'
    return ["msiexec", "/a", msi_str, "/qn", f"TARGETDIR={target_str}"]


def _truncate_diagnostic_output(
    text: str | None,
    max_chars: int = _MSIEXEC_MAX_DIAGNOSTIC_CHARS,
) -> str:
    cleaned = re.sub(r"\s+", " ", (text or "").replace("\x00", "")).strip()
    if not cleaned:
        return ""
    if len(cleaned) > max_chars:
        return f"{cleaned[: max_chars - 3].rstrip()}..."
    return cleaned


def _format_msiexec_failure(
    returncode: int,
    stderr: str | None = None,
    stdout: str | None = None,
) -> str:
    hint = _MSIEXEC_EXIT_CODE_HINTS.get(returncode)
    base = (
        f"msiexec exited with code {returncode} ({hint}) while unpacking 7-Zip helper."
        if hint
        else f"msiexec exited with code {returncode} while unpacking 7-Zip helper."
    )
    detail = _truncate_diagnostic_output(stderr) or _truncate_diagnostic_output(stdout)
    if detail:
        return f"{base} Diagnostics: {detail}"
    return base


def _resolve_7z_extractor(
    work_dir: Path,
    *,
    transport: httpx.BaseTransport | None = None,
) -> Path:
    """Return system 7z.exe or unpack pinned 7-Zip MSI unelevated via msiexec /a."""
    existing = _find_system_7z()
    if existing is not None:
        return existing

    msi_path = work_dir / "7z.msi"
    actual_sha = _stream_download_archive(
        _SEVEN_ZIP_MSI_SPEC,
        msi_path,
        progress_cb=None,
        transport=transport,
    )
    if actual_sha != _SEVEN_ZIP_MSI_SPEC.expected_sha256:
        raise DownloadVerificationError(
            f"SHA-256 checksum mismatch for 7-Zip helper: expected {_SEVEN_ZIP_MSI_SPEC.expected_sha256}, got {actual_sha}."
        )

    extract_7z_dir = work_dir / "7z"
    extract_7z_dir.mkdir(parents=True, exist_ok=True)
    msi_cmd = _build_msiexec_admin_command(msi_path, extract_7z_dir)
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "timeout": 90,
        "check": False,
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.run(msi_cmd, **kwargs)
    except (OSError, subprocess.SubprocessError) as exc:
        raise DownloadVerificationError(
            f"Failed to unpack 7-Zip helper for Ghostscript extraction: {exc}"
        ) from exc

    if proc.returncode != 0:
        raise DownloadVerificationError(
            _format_msiexec_failure(proc.returncode, proc.stderr, proc.stdout)
        )

    candidates = [
        p for p in extract_7z_dir.rglob("*") if p.is_file() and p.name.lower() == "7z.exe"
    ]
    if not candidates:
        raise DownloadVerificationError("7z.exe was not found after unpacking 7-Zip MSI.")
    return candidates[0]


def _install_ghostscript_from_exe(
    installer_path: Path,
    dest_dir: Path,
    *,
    transport: httpx.BaseTransport | None = None,
) -> Path:
    """Extract Ghostscript binaries from the verified NSIS .exe without UAC elevation."""
    with tempfile.TemporaryDirectory(prefix="rjam_gs_extract_", dir=str(installer_path.parent)) as tmp_dir:
        work_path = Path(tmp_dir)
        extract_dir = work_path / "staging"
        extract_dir.mkdir(parents=True, exist_ok=True)
        seven_zip = _resolve_7z_extractor(work_path, transport=transport)

        kwargs: dict[str, Any] = {
            "capture_output": True,
            "text": True,
            "timeout": 180,
            "check": False,
        }
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            proc = subprocess.run(
                [str(seven_zip), "x", "-y", f"-o{extract_dir}", str(installer_path)],
                **kwargs,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise DownloadVerificationError(f"Ghostscript extraction failed: {exc}") from exc

        if proc.returncode != 0:
            raise DownloadVerificationError(
                f"Ghostscript archive extraction exited with code {proc.returncode}."
            )

        return _install_ghostscript_from_staging(extract_dir, dest_dir)


def _stream_download_archive(
    spec: ToolDownloadSpec,
    archive_path: Path,
    *,
    progress_cb: Callable[[str], None] | None = None,
    transport: httpx.BaseTransport | None = None,
) -> str:
    use_dns = transport is None
    current_url = validate_ai_base_url(spec.url, allow_local_llm=False, resolve_dns=use_dns)
    digest = hashlib.sha256()

    client_kwargs: dict[str, Any] = {
        "follow_redirects": False,
        "timeout": httpx.Timeout(30.0, read=120.0),
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    with httpx.Client(**client_kwargs) as client:
        for _ in range(_MAX_REDIRECTS + 1):
            validate_ai_base_url(current_url, allow_local_llm=False, resolve_dns=use_dns)
            with client.stream("GET", current_url) as resp:
                next_url = assert_safe_redirect(resp, allow_local_llm=False, resolve_dns=use_dns)
                if next_url:
                    current_url = next_url
                    continue

                resp.raise_for_status()
                content_len_hdr = resp.headers.get("content-length")
                total_bytes = int(content_len_hdr) if content_len_hdr and content_len_hdr.isdigit() else 0
                downloaded = 0
                last_pct = 0.0
                if progress_cb:
                    progress_cb("0%")

                with open(archive_path, "wb") as out_fh:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if not chunk:
                            continue
                        out_fh.write(chunk)
                        digest.update(chunk)
                        downloaded += len(chunk)
                        if progress_cb and total_bytes > 0:
                            pct = min(95.0, (downloaded / total_bytes) * 95.0)
                            if pct >= last_pct:
                                last_pct = pct
                                progress_cb(f"{pct:.1f}%")

                if downloaded == 0:
                    raise DownloadVerificationError(
                        f"Downloaded archive for {spec.tool} is empty."
                    )
                return digest.hexdigest()

    raise DownloadVerificationError(f"Exceeded redirect limit downloading {spec.tool}.")


def download_tool(
    tool: str,
    *,
    spec: ToolDownloadSpec | None = None,
    expected_sha256: str | None = None,
    transport: httpx.BaseTransport | None = None,
) -> dict[str, Any]:
    """Download, verify SHA-256, safely extract/install, and register a CLI tool."""
    name = _normalize_tool_name(tool)
    active_spec = spec or DEFAULT_TOOL_SPECS[name]
    archive_type = (active_spec.archive_type or "zip").strip().lower()

    tools_root = get_tools_root()
    tools_root.mkdir(parents=True, exist_ok=True)
    dest_dir = get_tool_dir(name)

    _set_download_status(name, status="connecting", progress="0%", error=None, sha256=None)

    with tempfile.TemporaryDirectory(prefix=f"rjam_dl_{name}_", dir=str(tools_root)) as tmp_dir:
        tmp_path = Path(tmp_dir)
        archive_path = tmp_path / f"{name}.{archive_type}"
        staging_dir = tmp_path / "staging"
        staging_dir.mkdir(parents=True, exist_ok=True)

        try:
            if expected_sha256:
                required_sha = expected_sha256.strip().lower()
            elif active_spec.expected_sha256:
                required_sha = active_spec.expected_sha256.strip().lower()
            elif active_spec.sha256_url:
                required_sha = _fetch_remote_sha256(active_spec.sha256_url, transport=transport)
            else:
                required_sha = None

            if not required_sha:
                raise DownloadVerificationError(
                    f"Refusing to download {name}: no SHA-256 checksum configured."
                )
            if not _SHA256_EXACT_RE.fullmatch(required_sha):
                raise DownloadVerificationError(
                    f"Invalid SHA-256 checksum configured for {name}."
                )

            actual_sha256 = _stream_download_archive(
                active_spec,
                archive_path,
                progress_cb=lambda pct: _set_download_status(
                    name, status="downloading", progress=pct, error=None
                ),
                transport=transport,
            )

            if actual_sha256 != required_sha:
                raise DownloadVerificationError(
                    f"SHA-256 checksum mismatch for {name}: expected {required_sha}, got {actual_sha256}."
                )

            if archive_type == "zip":
                _set_download_status(
                    name,
                    status="extracting",
                    progress="96%",
                    error=None,
                    sha256=actual_sha256,
                )
                _safe_extract_zip(archive_path, staging_dir)

                installers = {
                    "exiftool": _install_exiftool_from_staging,
                    "ghostscript": _install_ghostscript_from_staging,
                    "ffmpeg": _install_ffmpeg_from_staging,
                }
                installed_exe = installers[name](staging_dir, dest_dir)
            elif archive_type == "exe" and name == "ghostscript":
                _set_download_status(
                    name,
                    status="extracting",
                    progress="96%",
                    error=None,
                    sha256=actual_sha256,
                )
                installed_exe = _install_ghostscript_from_exe(
                    archive_path,
                    dest_dir,
                    transport=transport,
                )
            else:
                raise DownloadVerificationError(
                    f"Unsupported installer archive type '{archive_type}' for '{name}'."
                )

            clear_version_cache()
            version = probe_tool_version(name, str(installed_exe))

            _set_download_status(
                name,
                status="installed",
                progress="100%",
                error=None,
                sha256=actual_sha256,
            )
            emit_system_log(
                f"Installed runtime tool '{name}' into '{installed_exe}' sha256={actual_sha256[:12]}",
                level="INFO",
            )
            return {
                "status": "installed",
                "tool": name,
                "path": str(installed_exe),
                "version": version,
                "sha256": actual_sha256,
            }
        except Exception as exc:
            _set_download_status(
                name,
                status="failed",
                progress="0%",
                error=str(exc),
                sha256=None,
            )
            raise


def start_background_download(
    tool: str,
    background_tasks: Any,
    *,
    force: bool = False,
) -> dict[str, Any]:
    """Acquire download_lock and schedule non-blocking runtime tool installation."""
    name = _normalize_tool_name(tool)

    def _worker() -> None:
        try:
            download_tool(name)
        except Exception as exc:
            emit_system_log(f"Tool download failed for '{name}': {exc}", level="ERROR")
        finally:
            if _DOWNLOAD_LOCK.locked():
                _DOWNLOAD_LOCK.release()

    with LIFECYCLE_LOCK:
        if _DOWNLOAD_LOCK.locked():
            raise DownloadConflictError(
                "Another tool download is already in progress. Please wait for it to finish."
            )

        existing = get_dependencies_status()[name]
        if existing["installed"] and not force:
            return {
                "status": "already_installed",
                "tool": name,
                "path": existing["path"],
                "source": existing["source"],
                "version": existing["version"],
            }

        if not _DOWNLOAD_LOCK.acquire(blocking=False):
            raise DownloadConflictError(
                "Another tool download is already in progress. Please wait for it to finish."
            )

        _set_download_status(name, status="connecting", progress="0%", error=None, sha256=None)

        try:
            background_tasks.add_task(_worker)
        except Exception:
            if _DOWNLOAD_LOCK.locked():
                _DOWNLOAD_LOCK.release()
            raise

    return {
        "status": "started",
        "tool": name,
        "message": f"Download started for {name}.",
    }

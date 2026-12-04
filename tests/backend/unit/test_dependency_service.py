"""Unit tests for Sub-Phase 1.3: on-demand runtime tool discovery and verified downloads."""

from __future__ import annotations

import hashlib
import io
import json
import shutil
import subprocess
import threading
import zipfile
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.services import dependency_service


def _build_zip_bytes(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, content in entries.items():
            zf.writestr(arcname, content)
    return buf.getvalue()


@pytest.fixture(autouse=True)
def _clean_tool_caches(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    dependency_service.clear_version_cache()
    dependency_service.reset_download_state()
    tools_dir = tmp_path / "tools"
    monkeypatch.setenv("RJ_TOOLS_DIR", str(tools_dir))
    yield
    dependency_service.clear_version_cache()
    dependency_service.reset_download_state()


def test_system_tool_endpoints_require_bridge_auth(unauth_client: TestClient) -> None:
    assert unauth_client.get("/api/system/dependencies").status_code == 401
    assert unauth_client.get("/api/system/downloads/status").status_code == 401
    assert unauth_client.post("/api/system/tools/exiftool/download").status_code == 401

    bad_hdr = {"X-Bridge-Token": "invalid"}
    assert unauth_client.get("/api/system/dependencies", headers=bad_hdr).status_code == 403
    assert unauth_client.get("/api/system/downloads/status", headers=bad_hdr).status_code == 403
    assert (
        unauth_client.post("/api/system/tools/exiftool/download", headers=bad_hdr).status_code == 403
    )


def test_tool_discovery_prefers_path_then_appdata_and_parses_versions(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    tools_dir = tmp_path / "tools"
    (tools_dir / "exiftool").mkdir(parents=True)
    (tools_dir / "exiftool" / "exiftool.exe").write_bytes(b"appdata-exif")
    (tools_dir / "ghostscript" / "bin").mkdir(parents=True)
    (tools_dir / "ghostscript" / "bin" / "gswin64c.exe").write_bytes(b"appdata-gs")
    (tools_dir / "ffmpeg" / "bin").mkdir(parents=True)
    (tools_dir / "ffmpeg" / "bin" / "ffmpeg.exe").write_bytes(b"appdata-ffmpeg")
    (tools_dir / "ffmpeg" / "bin" / "ffprobe.exe").write_bytes(b"appdata-ffprobe")

    # Case 1: exiftool resolved on PATH, others fall back to AppData tools_dir
    def fake_which(cmd: str):
        if cmd in ("exiftool", "exiftool.exe"):
            return "C:/System/Tools/exiftool.exe"
        return None

    def fake_run(cmd_args, **kwargs):
        exe = cmd_args[0].lower()
        if "exiftool" in exe:
            return SimpleNamespace(stdout="13.25\n", stderr="")
        if "gswin" in exe:
            return SimpleNamespace(stdout="10.05.0\n", stderr="")
        if "ffmpeg" in exe:
            return SimpleNamespace(stdout="ffmpeg version 7.1-essentials_build\n", stderr="")
        return SimpleNamespace(stdout="", stderr="")

    monkeypatch.setattr(shutil, "which", fake_which)
    monkeypatch.setattr(subprocess, "run", fake_run)

    deps = dependency_service.get_dependencies_status()
    assert deps["exiftool"]["installed"] is True
    assert deps["exiftool"]["source"] == "path"
    assert deps["exiftool"]["path"] == "C:/System/Tools/exiftool.exe"
    assert deps["exiftool"]["version"] == "13.25"

    assert deps["ghostscript"]["installed"] is True
    assert deps["ghostscript"]["source"] == "appdata"
    assert deps["ghostscript"]["version"] == "10.05.0"

    assert deps["ffmpeg"]["installed"] is True
    assert deps["ffmpeg"]["source"] == "appdata"
    assert deps["ffmpeg"]["ffprobe_path"] is not None
    assert deps["ffmpeg"]["version"] == "7.1"


def test_tool_discovery_reports_missing_when_absent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    deps = dependency_service.get_dependencies_status()
    assert deps["exiftool"]["installed"] is False
    assert deps["exiftool"]["source"] == "missing"
    assert deps["ghostscript"]["installed"] is False
    assert deps["ffmpeg"]["installed"] is False


@pytest.mark.parametrize(
    ("tool", "zip_entries", "expected_rel"),
    [
        (
            "exiftool",
            {
                "exiftool-13.25_64/exiftool(-k).exe": b"exif-exe-data",
                "exiftool-13.25_64/exiftool_files/perl5.dll": b"perl-runtime",
            },
            "exiftool/exiftool.exe",
        ),
        (
            "ghostscript",
            {
                "gs10050w64/bin/gswin64c.exe": b"gs-exe-data",
                "gs10050w64/bin/gsdll64.dll": b"gs-dll-data",
            },
            "ghostscript/bin/gswin64c.exe",
        ),
        (
            "ffmpeg",
            {
                "ffmpeg-7.1-essentials_build/bin/ffmpeg.exe": b"ffmpeg-exe-data",
                "ffmpeg-7.1-essentials_build/bin/ffprobe.exe": b"ffprobe-exe-data",
            },
            "ffmpeg/bin/ffmpeg.exe",
        ),
    ],
)
def test_download_tool_verifies_sha256_and_extracts_cleanly(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    tool: str,
    zip_entries: dict[str, bytes],
    expected_rel: str,
) -> None:
    payload = _build_zip_bytes(zip_entries)
    expected_sha = hashlib.sha256(payload).hexdigest()

    transport = httpx.MockTransport(
        lambda request: httpx.Response(
            200,
            headers={"Content-Length": str(len(payload))},
            content=payload,
            request=request,
        )
    )
    monkeypatch.setattr(
        dependency_service,
        "probe_tool_version",
        lambda _tool, _path: "1.0.0",
    )

    spec = dependency_service.ToolDownloadSpec(
        tool=tool,
        url=f"https://downloads.example.com/{tool}.zip",
        expected_sha256=expected_sha,
    )
    result = dependency_service.download_tool(tool, spec=spec, transport=transport)

    assert result["status"] == "installed"
    assert result["sha256"] == expected_sha
    installed_file = tmp_path / "tools" / expected_rel
    assert installed_file.is_file()
    status_snapshot = dependency_service.get_downloads_status()[tool]
    assert status_snapshot["status"] == "installed"
    assert status_snapshot["progress"] == "100%"


def test_download_tool_rejects_bad_sha256_zip_slip_and_unsafe_redirects(
    tmp_path: Path,
) -> None:
    payload = _build_zip_bytes({"exiftool.exe": b"binary-bytes"})
    transport = httpx.MockTransport(
        lambda request: httpx.Response(
            200,
            headers={"Content-Length": str(len(payload))},
            content=payload,
            request=request,
        )
    )

    # 1. SHA-256 mismatch aborts cleanly without leaving binary installed
    bad_sha_spec = dependency_service.ToolDownloadSpec(
        tool="exiftool",
        url="https://downloads.example.com/exiftool.zip",
        expected_sha256="0" * 64,
    )
    with pytest.raises(dependency_service.DownloadVerificationError, match="checksum mismatch"):
        dependency_service.download_tool("exiftool", spec=bad_sha_spec, transport=transport)
    assert not (tmp_path / "tools" / "exiftool" / "exiftool.exe").exists()
    assert dependency_service.get_downloads_status()["exiftool"]["status"] == "failed"

    # 2. Zip Slip path traversal is rejected
    evil_zip = _build_zip_bytes({"../../outside.exe": b"pwn"})
    evil_transport = httpx.MockTransport(
        lambda request: httpx.Response(200, content=evil_zip, request=request)
    )
    with pytest.raises(dependency_service.DownloadVerificationError, match="path traversal"):
        dependency_service.download_tool(
            "exiftool",
            spec=dependency_service.ToolDownloadSpec(
                tool="exiftool",
                url="https://downloads.example.com/evil.zip",
                expected_sha256=hashlib.sha256(evil_zip).hexdigest(),
            ),
            transport=evil_transport,
        )

    # 3. Redirect to internal/metadata address is blocked by SSRF guard
    redirect_transport = httpx.MockTransport(
        lambda request: httpx.Response(
            302,
            headers={"Location": "http://169.254.169.254/latest/meta-data/"},
            request=request,
        )
    )
    with pytest.raises(ValueError, match="Blocked"):
        dependency_service.download_tool(
            "ffmpeg",
            spec=dependency_service.ToolDownloadSpec(
                tool="ffmpeg",
                url="https://downloads.example.com/ffmpeg.zip",
                expected_sha256="a" * 64,
            ),
            transport=redirect_transport,
        )


def test_download_endpoints_handle_unknown_already_installed_and_409_conflict(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)

    deps_resp = client.get("/api/system/dependencies")
    assert deps_resp.status_code == 200
    assert set(deps_resp.json().keys()) == {"exiftool", "ghostscript", "ffmpeg"}

    # Unknown tool -> 400
    unknown = client.post("/api/system/tools/imagemagick/download")
    assert unknown.status_code == 400

    # Active lock contention -> 409 Conflict
    lock = dependency_service.get_download_lock()
    acquired = lock.acquire(blocking=False)
    assert acquired is True
    try:
        conflict = client.post("/api/system/tools/exiftool/download")
        assert conflict.status_code == 409
        assert "already in progress" in conflict.json()["detail"].lower()
    finally:
        lock.release()

    # Already installed -> 200 already_installed
    monkeypatch.setattr(
        shutil,
        "which",
        lambda cmd: "C:/Bin/exiftool.exe" if "exiftool" in cmd else None,
    )
    monkeypatch.setattr(
        dependency_service,
        "probe_tool_version",
        lambda _t, _p: "13.25",
    )
    already = client.post("/api/system/tools/exiftool/download")
    assert already.status_code == 200
    assert already.json()["status"] == "already_installed"

    # Successful start + background task completion via force=true
    monkeypatch.setattr(shutil, "which", lambda _cmd: None)
    started_event = threading.Event()

    def fake_download_tool(tool_name: str, **_kwargs):
        dependency_service._set_download_status(
            tool_name,
            status="installed",
            progress="100%",
            error=None,
            sha256="abc123",
        )
        started_event.set()
        return {"status": "installed", "tool": tool_name}

    monkeypatch.setattr(dependency_service, "download_tool", fake_download_tool)
    started = client.post("/api/system/tools/ffmpeg/download?force=true")
    assert started.status_code == 200
    assert started.json()["status"] == "started"
    assert started_event.is_set()

    status_resp = client.get("/api/system/downloads/status")
    assert status_resp.status_code == 200
    assert status_resp.json()["ffmpeg"]["status"] == "installed"
    assert not lock.locked()


def test_load_tool_manifest_contains_verified_stable_specs() -> None:
    specs = dependency_service.load_tool_manifest()
    assert set(specs.keys()) == {"exiftool", "ghostscript", "ffmpeg"}
    assert specs["exiftool"].version == "13.64"
    assert specs["exiftool"].archive_type == "zip"
    assert specs["exiftool"].expected_sha256 is not None
    assert len(specs["exiftool"].expected_sha256) == 64

    assert specs["ghostscript"].version == "10.08.0"
    assert specs["ghostscript"].archive_type == "exe"
    assert specs["ghostscript"].expected_sha256 is not None
    assert len(specs["ghostscript"].expected_sha256) == 64

    assert specs["ffmpeg"].version == "9.1"
    assert specs["ffmpeg"].archive_type == "zip"
    assert specs["ffmpeg"].expected_sha256 is not None
    assert len(specs["ffmpeg"].expected_sha256) == 64
    assert specs["ffmpeg"].sha256_url is None
    assert specs["ffmpeg"].url.startswith("https://")


def test_download_tool_fails_closed_when_checksum_missing(tmp_path: Path) -> None:
    http_calls = 0

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        nonlocal http_calls
        http_calls += 1
        return httpx.Response(200, content=b"unused", request=request)

    transport = httpx.MockTransport(fail_if_called)

    # 1. Missing both expected_sha256 and sha256_url fails closed before any download
    with pytest.raises(
        dependency_service.DownloadVerificationError,
        match="no SHA-256 checksum configured",
    ):
        dependency_service.download_tool(
            "ffmpeg",
            spec=dependency_service.ToolDownloadSpec(
                tool="ffmpeg",
                url="https://downloads.example.com/ffmpeg.zip",
            ),
            transport=transport,
        )
    assert http_calls == 0
    assert dependency_service.get_downloads_status()["ffmpeg"]["status"] == "failed"

    # 2. Malformed expected_sha256 fails closed before any download
    with pytest.raises(
        dependency_service.DownloadVerificationError,
        match="Invalid SHA-256 checksum",
    ):
        dependency_service.download_tool(
            "ffmpeg",
            spec=dependency_service.ToolDownloadSpec(
                tool="ffmpeg",
                url="https://downloads.example.com/ffmpeg.zip",
                expected_sha256="not-a-valid-sha256",
            ),
            transport=transport,
        )
    assert http_calls == 0

    # 3. Manifest loader rejects entries missing checksums
    bad_manifest = tmp_path / "bad_tools_manifest.json"
    bad_manifest.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "tools": {
                    "exiftool": {
                        "version": "13.64",
                        "url": "https://example.com/exiftool.zip",
                        "expected_sha256": "a" * 64,
                        "sha256_url": None,
                        "archive_type": "zip",
                    },
                    "ghostscript": {
                        "version": "10.08.0",
                        "url": "https://example.com/gs.exe",
                        "expected_sha256": "b" * 64,
                        "sha256_url": None,
                        "archive_type": "exe",
                    },
                    "ffmpeg": {
                        "version": "9.1",
                        "url": "https://example.com/ffmpeg.zip",
                        "expected_sha256": None,
                        "sha256_url": None,
                        "archive_type": "zip",
                    },
                },
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(
        dependency_service.DownloadVerificationError,
        match="Missing checksum configuration",
    ):
        dependency_service.load_tool_manifest(bad_manifest)


def test_download_tool_verifies_companion_sha256_url(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    zip_bytes = _build_zip_bytes({"ffmpeg-essentials/bin/ffmpeg.exe": b"ffmpeg-binary"})
    real_sha = hashlib.sha256(zip_bytes).hexdigest()

    def handler_ok(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".sha256"):
            return httpx.Response(200, text=f"{real_sha}  ffmpeg.zip\n", request=request)
        return httpx.Response(
            200,
            headers={"Content-Length": str(len(zip_bytes))},
            content=zip_bytes,
            request=request,
        )

    monkeypatch.setattr(dependency_service, "probe_tool_version", lambda _t, _p: "7.1")
    spec = dependency_service.ToolDownloadSpec(
        tool="ffmpeg",
        url="https://downloads.example.com/ffmpeg.zip",
        sha256_url="https://downloads.example.com/ffmpeg.zip.sha256",
        archive_type="zip",
    )
    res = dependency_service.download_tool(
        "ffmpeg",
        spec=spec,
        transport=httpx.MockTransport(handler_ok),
    )
    assert res["status"] == "installed"
    assert res["sha256"] == real_sha
    assert (tmp_path / "tools" / "ffmpeg" / "bin" / "ffmpeg.exe").is_file()

    def handler_mismatch(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".sha256"):
            return httpx.Response(200, text="a" * 64, request=request)
        return httpx.Response(200, content=zip_bytes, request=request)

    with pytest.raises(dependency_service.DownloadVerificationError, match="checksum mismatch"):
        dependency_service.download_tool(
            "ffmpeg",
            spec=spec,
            transport=httpx.MockTransport(handler_mismatch),
        )


def test_ghostscript_exe_silent_installer_runs_safely(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    exe_payload = b"MZ-fake-ghostscript-installer"
    exe_sha = hashlib.sha256(exe_payload).hexdigest()
    transport = httpx.MockTransport(
        lambda request: httpx.Response(200, content=exe_payload, request=request)
    )

    recorded_cmds = []

    def fake_run_ok(cmd, **kwargs):
        recorded_cmds.append((cmd, kwargs))
        dest_bin = tmp_path / "tools" / "ghostscript" / "bin"
        dest_bin.mkdir(parents=True, exist_ok=True)
        (dest_bin / "gswin64c.exe").write_bytes(b"installed-gs")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run_ok)
    monkeypatch.setattr(dependency_service, "probe_tool_version", lambda _t, _p: "10.08.0")

    spec = dependency_service.ToolDownloadSpec(
        tool="ghostscript",
        url="https://downloads.example.com/gs10080w64.exe",
        expected_sha256=exe_sha,
        archive_type="exe",
        version="10.08.0",
    )
    result = dependency_service.download_tool("ghostscript", spec=spec, transport=transport)
    assert result["status"] == "installed"
    assert result["version"] == "10.08.0"
    assert Path(result["path"]).is_file()
    cmd_invoked = recorded_cmds[0][0]
    cmd_text = cmd_invoked if isinstance(cmd_invoked, str) else " ".join(cmd_invoked)
    assert "/S" in cmd_text
    assert f"/D={tmp_path / 'tools' / 'ghostscript'}" in cmd_text
    assert '"/D=' not in cmd_text

    # Non-zero exit code from NSIS installer raises DownloadVerificationError
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda _cmd, **_kwargs: SimpleNamespace(returncode=2, stdout="", stderr="err"),
    )
    with pytest.raises(dependency_service.DownloadVerificationError, match="exited with code 2"):
        dependency_service.download_tool("ghostscript", spec=spec, transport=transport)


def test_live_download_enforces_dns_resolution_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import socket

    def fake_private_dns(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_private_dns)
    spec = dependency_service.ToolDownloadSpec(
        tool="exiftool",
        url="https://rebinding.example.com/exiftool.zip",
        expected_sha256="a" * 64,
    )
    with pytest.raises(ValueError, match="Blocked"):
        dependency_service.download_tool("exiftool", spec=spec, transport=None)


def test_staging_install_failure_cleans_up_temp_staging_dir(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    zip_bytes = _build_zip_bytes({"exiftool.exe": b"exif-bytes"})
    expected_sha = hashlib.sha256(zip_bytes).hexdigest()
    transport = httpx.MockTransport(
        lambda request: httpx.Response(200, content=zip_bytes, request=request)
    )

    def fail_copytree(*_args, **_kwargs):
        raise OSError("Simulated copy failure")

    # Test with exiftool_files dir present or replace failure via Path.replace
    real_replace = Path.replace

    def fail_replace(self: Path, target: Path) -> Path:
        if ".staging_install_" in self.name:
            raise OSError("Simulated replace lock error")
        return real_replace(self, target)

    monkeypatch.setattr(Path, "replace", fail_replace)
    monkeypatch.setattr(shutil, "copytree", fail_copytree)
    spec = dependency_service.ToolDownloadSpec(
        tool="exiftool",
        url="https://downloads.example.com/exiftool.zip",
        expected_sha256=expected_sha,
    )
    with pytest.raises(OSError, match="Simulated replace lock error"):
        dependency_service.download_tool("exiftool", spec=spec, transport=transport)

    tools_dir = tmp_path / "tools"
    leftovers = [p for p in tools_dir.iterdir() if p.name.startswith(".staging_install_")]
    assert leftovers == []

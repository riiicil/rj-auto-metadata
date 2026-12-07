"""Unit tests for Sub-Phase 1.3: on-demand runtime tool discovery and verified downloads."""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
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


def test_ghostscript_exe_extracts_unelevated_with_system_or_msi_7zip(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    exe_payload = b"MZ-fake-ghostscript-installer"
    exe_sha = hashlib.sha256(exe_payload).hexdigest()
    msi_payload = b"MSI-fake-7zip-payload"
    expected_msi_sha = hashlib.sha256(msi_payload).hexdigest()
    monkeypatch.setattr(
        dependency_service,
        "_SEVEN_ZIP_MSI_SPEC",
        dependency_service.ToolDownloadSpec(
            tool="7zip",
            url="https://www.7-zip.org/a/7z2409-x64.msi",
            expected_sha256=expected_msi_sha,
            archive_type="msi",
            version="24.09",
        ),
    )

    def handle_request(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".msi"):
            return httpx.Response(200, content=msi_payload, request=request)
        return httpx.Response(200, content=exe_payload, request=request)

    transport = httpx.MockTransport(handle_request)
    spec = dependency_service.ToolDownloadSpec(
        tool="ghostscript",
        url="https://downloads.example.com/gs10080w64.exe",
        expected_sha256=exe_sha,
        archive_type="exe",
        version="10.08.0",
    )

    # 1. System 7z present -> extracts directly without downloading 7z.msi
    fake_7z = tmp_path / "sys7z" / "7z.exe"
    fake_7z.parent.mkdir(parents=True, exist_ok=True)
    fake_7z.write_bytes(b"7z-exe")
    monkeypatch.setattr(dependency_service, "_find_system_7z", lambda: fake_7z)
    monkeypatch.setattr(dependency_service, "probe_tool_version", lambda _t, _p: "10.08.0")

    recorded_cmds: list[list[str]] = []

    def fake_run_with_sys_7z(cmd, **_kwargs):
        recorded_cmds.append(list(cmd))
        out_arg = next(a for a in cmd if str(a).startswith("-o"))
        extract_root = Path(str(out_arg)[2:])
        (extract_root / "bin").mkdir(parents=True, exist_ok=True)
        (extract_root / "bin" / "gswin64c.exe").write_bytes(b"installed-gs")
        (extract_root / "bin" / "gsdll64.dll").write_bytes(b"gs-dll")
        for sub_name in ("lib", "Resource", "iccprofiles"):
            sub_dir = extract_root / sub_name
            sub_dir.mkdir(parents=True, exist_ok=True)
            (sub_dir / "marker.txt").write_text(sub_name, encoding="utf-8")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run_with_sys_7z)
    result = dependency_service.download_tool("ghostscript", spec=spec, transport=transport)
    assert result["status"] == "installed"
    assert result["version"] == "10.08.0"
    assert Path(result["path"]).is_file()
    assert recorded_cmds[0][0] == str(fake_7z)
    assert recorded_cmds[0][1:3] == ["x", "-y"]
    gs_root = tmp_path / "tools" / "ghostscript"
    assert (gs_root / "bin" / "gsdll64.dll").is_file()
    for sub_name in ("lib", "Resource", "iccprofiles"):
        assert (gs_root / sub_name / "marker.txt").is_file()

    # 2. System 7z missing -> downloads verified 7z.msi, runs msiexec /a, then extracts Ghostscript
    monkeypatch.setattr(dependency_service, "_find_system_7z", lambda: None)
    msi_and_7z_cmds: list[str | list[str]] = []

    def fake_run_msi_fallback(cmd, **kwargs):
        msi_and_7z_cmds.append(cmd if isinstance(cmd, str) else [str(c) for c in cmd])
        assert not kwargs.get("shell")
        if isinstance(cmd, str):
            assert cmd.startswith('msiexec /a "')
            assert '/qn TARGETDIR="' in cmd
            assert '"TARGETDIR=' not in cmd
            match = re.search(r'TARGETDIR="([^"]+)"', cmd)
            assert match is not None
            target_dir = Path(match.group(1))
            seven_bin = target_dir / "Files" / "7-Zip" / "7z.exe"
            seven_bin.parent.mkdir(parents=True, exist_ok=True)
            seven_bin.write_bytes(b"unpacked-7z")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        cmd_list = [str(c) for c in cmd]
        if cmd_list[0] == "msiexec":
            target_arg = next(a for a in cmd_list if a.startswith("TARGETDIR="))
            target_dir = Path(target_arg.split("=", 1)[1])
            seven_bin = target_dir / "Files" / "7-Zip" / "7z.exe"
            seven_bin.parent.mkdir(parents=True, exist_ok=True)
            seven_bin.write_bytes(b"unpacked-7z")
            return SimpleNamespace(returncode=0, stdout="", stderr="")
        out_arg = next(a for a in cmd_list if a.startswith("-o"))
        extract_root = Path(out_arg[2:])
        (extract_root / "bin").mkdir(parents=True, exist_ok=True)
        (extract_root / "bin" / "gswin64c.exe").write_bytes(b"installed-gs-msi")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run_msi_fallback)
    res_msi = dependency_service.download_tool("ghostscript", spec=spec, transport=transport)
    assert res_msi["status"] == "installed"
    if os.name == "nt":
        assert any(
            isinstance(c, str) and c.startswith('msiexec /a "') and '/qn TARGETDIR="' in c
            for c in msi_and_7z_cmds
        )
    else:
        assert any(
            isinstance(c, list) and c[0] == "msiexec" and "/a" in c and "/qn" in c
            for c in msi_and_7z_cmds
        )
    assert any(
        isinstance(c, list) and Path(c[0]).name.lower() == "7z.exe" and c[1] == "x"
        for c in msi_and_7z_cmds
    )

    # 3. Non-zero 7z exit code raises DownloadVerificationError cleanly
    monkeypatch.setattr(dependency_service, "_find_system_7z", lambda: fake_7z)
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda _cmd, **_kwargs: SimpleNamespace(returncode=2, stdout="", stderr="extract error"),
    )
    with pytest.raises(dependency_service.DownloadVerificationError, match="exited with code 2"):
        dependency_service.download_tool("ghostscript", spec=spec, transport=transport)


def test_download_tool_emits_monotonic_progress_without_initial_jump(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("exiftool.exe", b"x" * 160_000)
    payload = buf.getvalue()
    expected_sha = hashlib.sha256(payload).hexdigest()
    transport = httpx.MockTransport(
        lambda request: httpx.Response(
            200,
            headers={"Content-Length": str(len(payload))},
            content=payload,
            request=request,
        )
    )
    monkeypatch.setattr(dependency_service, "probe_tool_version", lambda _t, _p: "13.64")

    snapshots: list[tuple[str, float]] = []
    orig_set = dependency_service._set_download_status

    def spy_set(tool: str, **fields: object) -> None:
        orig_set(tool, **fields)
        cur = dependency_service.get_downloads_status()[tool]
        pct = float(str(cur.get("progress") or "0").rstrip("%") or 0)
        snapshots.append((str(cur.get("status") or ""), pct))

    monkeypatch.setattr(dependency_service, "_set_download_status", spy_set)

    spec = dependency_service.ToolDownloadSpec(
        tool="exiftool",
        url="https://downloads.example.com/exiftool.zip",
        expected_sha256=expected_sha,
    )
    dependency_service.download_tool("exiftool", spec=spec, transport=transport)

    assert snapshots[0] == ("connecting", 0.0)
    assert snapshots[-1] == ("installed", 100.0)
    assert any(st == "downloading" and 0.0 < pct < 95.0 for st, pct in snapshots)
    assert any(st == "extracting" and pct == 96.0 for st, pct in snapshots)
    pct_values = [pct for _, pct in snapshots]
    assert pct_values == sorted(pct_values)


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


def test_resolve_7z_extractor_quotes_windows_paths_with_spaces_and_validates_chars(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    spaced_tools_dir = tmp_path / "Users" / "John Doe" / "AppData Local" / "tools"
    monkeypatch.setenv("RJ_TOOLS_DIR", str(spaced_tools_dir))

    exe_payload = b"MZ-fake-ghostscript-installer"
    exe_sha = hashlib.sha256(exe_payload).hexdigest()
    msi_payload = b"MSI-fake-7zip-payload-spaced"
    expected_msi_sha = hashlib.sha256(msi_payload).hexdigest()

    monkeypatch.setattr(
        dependency_service,
        "_SEVEN_ZIP_MSI_SPEC",
        dependency_service.ToolDownloadSpec(
            tool="7zip",
            url="https://www.7-zip.org/a/7z2409-x64.msi",
            expected_sha256=expected_msi_sha,
            archive_type="msi",
            version="24.09",
        ),
    )
    monkeypatch.setattr(dependency_service, "_find_system_7z", lambda: None)
    monkeypatch.setattr(dependency_service, "probe_tool_version", lambda _t, _p: "10.08.0")

    def handle_request(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith(".msi"):
            return httpx.Response(200, content=msi_payload, request=request)
        return httpx.Response(200, content=exe_payload, request=request)

    recorded_msi_calls: list[tuple[str | list[str], dict[str, object]]] = []

    def fake_run(cmd, **kwargs):
        if isinstance(cmd, str):
            recorded_msi_calls.append((cmd, dict(kwargs)))
            match = re.search(r'TARGETDIR="([^"]+)"', cmd)
            assert match is not None
            target_dir = Path(match.group(1))
            seven_bin = target_dir / "Files" / "7-Zip" / "7z.exe"
            seven_bin.parent.mkdir(parents=True, exist_ok=True)
            seven_bin.write_bytes(b"unpacked-7z")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        cmd_list = [str(c) for c in cmd]
        if cmd_list[0] == "msiexec":
            recorded_msi_calls.append((cmd_list, dict(kwargs)))
            target_arg = next(a for a in cmd_list if a.startswith("TARGETDIR="))
            target_dir = Path(target_arg.split("=", 1)[1])
            seven_bin = target_dir / "Files" / "7-Zip" / "7z.exe"
            seven_bin.parent.mkdir(parents=True, exist_ok=True)
            seven_bin.write_bytes(b"unpacked-7z")
            return SimpleNamespace(returncode=0, stdout="", stderr="")

        out_arg = next(a for a in cmd_list if a.startswith("-o"))
        extract_root = Path(out_arg[2:])
        (extract_root / "bin").mkdir(parents=True, exist_ok=True)
        (extract_root / "bin" / "gswin64c.exe").write_bytes(b"gs-spaced")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)

    spec = dependency_service.ToolDownloadSpec(
        tool="ghostscript",
        url="https://downloads.example.com/gs10080w64.exe",
        expected_sha256=exe_sha,
        archive_type="exe",
        version="10.08.0",
    )
    res = dependency_service.download_tool(
        "ghostscript",
        spec=spec,
        transport=httpx.MockTransport(handle_request),
    )
    assert res["status"] == "installed"
    assert (spaced_tools_dir / "ghostscript" / "bin" / "gswin64c.exe").is_file()
    assert len(recorded_msi_calls) == 1

    msi_cmd, msi_kwargs = recorded_msi_calls[0]
    assert not msi_kwargs.get("shell")
    if os.name == "nt":
        assert isinstance(msi_cmd, str)
        assert msi_cmd.startswith('msiexec /a "')
        assert '/qn TARGETDIR="' in msi_cmd
        assert '"TARGETDIR=' not in msi_cmd
        assert "John Doe" in msi_cmd
        target_match = re.search(r'TARGETDIR="([^"]+)"', msi_cmd)
        assert target_match is not None
        assert not target_match.group(1).endswith("\\")

    # Direct Windows helper assertions (inner quoting, trailing backslash stripped, forbidden chars rejected)
    win_cmd = dependency_service._build_msiexec_admin_command(
        spaced_tools_dir / "work" / "7z.msi",
        spaced_tools_dir / "work" / "7z",
        is_windows=True,
    )
    assert isinstance(win_cmd, str)
    assert '/qn TARGETDIR="' in win_cmd
    assert '"TARGETDIR=' not in win_cmd
    assert not win_cmd.endswith('\\"')

    posix_cmd = dependency_service._build_msiexec_admin_command(
        spaced_tools_dir / "work" / "7z.msi",
        spaced_tools_dir / "work" / "7z",
        is_windows=False,
    )
    assert isinstance(posix_cmd, list)
    assert posix_cmd[0:2] == ["msiexec", "/a"]
    assert posix_cmd[4].startswith("TARGETDIR=")

    for bad_segment in ("bad%user", 'bad"quote', "bad\nline"):
        with pytest.raises(
            dependency_service.DownloadVerificationError,
            match="Unsupported character",
        ):
            dependency_service._build_msiexec_admin_command(
                Path(f"C:/Users/{bad_segment}/7z.msi"),
                spaced_tools_dir / "7z",
                is_windows=True,
            )


@pytest.mark.parametrize(
    ("exit_code", "expected_hint"),
    [
        (1639, "invalid command-line argument"),
        (1618, "another Windows Installer operation is already in progress"),
        (1603, "fatal Windows Installer extraction error"),
        (1605, "exited with code 1605"),
    ],
)
def test_resolve_7z_extractor_reports_msiexec_exit_codes_and_truncated_stderr(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    exit_code: int,
    expected_hint: str,
) -> None:
    msi_payload = b"MSI-error-test"
    expected_msi_sha = hashlib.sha256(msi_payload).hexdigest()
    monkeypatch.setattr(
        dependency_service,
        "_SEVEN_ZIP_MSI_SPEC",
        dependency_service.ToolDownloadSpec(
            tool="7zip",
            url="https://www.7-zip.org/a/7z2409-x64.msi",
            expected_sha256=expected_msi_sha,
            archive_type="msi",
            version="24.09",
        ),
    )
    monkeypatch.setattr(dependency_service, "_find_system_7z", lambda: None)

    long_stderr = "MSI\x00 failure detail\n" + ("E" * 400)
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda _cmd, **_kwargs: SimpleNamespace(
            returncode=exit_code,
            stdout="",
            stderr=long_stderr,
        ),
    )
    transport = httpx.MockTransport(
        lambda request: httpx.Response(200, content=msi_payload, request=request)
    )
    work_dir = tmp_path / "John Doe" / "msi_err"
    work_dir.mkdir(parents=True, exist_ok=True)

    with pytest.raises(dependency_service.DownloadVerificationError) as exc_info:
        dependency_service._resolve_7z_extractor(work_dir, transport=transport)

    msg = str(exc_info.value)
    assert f"code {exit_code}" in msg
    assert expected_hint in msg
    assert "Diagnostics: MSI failure detail" in msg
    assert "\x00" not in msg
    assert "\n" not in msg
    diag_part = msg.split("Diagnostics: ", 1)[1]
    assert len(diag_part) <= dependency_service._MSIEXEC_MAX_DIAGNOSTIC_CHARS
    assert diag_part.endswith("...")

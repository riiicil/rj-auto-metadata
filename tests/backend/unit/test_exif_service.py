"""Unit tests for Sub-Phase 3.2: declarative ExifTool embedder and bounded worker."""

from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from app.services import exif_service
from app.services.exif_service import (
    ExifMetadata,
    ExifStatus,
    ExifToolWorker,
    ExifWriteResult,
    build_exiftool_args,
    build_minimal_video_exiftool_args,
    build_minor_error_retry_args,
    classify_exif_error,
    detect_format_mismatch,
    detect_magic_format,
    embed_metadata,
    get_embed_profile,
)


def test_exif_service_has_zero_legacy_or_sqlalchemy_coupling() -> None:
    source = Path(exif_service.__file__).read_text(encoding="utf-8")
    assert "sqlalchemy" not in source.lower()
    assert "gemini_api" not in source.lower()
    assert "src." not in source


def test_declarative_embed_profiles_and_arg_lists(tmp_path: Path) -> None:
    long_title = "Sunrise: Alpine Mountain Peak Panorama " + ("View " * 15)
    long_kw = "superlongkeyword_" + ("x" * 70)
    meta = ExifMetadata(
        title=long_title,
        description="Calm morning lake reflecting snow-capped peaks.",
        keywords=["mountain lake", long_kw, "Alpine", "alpine"],
        keyword_count=30,
        inject_keywords="Custom Priority, mountain lake",
    )

    # 1. JPG/JPEG/TIFF/TIF -> XMP + IPTC with caps and pre-EXIF injected keywords first
    jpg_path = tmp_path / "-evil-dash-photo.jpg"
    jpg_args = build_exiftool_args(jpg_path, meta)
    assert jpg_args[-2] == "--"
    assert jpg_args[-1] == str(jpg_path.resolve())
    assert "-XMP-dc:Title=" in jpg_args
    assert "-IPTC:ObjectName=" in jpg_args
    assert "-IPTC:Keywords=" in jpg_args

    for tiff_name in ("scan.tiff", "photo.tif"):
        tiff_profile = get_embed_profile(tmp_path / tiff_name)
        assert tiff_profile.name == "xmp_iptc"
        assert tiff_profile.supported is True
        tiff_args = build_exiftool_args(tmp_path / tiff_name, meta)
        assert "-XMP-dc:Title=" in tiff_args
        assert "-IPTC:ObjectName=" in tiff_args
        assert tiff_args[-2] == "--"

    iptc_obj_names = [a for a in jpg_args if a.startswith("-IPTC:ObjectName=")]
    assert len(iptc_obj_names) == 2
    assert len(iptc_obj_names[1].split("=", 1)[1]) <= 64

    xmp_subjects = [a.split("+=", 1)[1] for a in jpg_args if a.startswith("-XMP-dc:Subject+=")]
    assert xmp_subjects[0] == "Custom Priority"
    assert "mountain lake" in xmp_subjects
    assert xmp_subjects.count("mountain lake") == 1
    assert [k.lower() for k in xmp_subjects].count("alpine") == 1
    for kw_arg in [a.split("+=", 1)[1] for a in jpg_args if a.startswith("-IPTC:Keywords+=")]:
        assert len(kw_arg) <= 64

    # 2. PNG -> opt-in XMP profile
    png_profile = get_embed_profile(tmp_path / "icon.png")
    assert png_profile.opt_in_png_xmp is True
    png_args = build_exiftool_args(tmp_path / "icon.png", meta)
    assert "-XMP-dc:Title=" in png_args
    assert "-IPTC:ObjectName=" not in png_args

    # 3. AI -> 11-tag clear + XMP-dc write
    ai_args = build_exiftool_args(tmp_path / "vector.ai", meta)
    for clr in ("-XMP:Title=", "-XMP:Description=", "-Title=", "-Keywords="):
        assert clr in ai_args
    assert any(a.startswith("-XMP-dc:Title=") and len(a) > len("-XMP-dc:Title=") for a in ai_args)

    # 4. EPS -> PostScript + XMP + IPTC without Windows JPEG EXIF tags
    eps_args = build_exiftool_args(tmp_path / "vector.eps", meta)
    assert any(a.startswith("-PostScript:Title=") and len(a) > 18 for a in eps_args)
    assert any(a.startswith("-IPTC:Headline=") and len(a) > 15 for a in eps_args)
    eps_headline = next(a for a in eps_args if a.startswith("-IPTC:Headline=") and len(a) > 15)
    assert len(eps_headline.split("=", 1)[1]) <= 64
    assert not any("XPComment" in a or "UserComment" in a or "ImageDescription" in a for a in eps_args)

    # 5. MP4/MOV -> QuickTime/ItemList/Keys/XMP/Microsoft tags honoring keyword_count > 49 (zero comma-joined -XMP:Subject/-Keywords)
    many_tags = [f"vtag{i}" for i in range(50)]
    vid_args = build_exiftool_args(
        tmp_path / "clip.mp4",
        ExifMetadata(title="Alpine clip", description="Drone view", keywords=many_tags, keyword_count=50),
    )
    assert [a.split("+=", 1)[1] for a in vid_args if a.startswith("-XMP-dc:Subject+=")] == many_tags
    assert [a.split("+=", 1)[1] for a in vid_args if a.startswith("-ItemList:Keywords+=")] == many_tags
    assert [a.split("+=", 1)[1] for a in vid_args if a.startswith("-Keys:Keywords+=")] == many_tags
    ms_cat = next(a for a in vid_args if a.startswith("-Microsoft:Category=") and len(a) > 20)
    assert ms_cat.split("=", 1)[1].split("; ") == many_tags
    assert "-QuickTime:Title=Alpine clip." in vid_args
    assert "-ItemList:Title=Alpine clip." in vid_args
    assert "-Keys:Title=Alpine clip." in vid_args
    assert "-ItemList:Comment=Drone view" in vid_args
    assert "-Keys:Description=Drone view" in vid_args
    assert not any(a.startswith("-Keywords=") and len(a) > len("-Keywords=") for a in vid_args)
    assert not any(a.startswith("-XMP:Subject=") and len(a) > len("-XMP:Subject=") for a in vid_args)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "ext",
    [".svg", ".mkv", ".avi", ".flv", ".wmv", ".mpeg", ".mpg", ".m2ts", ".asf", ".dv", ".gif", ".3gp"],
)
async def test_unsupported_formats_and_csv_only_png_skip_without_spawning(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    ext: str,
) -> None:
    spawned = False

    async def fail_spawn(*_args, **_kwargs):
        nonlocal spawned
        spawned = True
        raise AssertionError("ExifTool subprocess should never be spawned for skipped formats")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fail_spawn)
    meta = ExifMetadata(title="Test", description="Desc", keywords=["one"])

    res = await embed_metadata(tmp_path / f"asset{ext}", meta, exiftool_path="C:/tools/exiftool.exe")
    assert res.ok is True
    assert res.status == ExifStatus.SKIPPED_UNSUPPORTED
    assert spawned is False

    # PNG skips cleanly as csv_only when embed_png_xmp=False
    res_png = await embed_metadata(
        tmp_path / "asset.png",
        meta,
        embedding_enabled=True,
        embed_png_xmp=False,
        exiftool_path="C:/tools/exiftool.exe",
    )
    assert res_png.ok is True
    assert res_png.status == ExifStatus.SKIPPED_CSV_ONLY
    assert spawned is False

    # Disabled embedding skips without spawning
    res_disabled = await embed_metadata(
        tmp_path / "asset.jpg",
        meta,
        embedding_enabled=False,
        exiftool_path="C:/tools/exiftool.exe",
    )
    assert res_disabled.ok is True
    assert res_disabled.status == ExifStatus.SKIPPED_DISABLED
    assert spawned is False


@pytest.mark.asyncio
async def test_argfile_execution_timeout_cancel_and_video_minimal_fallback(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    captured_arg_lines: list[list[str]] = []

    class FakeProc:
        def __init__(self, rc: int, *, hang: bool = False) -> None:
            self.pid = 7777
            self.returncode: int | None = None
            self._rc = rc
            self._hang = hang

        async def communicate(self) -> tuple[bytes, bytes]:
            if self._hang:
                await asyncio.sleep(10)
            self.returncode = self._rc
            return b"1 image files updated\n", (b"err" if self._rc else b"")

        async def wait(self) -> int:
            self.returncode = -1
            return -1

        def kill(self) -> None:
            self.returncode = -1

    mode = {"rc_seq": [0], "hang": False}

    async def fake_exec(*cmd: str, **_kwargs):
        cmd_list = list(cmd)
        if cmd_list[0].lower() == "taskkill":
            return SimpleNamespace(returncode=0, wait=lambda: asyncio.sleep(0))
        arg_idx = cmd_list.index("-@") + 1
        arg_text = Path(cmd_list[arg_idx]).read_text(encoding="utf-8")
        captured_arg_lines.append(arg_text.splitlines())
        rc = mode["rc_seq"].pop(0) if mode["rc_seq"] else 0
        return FakeProc(rc, hang=mode["hang"])

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)

    meta = ExifMetadata(title="Scenic Sunset", description="Coastal cliffs", keywords=["coast"])
    ok_res = await embed_metadata(
        tmp_path / "photo.jpg",
        meta,
        exiftool_path="C:/tools/exiftool.exe",
    )
    assert ok_res.ok is True
    assert ok_res.status == ExifStatus.OK
    assert captured_arg_lines[0][0] == "-overwrite_original"
    assert captured_arg_lines[0][-2] == "--"

    # Video primary fails -> minimal fallback succeeds and returns typed ExifWriteResult
    mode["rc_seq"] = [1, 0]
    fallback_ok = await embed_metadata(
        tmp_path / "video.mp4",
        meta,
        exiftool_path="C:/tools/exiftool.exe",
    )
    assert isinstance(fallback_ok, ExifWriteResult)
    assert fallback_ok.ok is True
    assert fallback_ok.status == ExifStatus.OK

    # Timeout terminates process tree cleanly on both primary and minimal video fallback
    terminated: list[int] = []

    async def spy_kill(proc) -> None:
        terminated.append(proc.pid)
        proc.kill()

    monkeypatch.setattr(exif_service, "terminate_process_tree", spy_kill)
    mode["hang"] = True
    timeout_res = await embed_metadata(
        tmp_path / "video.mp4",
        meta,
        exiftool_path="C:/tools/exiftool.exe",
        timeout_seconds=0.06,
    )
    assert isinstance(timeout_res, ExifWriteResult)
    assert timeout_res.ok is False
    assert timeout_res.status == ExifStatus.TIMEOUT
    assert len(terminated) == 2

    # Cancel event returns ExifStatus.CANCELLED
    cancel = asyncio.Event()
    cancel.set()
    cancel_res = await embed_metadata(
        tmp_path / "photo.jpg",
        meta,
        exiftool_path="C:/tools/exiftool.exe",
        cancel_event=cancel,
    )
    assert cancel_res.ok is False
    assert cancel_res.status == ExifStatus.CANCELLED


@pytest.mark.asyncio
async def test_persistent_stay_open_exiftool_worker(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    written_chunks: list[str] = []
    stdout_queue: asyncio.Queue[bytes] = asyncio.Queue()

    class FakeStdin:
        def write(self, data: bytes) -> None:
            text = data.decode("utf-8")
            written_chunks.append(text)
            lines = text.splitlines()
            # Simulate real ExifTool -stay_open stdin parser: a standalone "--" causes
            # ExifTool to treat subsequent "-execute<N>" lines as filenames and hang.
            if "--" in lines:
                return
            for line in lines:
                if line.startswith("-execute"):
                    seq = line[len("-execute") :]
                    stdout_queue.put_nowait(b"    1 image files updated\n")
                    stdout_queue.put_nowait(f"{{ready{seq}}}\n".encode())

        async def drain(self) -> None:
            return None

        def close(self) -> None:
            return None

    class FakeStdout:
        async def readline(self) -> bytes:
            return await stdout_queue.get()

    class FakeStayOpenProc:
        def __init__(self) -> None:
            self.pid = 8888
            self.returncode: int | None = None
            self.stdin = FakeStdin()
            self.stdout = FakeStdout()

        async def wait(self) -> int:
            self.returncode = 0
            return 0

    spawn_calls: list[list[str]] = []

    async def fake_exec(*cmd: str, **_kwargs):
        spawn_calls.append(list(cmd))
        return FakeStayOpenProc()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)

    worker = ExifToolWorker(exiftool_path="C:/tools/exiftool.exe")
    meta = ExifMetadata(title="Worker Test", description="Desc", keywords=["tag1"])

    r1 = await embed_metadata(tmp_path / "a.jpg", meta, worker=worker)
    r2 = await embed_metadata(tmp_path / "b.jpg", meta, worker=worker)
    assert r1.ok is True and r1.status == ExifStatus.OK
    assert r2.ok is True and r2.status == ExifStatus.OK
    # Reused single persistent process across multiple files
    assert len(spawn_calls) == 1
    assert "-stay_open" in spawn_calls[0]
    assert "-execute1" in written_chunks[0]
    assert "-execute2" in written_chunks[1]
    assert "--" not in written_chunks[0].splitlines()
    assert "--" not in written_chunks[1].splitlines()

    await worker.close()
    assert any("-stay_open\nFalse" in chunk for chunk in written_chunks)


@pytest.mark.asyncio
async def test_exiftool_worker_broken_pipe_and_runtime_error_return_failed_result(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    class BrokenStdin:
        def write(self, _data: bytes) -> None:
            raise BrokenPipeError("broken exiftool pipe")

        async def drain(self) -> None:
            return None

    class BrokenProc:
        pid = 9999
        returncode: int | None = None
        stdin = BrokenStdin()
        stdout = object()

        async def wait(self) -> int:
            self.returncode = 1
            return 1

        def kill(self) -> None:
            self.returncode = 1

    async def fake_exec(*_cmd: str, **_kwargs):
        return BrokenProc()

    terminated: list[int] = []

    async def spy_kill(proc) -> None:
        terminated.append(proc.pid)
        proc.kill()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    monkeypatch.setattr(exif_service, "terminate_process_tree", spy_kill)

    worker = ExifToolWorker(exiftool_path="C:/tools/exiftool.exe")
    meta = ExifMetadata(title="Broken Pipe Test", description="Desc", keywords=["tag1"])

    res = await embed_metadata(tmp_path / "photo.jpg", meta, worker=worker)
    assert isinstance(res, ExifWriteResult)
    assert res.ok is False
    assert res.status == ExifStatus.FAILED
    assert "broken exiftool pipe" in (res.error or "").lower()
    assert worker._proc is None
    assert terminated == [9999]

    # RuntimeError inside worker.execute also surfaces as ExifStatus.FAILED rather than crashing
    async def failing_execute(*_args, **_kwargs):
        raise RuntimeError("ExifTool worker pipes unavailable.")

    monkeypatch.setattr(worker, "execute", failing_execute)
    res_vid = await embed_metadata(tmp_path / "clip.mp4", meta, worker=worker)
    assert res_vid.ok is False
    assert res_vid.status == ExifStatus.FAILED
    assert "pipes unavailable" in (res_vid.error or "").lower()


@pytest.mark.asyncio
async def test_live_stay_open_exiftool_embeds_jpg_and_tiff_without_timeout(
    tmp_path: Path,
) -> None:
    exiftool_bin = shutil.which("exiftool")
    if not exiftool_bin:
        fallback = Path(r"C:\exiftool\exiftool.exe")
        if fallback.is_file():
            exiftool_bin = str(fallback)
    if not exiftool_bin:
        pytest.skip("ExifTool not installed locally")

    jpg_path = tmp_path / "live_sample.jpg"
    tiff_path = tmp_path / "live_sample.tiff"

    with Image.new("RGB", (64, 48), color=(14, 145, 131)) as img:
        img.save(jpg_path, format="JPEG", quality=90)
        img.save(tiff_path, format="TIFF")

    worker = ExifToolWorker(exiftool_path=exiftool_bin)
    meta = ExifMetadata(
        title="Stay Open Live Title",
        description="Stay Open Live Desc",
        keywords=["alpha tag", "beta tag"],
    )

    started = time.monotonic()
    try:
        jpg_res = await embed_metadata(jpg_path, meta, worker=worker, timeout_seconds=10.0)
        tiff_res = await embed_metadata(tiff_path, meta, worker=worker, timeout_seconds=10.0)
    finally:
        await worker.close()
    elapsed = time.monotonic() - started

    assert jpg_res.ok is True
    assert jpg_res.status == ExifStatus.OK
    assert tiff_res.ok is True
    assert tiff_res.status == ExifStatus.OK
    assert elapsed < 10.0

    proc = subprocess.run(
        [exiftool_bin, "-j", "-Title", "-Description", "-Subject", "-Keywords", str(jpg_path), str(tiff_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=10,
        check=True,
    )
    records = json.loads(proc.stdout)
    assert len(records) == 2
    for record in records:
        assert record.get("Title") == "Stay Open Live Title."
        assert record.get("Description") == "Stay Open Live Desc"
        tags = record.get("Subject") or record.get("Keywords") or []
        if isinstance(tags, str):
            tags = [tags]
        assert "alpha tag" in tags
        assert "beta tag" in tags


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("filename", "magic_bytes", "expected_detected", "expected_label"),
    [
        ("disguised_webp.jpg", b"RIFF\x24\x00\x00\x00WEBPVP8 ", "webp", "WebP"),
        ("disguised_png.jpg", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", "png", "PNG"),
        ("disguised_heic.jpeg", b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00", "heic", "HEIC/HEIF"),
        ("disguised_html.png", b"<!DOCTYPE html><html><body>404</body></html>", "html", "HTML"),
        ("disguised_jpg.tiff", b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01", "jpeg", "JPEG"),
    ],
)
async def test_magic_byte_format_mismatch_blocks_exiftool_spawn(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    filename: str,
    magic_bytes: bytes,
    expected_detected: str,
    expected_label: str,
) -> None:
    asset_path = tmp_path / filename
    asset_path.write_bytes(magic_bytes)

    assert detect_magic_format(magic_bytes) == expected_detected
    mismatch = detect_format_mismatch(asset_path)
    assert mismatch is not None
    assert mismatch[0] == expected_detected
    assert expected_label in mismatch[1]

    async def fail_spawn(*_args, **_kwargs):
        raise AssertionError("ExifTool must not be spawned on magic-byte format mismatch")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fail_spawn)

    meta = ExifMetadata(title="Mismatch Check", description="Desc", keywords=["tag1"])
    res = await embed_metadata(
        asset_path,
        meta,
        embed_png_xmp=True,
        exiftool_path="C:/tools/exiftool.exe",
    )
    assert res.ok is False
    assert res.status == ExifStatus.FAILED
    assert res.error_category == "format_mismatch"
    assert expected_label in (res.error or "")


@pytest.mark.asyncio
@pytest.mark.parametrize("ext", [".jpg", ".tiff", ".eps", ".ai"])
async def test_minor_error_m_flag_retry_succeeds_for_supported_extensions(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    ext: str,
) -> None:
    invoked_args: list[list[str]] = []

    class FakeProc:
        def __init__(self, rc: int, err_text: str = "") -> None:
            self.pid = 5555
            self.returncode = rc
            self._err = err_text.encode("utf-8")

        async def communicate(self) -> tuple[bytes, bytes]:
            return b"", self._err

        async def wait(self) -> int:
            return int(self.returncode or 0)

        def kill(self) -> None:
            self.returncode = -1

    async def fake_exec(*cmd: str, **_kwargs):
        cmd_list = list(cmd)
        arg_idx = cmd_list.index("-@") + 1
        lines = Path(cmd_list[arg_idx]).read_text(encoding="utf-8").splitlines()
        invoked_args.append(lines)
        if "-m" in lines:
            return FakeProc(0)
        return FakeProc(1, "Error: Bad MakerNotes directory - minor IFD offset")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)

    assert build_minor_error_retry_args(["-overwrite_original", "-charset", "UTF8"]) == [
        "-overwrite_original",
        "-m",
        "-charset",
        "UTF8",
    ]

    target = tmp_path / f"minor_fix{ext}"
    meta = ExifMetadata(title="Minor Fix", description="Desc", keywords=["tag1"])
    res = await embed_metadata(target, meta, exiftool_path="C:/tools/exiftool.exe")

    assert res.ok is True
    assert res.status == ExifStatus.OK
    assert len(invoked_args) == 2
    assert "-m" not in invoked_args[0]
    assert invoked_args[1][1] == "-m"


@pytest.mark.asyncio
async def test_exif_error_classification_for_locked_and_corrupted_targets(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    assert classify_exif_error("Error: Error renaming temporary file - Permission denied")[0] == "read_only_or_locked"
    assert classify_exif_error("Error: Corrupt JPEG data: premature end of data segment")[0] == "corrupted_container"
    assert classify_exif_error("Error: Not a valid JPEG (looks more like a PNG)")[0] == "format_mismatch"

    call_count = {"n": 0}
    err_to_emit = {"msg": "Error: Error renaming temporary file - Permission denied"}

    class FailProc:
        pid = 6666
        returncode = 1

        async def communicate(self) -> tuple[bytes, bytes]:
            return b"", err_to_emit["msg"].encode("utf-8")

        async def wait(self) -> int:
            return 1

        def kill(self) -> None:
            return None

    async def fake_exec(*_cmd: str, **_kwargs):
        call_count["n"] += 1
        return FailProc()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    meta = ExifMetadata(title="Locked File", description="Desc", keywords=["tag1"])

    # Read-only / locked target fails fast without wasting a -m retry
    locked_res = await embed_metadata(tmp_path / "locked.jpg", meta, exiftool_path="C:/tools/exiftool.exe")
    assert locked_res.ok is False
    assert locked_res.status == ExifStatus.FAILED
    assert locked_res.error_category == "read_only_or_locked"
    assert "read-only or locked" in (locked_res.error or "").lower()
    assert call_count["n"] == 1

    # Persistent corrupted container tries primary + -m retry, then classifies cleanly
    call_count["n"] = 0
    err_to_emit["msg"] = "Error: Corrupt JPEG data: premature end of data segment"
    corrupt_res = await embed_metadata(tmp_path / "corrupt.jpg", meta, exiftool_path="C:/tools/exiftool.exe")
    assert corrupt_res.ok is False
    assert corrupt_res.status == ExifStatus.FAILED
    assert corrupt_res.error_category == "corrupted_container"
    assert "corrupted or unreadable" in (corrupt_res.error or "").lower()
    assert call_count["n"] == 2


def test_xmp_iptc_writes_headline_digest_and_clears_legacy_xp_tags(tmp_path: Path) -> None:
    long_title = "Precision Studio Lighting Setup Across Glass Bottles And Reflective Metallic Surfaces"
    meta = ExifMetadata(
        title=long_title,
        description="Minimalist studio composition on dark brushed stone.",
        keywords=["studio light", "glass bottle", "commercial"],
        keyword_count=10,
    )

    for filename in ("photo.jpg", "scan.tiff"):
        args = build_exiftool_args(tmp_path / filename, meta)
        for clear_tag in (
            "-IPTC:Headline=",
            "-XMP-photoshop:Headline=",
            "-EXIF:ImageDescription=",
            "-EXIF:XPComment=",
            "-EXIF:XPKeywords=",
            "-EXIF:XPSubject=",
            "-EXIF:XPTitle=",
        ):
            assert clear_tag in args

        iptc_obj_names = [a for a in args if a.startswith("-IPTC:ObjectName=") and len(a) > 17]
        assert len(iptc_obj_names) == 1
        assert len(iptc_obj_names[0].split("=", 1)[1]) <= 64
        iptc_headlines = [a for a in args if a.startswith("-IPTC:Headline=") and len(a) > 15]
        assert len(iptc_headlines) == 1
        assert len(iptc_headlines[0].split("=", 1)[1]) <= 200
        assert f"-XMP-photoshop:Headline={long_title}." in args
        assert "-EXIF:ImageDescription=Minimalist studio composition on dark brushed stone." in args
        assert "-EXIF:XPComment=Minimalist studio composition on dark brushed stone." in args
        assert args[-3] == "-Photoshop:IPTCDigest=new"
        assert args[-2] == "--"

    min_vid = build_minimal_video_exiftool_args(tmp_path / "clip.mov", meta.title, meta.description)
    assert f"-XMP-dc:Title={long_title}." in min_vid
    assert f"-QuickTime:Title={long_title}." in min_vid
    assert f"-ItemList:Title={long_title}." in min_vid
    assert "-XMP-dc:Description=Minimalist studio composition on dark brushed stone." in min_vid
    assert "-QuickTime:Description=Minimalist studio composition on dark brushed stone." in min_vid
    assert "-ItemList:Comment=Minimalist studio composition on dark brushed stone." in min_vid


@pytest.mark.asyncio
async def test_psd_xmp_profile_magic_check_and_minor_retry(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    psd_path = tmp_path / "layered.psd"
    psd_path.write_bytes(b"8BPS\x00\x01" + b"\x00" * 30)

    profile = get_embed_profile(psd_path)
    assert profile.supported is True
    assert profile.name == "psd_xmp"
    assert detect_magic_format(psd_path.read_bytes()) == "psd"
    assert detect_format_mismatch(psd_path) is None

    disguised_psd = tmp_path / "fake_png.psd"
    disguised_psd.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
    mismatch = detect_format_mismatch(disguised_psd)
    assert mismatch is not None
    assert mismatch[0] == "png"

    meta = ExifMetadata(
        title="Layered PSD Template",
        description="Clean editable Photoshop mockup.",
        keywords=["psd mockup", "layered design"],
    )
    args = build_exiftool_args(psd_path, meta)
    assert "-XMP-dc:Title=Layered PSD Template." in args
    assert "-XMP-photoshop:Headline=Layered PSD Template." in args
    assert "-IPTC:ObjectName=Layered PSD Template." in args
    assert "-IPTC:Caption-Abstract=Clean editable Photoshop mockup." in args
    assert "-XMP-dc:Subject+=psd mockup" in args
    assert "-IPTC:Keywords+=layered design" in args
    assert args[-3] == "-Photoshop:IPTCDigest=new"
    assert args[-2] == "--"

    # Minor error triggers -m retry on .psd cleanly
    invoked: list[list[str]] = []

    class RetryProc:
        pid = 9191

        def __init__(self, args_cmd: list[str]) -> None:
            self.returncode = 0 if "-m" in args_cmd else 1
            self._err = b"" if "-m" in args_cmd else b"Warning: Minor PSD MakerNotes issue"

        async def communicate(self) -> tuple[bytes, bytes]:
            return b"1 image files updated\n" if self.returncode == 0 else b"", self._err

    async def fake_exec(*cmd: str, **_kwargs):
        cmd_list = list(cmd)
        arg_lines = Path(cmd_list[cmd_list.index("-@") + 1]).read_text(encoding="utf-8").splitlines()
        invoked.append(arg_lines)
        return RetryProc(arg_lines)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    res = await embed_metadata(psd_path, meta, exiftool_path="C:/tools/exiftool.exe")
    assert res.ok is True
    assert res.status == ExifStatus.OK
    assert res.profile == "psd_xmp"
    assert len(invoked) == 2


@pytest.mark.asyncio
async def test_format_exif_keywords_preserve_manual_and_missing_tool_copy(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    jpg_path = tmp_path / "editorial.jpg"
    Image.new("RGB", (64, 64), (120, 80, 40)).save(jpg_path, format="JPEG")

    manual_tags = [
        "apple",
        "white background",
        "copy space",
        "Nike Air Max",
        "New York City skyline at dusk",
        "APPLE",
    ]
    meta = ExifMetadata(
        title="Editorial Street Scene",
        description="Fresh apple and sneakers on white background.",
        keywords=manual_tags,
        keyword_count=50,
        inject_keywords="",
        preserve_manual_keywords=True,
    )
    args = build_exiftool_args(jpg_path, meta)
    subjects = [a.split("+=", 1)[1] for a in args if a.startswith("-XMP-dc:Subject+=")]
    iptc_kws = [a.split("+=", 1)[1] for a in args if a.startswith("-IPTC:Keywords+=")]
    expected = [
        "apple",
        "white background",
        "copy space",
        "Nike Air Max",
        "New York City skyline at dusk",
    ]
    assert subjects == expected
    assert iptc_kws == expected

    # Missing ExifTool diagnostic references Settings -> External CLI Dependencies
    monkeypatch.setattr(exif_service, "get_tool_path", lambda _name: None)
    missing_res = await embed_metadata(jpg_path, meta, embedding_enabled=True)
    assert missing_res.ok is False
    assert missing_res.status == ExifStatus.EXIFTOOL_NOT_FOUND
    assert "Settings -> External CLI Dependencies" in (missing_res.error or "")
    assert "Settings -> Dependencies" not in (missing_res.error or "")

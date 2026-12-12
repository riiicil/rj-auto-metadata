"""Unit tests for Sub-Phase 3.1: single-pass media prep, resvg-py, Ghostscript, and video frames."""

from __future__ import annotations

import asyncio
import shutil
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest
from PIL import Image

from app.services import media_prep_service, thumbnail_service
from app.services.media_prep_service import (
    DEFAULT_VISION_JPEG_QUALITY,
    DEFAULT_VISION_MAX_EDGE_PX,
    MediaPrepError,
    build_ffmpeg_frame_args,
    build_ghostscript_args,
    build_ghostscript_thumbnail_args,
    classify_media_type,
    cleanup_stale_temp_dirs,
    compute_heavy_subprocess_limit,
    compute_light_media_limit,
    compute_sample_timestamps,
    get_heavy_subprocess_semaphore,
    get_light_media_semaphore,
    job_temp_dir,
    prepare_media,
    rasterize_eps_ai_to_thumbnail_jpg,
    rasterize_eps_ai_to_vision_jpg,
    rasterize_svg_to_vision_jpg,
    strip_external_svg_references,
)
from app.services.thumbnail_service import (
    CANONICAL_THUMB_SIZE_PX,
    build_ffmpeg_thumbnail_args,
    evict_thumbnail_cache_if_needed,
    get_or_create_thumbnail,
    get_video_thumbnail_semaphore,
    seed_thumbnail_from_preview,
)


def _write_solid_png(path: Path, size: tuple[int, int] = (2048, 1024), color=(20, 160, 150)) -> None:
    img = Image.new("RGB", size, color=color)
    try:
        img.save(path, format="PNG")
    finally:
        img.close()


def test_classify_media_type_and_job_temp_dir_cleanup(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    assert classify_media_type("photo.JPG") == "image"
    assert classify_media_type("render.png") == "image"
    assert classify_media_type("scan.tiff") == "image"
    assert classify_media_type("photo.TIF") == "image"
    assert classify_media_type("icon.svg") == "vector"
    assert classify_media_type("logo.EPS") == "vector"
    assert classify_media_type("artwork.ai") == "vector"
    assert classify_media_type("clip.mp4") == "video"
    assert classify_media_type("clip.mkv") == "video"
    assert classify_media_type("clip.mpg") == "video"
    assert classify_media_type("clip.m2ts") == "video"
    assert classify_media_type("clip.asf") == "video"
    assert classify_media_type("clip.dv") == "video"
    assert classify_media_type("loop.gif") == "video"
    assert classify_media_type("notes.txt") == "unsupported"

    base_tmp = tmp_path / "temp_root"
    monkeypatch.setenv("RJ_APP_DATA_DIR", str(tmp_path / "app_data"))

    # Normal exit removes per-job scratch directory
    captured_dir: Path | None = None
    with job_temp_dir("Batch Job #1", base_temp_dir=base_tmp) as scratch:
        captured_dir = scratch
        assert scratch.is_dir()
        (scratch / "temp.jpg").write_bytes(b"abc")
    assert captured_dir is not None and not captured_dir.exists()

    # Exception exit still removes per-job scratch directory
    err_dir: Path | None = None
    with pytest.raises(RuntimeError, match="boom"), job_temp_dir("Job Fail", base_temp_dir=base_tmp) as scratch:
        err_dir = scratch
        (scratch / "leak.png").write_bytes(b"xyz")
        raise RuntimeError("boom")
    assert err_dir is not None and not err_dir.exists()

    # Stale temp cleanup clears leftover dirs
    stale = base_tmp / "stale_orphan_123"
    stale.mkdir(parents=True)
    (stale / "leftover.jpg").write_bytes(b"123")
    assert cleanup_stale_temp_dirs(base_temp_dir=base_tmp) == 1
    assert not stale.exists()


@pytest.mark.asyncio
async def test_prepare_jpg_and_rgba_png_single_pass_1024_q82(tmp_path: Path) -> None:
    src_jpg = tmp_path / "large.jpg"
    large_img = Image.new("RGB", (2048, 1024), color=(10, 120, 140))
    large_img.save(src_jpg, format="JPEG", quality=95)
    large_img.close()

    src_png = tmp_path / "transparent.png"
    rgba_img = Image.new("RGBA", (1600, 800), color=(0, 0, 0, 0))
    for x in range(100, 300):
        for y in range(100, 300):
            rgba_img.putpixel((x, y), (7, 145, 131, 255))
    rgba_img.save(src_png, format="PNG")
    rgba_img.close()

    work = tmp_path / "work"
    res_jpg = await prepare_media(src_jpg, work)
    assert res_jpg.media_type == "image"
    assert res_jpg.is_png is False
    assert res_jpg.is_vector is False
    assert len(res_jpg.vision_paths) == 1
    with Image.open(res_jpg.vision_paths[0]) as out_jpg:
        assert out_jpg.format == "JPEG"
        assert out_jpg.mode == "RGB"
        assert out_jpg.size == (DEFAULT_VISION_MAX_EDGE_PX, 512)
        assert DEFAULT_VISION_JPEG_QUALITY == 82

    res_png = await prepare_media(src_png, work)
    assert res_png.is_png is True
    with Image.open(res_png.vision_paths[0]) as out_png:
        assert out_png.format == "JPEG"
        assert out_png.size == (DEFAULT_VISION_MAX_EDGE_PX, 512)
        # Transparent corner composited onto white background
        r, g, b = out_png.getpixel((5, 5))
        assert r >= 250 and g >= 250 and b >= 250


@pytest.mark.asyncio
async def test_prepare_svg_with_resvg_blocks_external_uris_and_dtd(tmp_path: Path) -> None:
    svg_content = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE svg [ <!ENTITY xxe "pwn"> ]>\n'
        '<svg xmlns="http://www.w3.org/2000/svg" '
        'xmlns:xlink="http://www.w3.org/1999/xlink" '
        'width="1600" height="800" viewBox="0 0 1600 800">\n'
        '  <defs><linearGradient id="g1"><stop offset="0" stop-color="#079183"/></linearGradient></defs>\n'
        '  <rect width="1600" height="800" fill="url(#g1)"/>\n'
        '  <image href="http://169.254.169.254/latest/meta-data/" width="100" height="100"/>\n'
        '  <image xlink:href="file:///etc/passwd" width="100" height="100"/>\n'
        '  <image href="relative/secret.png" width="50" height="50"/>\n'
        '  <rect x="20" y="20" width="200" height="200" style="background:url(https://evil.example/bg.png)"/>\n'
        "</svg>\n"
    )
    cleaned_svg, blocked = strip_external_svg_references(svg_content)
    assert "169.254.169.254" not in cleaned_svg
    assert "file:///etc/passwd" not in cleaned_svg
    assert "relative/secret.png" not in cleaned_svg
    assert "evil.example" not in cleaned_svg
    assert "<!DOCTYPE" not in cleaned_svg
    assert "url(#g1)" in cleaned_svg
    assert len(blocked) >= 4

    svg_file = tmp_path / "vector_test.svg"
    svg_file.write_text(svg_content, encoding="utf-8")

    out_path, blocked_runtime = rasterize_svg_to_vision_jpg(svg_file, tmp_path / "svg_out.jpg")
    assert out_path.is_file()
    assert len(blocked_runtime) >= 4
    with Image.open(out_path) as rendered:
        assert rendered.format == "JPEG"
        assert rendered.size == (1024, 512)

    prep = await prepare_media(svg_file, tmp_path / "work_svg")
    assert prep.is_vector is True
    assert len(prep.vision_paths) == 1
    assert prep.vision_paths[0].is_file()


def test_rasterize_svg_wraps_runtime_errors(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bad_svg = tmp_path / "corrupt.svg"
    bad_svg.write_text("<svg></svg>", encoding="utf-8")

    def boom(**_kwargs):
        raise RuntimeError("resvg panic")

    monkeypatch.setattr(media_prep_service.resvg_py, "svg_to_bytes", boom)
    with pytest.raises(MediaPrepError) as exc_svg:
        rasterize_svg_to_vision_jpg(bad_svg, tmp_path / "out.jpg")
    assert exc_svg.value.code == "SVG_RASTER_FAILED"


@pytest.mark.asyncio
async def test_prepare_eps_and_ai_ghostscript_args_cleanup_and_cancel(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    evil_eps = tmp_path / "-leading-dash.eps"
    evil_eps.write_bytes(b"%!PS-Adobe-3.0 EPSF-3.0\n")
    ai_file = tmp_path / "artwork.ai"
    ai_file.write_bytes(b"%PDF-1.5\n")

    raw_png = tmp_path / "raw.png"
    gs_args_eps = build_ghostscript_args("C:/gs/gswin64c.exe", evil_eps, raw_png)
    assert "-dSAFER" in gs_args_eps
    assert "-dBATCH" in gs_args_eps
    assert "-dNOPAUSE" in gs_args_eps
    assert "-dEPSCrop" in gs_args_eps
    assert gs_args_eps[-2] == "--"
    assert gs_args_eps[-1] == str(evil_eps.resolve())

    gs_args_ai = build_ghostscript_args("C:/gs/gswin64c.exe", ai_file, raw_png)
    assert "-dUseCropBox" in gs_args_ai
    assert gs_args_ai[-2] == "--"

    recorded_cmds: list[list[str]] = []

    class FakeProc:
        def __init__(self, cmd: list[str], *, hang: bool = False) -> None:
            self.pid = 43210
            self.returncode: int | None = None
            self._cmd = cmd
            self._hang = hang

        async def communicate(self) -> tuple[bytes, bytes]:
            if self._hang:
                await asyncio.sleep(10)
            for arg in self._cmd:
                if arg.startswith("-sOutputFile="):
                    out_file = Path(arg.split("=", 1)[1])
                    _write_solid_png(out_file, size=(2000, 1000))
            self.returncode = 0
            return b"", b""

        async def wait(self) -> int:
            self.returncode = -1
            return -1

        def kill(self) -> None:
            self.returncode = -1

        def terminate(self) -> None:
            self.returncode = -1

    hang_mode = {"active": False}

    async def fake_exec(*cmd: str, **_kwargs):
        cmd_list = list(cmd)
        if cmd_list[0].lower() == "taskkill":
            return SimpleNamespace(returncode=0, wait=lambda: asyncio.sleep(0))
        recorded_cmds.append(cmd_list)
        return FakeProc(cmd_list, hang=hang_mode["active"])

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)

    work = tmp_path / "work_eps"
    prep = await prepare_media(
        evil_eps,
        work,
        ghostscript_path="C:/gs/gswin64c.exe",
    )
    assert prep.is_vector is True
    assert len(prep.vision_paths) == 1
    with Image.open(prep.vision_paths[0]) as out_img:
        assert out_img.format == "JPEG"
        assert out_img.size == (1024, 512)
    # No intermediate Ghostscript raw PNG left behind
    assert list(work.glob("*_gs_raw.png")) == []
    assert "-dSAFER" in recorded_cmds[0]
    assert "--" in recorded_cmds[0]

    # Timeout cleans up and terminates process tree
    terminated_pids: list[int] = []

    async def spy_terminate(proc) -> None:
        terminated_pids.append(proc.pid)
        proc.kill()

    monkeypatch.setattr(media_prep_service, "terminate_process_tree", spy_terminate)
    hang_mode["active"] = True
    with pytest.raises(MediaPrepError) as exc_to:
        await rasterize_eps_ai_to_vision_jpg(
            evil_eps,
            work / "timeout.jpg",
            work_dir=work,
            ghostscript_path="C:/gs/gswin64c.exe",
            timeout_seconds=0.1,
        )
    assert exc_to.value.code == "GHOSTSCRIPT_TIMEOUT"
    assert terminated_pids == [43210]

    # Pre-set cancel event aborts immediately
    cancel = asyncio.Event()
    cancel.set()
    with pytest.raises(MediaPrepError) as exc_cancel:
        await rasterize_eps_ai_to_vision_jpg(
            ai_file,
            work / "cancel.jpg",
            work_dir=work,
            ghostscript_path="C:/gs/gswin64c.exe",
            cancel_event=cancel,
        )
    assert exc_cancel.value.code == "MEDIA_PREP_CANCELLED"

    # Missing Ghostscript executable raises GHOSTSCRIPT_NOT_FOUND
    monkeypatch.setattr(media_prep_service, "get_tool_path", lambda _t: None)
    with pytest.raises(MediaPrepError) as exc_missing:
        await rasterize_eps_ai_to_vision_jpg(ai_file, work / "missing.jpg", work_dir=work)
    assert exc_missing.value.code == "GHOSTSCRIPT_NOT_FOUND"


@pytest.mark.asyncio
async def test_prepare_video_frames_ffmpeg_and_opencv_fallback(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    assert compute_sample_timestamps(10.0, 3) == [2.0, 5.0, 8.0]
    assert compute_sample_timestamps(0.0, 3) == [0.0]

    video_file = tmp_path / "sample_clip.mp4"
    video_file.write_bytes(b"fake-mp4-data")

    ffmpeg_calls: list[list[str]] = []

    class FakeMediaProc:
        def __init__(self, cmd: list[str]) -> None:
            self.pid = 54321
            self.returncode = 0
            self._cmd = cmd

        async def communicate(self) -> tuple[bytes, bytes]:
            exe = Path(self._cmd[0]).name.lower()
            if "ffprobe" in exe:
                return b"10.0\n", b""
            out_png = Path(self._cmd[-1])
            _write_solid_png(out_png, size=(1920, 1080), color=(30, 80, 120))
            return b"", b""

        async def wait(self) -> int:
            return 0

    async def fake_exec(*cmd: str, **_kwargs):
        cmd_list = list(cmd)
        ffmpeg_calls.append(cmd_list)
        return FakeMediaProc(cmd_list)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)

    work = tmp_path / "work_video"
    prep = await prepare_media(
        video_file,
        work,
        ffmpeg_path="C:/tools/ffmpeg/bin/ffmpeg.exe",
        ffprobe_path="C:/tools/ffmpeg/bin/ffprobe.exe",
    )
    assert prep.media_type == "video"
    assert prep.is_video is True
    assert len(prep.vision_paths) == 3
    for frame_path in prep.vision_paths:
        with Image.open(frame_path) as img:
            assert img.format == "JPEG"
            assert img.size == (1024, 576)
    assert list(work.glob("*_frame_*.png")) == []

    # Verify timestamps passed to ffmpeg match 20%, 50%, 80% of 10.0s
    ss_values = [cmd[cmd.index("-ss") + 1] for cmd in ffmpeg_calls if "-ss" in cmd]
    assert ss_values == ["2.000", "5.000", "8.000"]

    # Missing both FFmpeg and OpenCV fails fast with VIDEO_BACKEND_MISSING
    monkeypatch.setattr(media_prep_service, "get_tool_path", lambda _t: None)
    monkeypatch.setitem(sys.modules, "cv2", None)
    with pytest.raises(MediaPrepError) as exc_no_backend:
        await prepare_media(video_file, tmp_path / "work_nobackend")
    assert exc_no_backend.value.code == "VIDEO_BACKEND_MISSING"

    # Optional OpenCV fallback works when FFmpeg is absent (no numpy needed in test env)
    fake_cv2 = ModuleType("cv2")
    fake_cv2.CAP_PROP_FRAME_COUNT = 7
    fake_cv2.CAP_PROP_POS_FRAMES = 1
    fake_cv2.COLOR_BGR2RGB = 4

    class FakeCap:
        def isOpened(self) -> bool:
            return True

        def get(self, _prop: int) -> float:
            return 100.0

        def set(self, _prop: int, _val: float) -> bool:
            return True

        def read(self):
            return True, object()

        def release(self) -> None:
            return None

    fake_cv2.VideoCapture = lambda _path: FakeCap()  # type: ignore[attr-defined]
    fake_cv2.cvtColor = lambda arr, _code: arr  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "cv2", fake_cv2)
    monkeypatch.setattr(
        Image,
        "fromarray",
        lambda _arr: Image.new("RGB", (32, 16), color=(10, 20, 30)),
    )

    cv_prep = await prepare_media(video_file, tmp_path / "work_cv")
    assert len(cv_prep.vision_paths) == 3
    shutil.rmtree(work, ignore_errors=True)


@pytest.mark.asyncio
async def test_prepare_tiff_and_gif_pillow_fallbacks(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    # 1. TIFF image prepares single-pass resized vision JPEG
    src_tiff = tmp_path / "studio_scan.tiff"
    tiff_img = Image.new("RGB", (2048, 1024), color=(14, 150, 140))
    try:
        tiff_img.save(src_tiff, format="TIFF")
    finally:
        tiff_img.close()

    res_tiff = await prepare_media(src_tiff, tmp_path / "work_tiff")
    assert res_tiff.media_type == "image"
    assert res_tiff.is_video is False
    assert len(res_tiff.vision_paths) == 1
    with Image.open(res_tiff.vision_paths[0]) as out_tiff:
        assert out_tiff.format == "JPEG"
        assert out_tiff.size == (DEFAULT_VISION_MAX_EDGE_PX, 512)

    # 2. Static GIF without FFmpeg/OpenCV falls back to Pillow cleanly
    monkeypatch.setattr(media_prep_service, "get_tool_path", lambda _t: None)
    monkeypatch.setitem(sys.modules, "cv2", None)

    static_gif = tmp_path / "static_banner.gif"
    gif_frame = Image.new("RGB", (1400, 700), color=(20, 120, 180))
    try:
        gif_frame.save(static_gif, format="GIF")
    finally:
        gif_frame.close()

    res_static = await prepare_media(static_gif, tmp_path / "work_static_gif")
    assert res_static.media_type == "video"
    assert res_static.is_video is True
    assert len(res_static.vision_paths) == 1
    with Image.open(res_static.vision_paths[0]) as out_static:
        assert out_static.format == "JPEG"
        assert out_static.size == (DEFAULT_VISION_MAX_EDGE_PX, 512)

    # 3. Animated GIF extracts multiple sampled frames when FFmpeg exits non-zero
    anim_gif = tmp_path / "animated_loop.gif"
    frames = [
        Image.new("RGB", (400, 200), color=color)
        for color in ((255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0), (0, 255, 255))
    ]
    try:
        frames[0].save(
            anim_gif,
            format="GIF",
            save_all=True,
            append_images=frames[1:],
            duration=80,
            loop=0,
        )
    finally:
        for fr in frames:
            fr.close()

    class FailingFfmpegProc:
        pid = 65432
        returncode = 1

        async def communicate(self) -> tuple[bytes, bytes]:
            return b"", b"ffmpeg error on gif"

        async def wait(self) -> int:
            return 1

    async def failing_ffmpeg(*_cmd: str, **_kwargs):
        return FailingFfmpegProc()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", failing_ffmpeg)

    res_anim = await prepare_media(
        anim_gif,
        tmp_path / "work_anim_gif",
        ffmpeg_path="C:/tools/ffmpeg.exe",
        ffprobe_path="C:/tools/ffprobe.exe",
    )
    assert res_anim.media_type == "video"
    assert res_anim.is_video is True
    assert len(res_anim.vision_paths) == 3
    for frame_path in res_anim.vision_paths:
        with Image.open(frame_path) as out_anim:
            assert out_anim.format == "JPEG"
            assert out_anim.size == (400, 200)


@pytest.mark.asyncio
async def test_media_prep_semaphores_ffmpeg_threads_and_one_pass_video_thumbs(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    frame_cmd = build_ffmpeg_frame_args(
        "C:/tools/ffmpeg.exe",
        tmp_path / "clip.mp4",
        1.25,
        tmp_path / "frame.png",
    )
    assert "-threads" in frame_cmd
    threads_idx = frame_cmd.index("-threads")
    assert frame_cmd[threads_idx + 1] == "2"

    heavy_limit = compute_heavy_subprocess_limit()
    light_limit = compute_light_media_limit()
    assert 2 <= heavy_limit <= 4
    assert 1 <= light_limit <= 6
    assert get_heavy_subprocess_semaphore() is get_heavy_subprocess_semaphore()
    assert get_light_media_semaphore() is get_light_media_semaphore()
    assert get_video_thumbnail_semaphore() is get_video_thumbnail_semaphore()

    thumb_cmd = build_ffmpeg_thumbnail_args(
        "C:/tools/ffmpeg.exe",
        tmp_path / "clip.mp4",
        tmp_path / "thumb.jpg",
        320,
        seek_seconds=0.5,
    )
    assert "-threads" in thumb_cmd
    assert thumb_cmd[thumb_cmd.index("-threads") + 1] == "2"
    assert thumb_cmd[thumb_cmd.index("-ss") + 1] == "0.500"
    assert thumb_cmd[thumb_cmd.index("-frames:v") + 1] == "1"
    assert (
        thumb_cmd[thumb_cmd.index("-vf") + 1]
        == "scale='min(320,iw)':'min(320,ih)':force_original_aspect_ratio=decrease"
    )

    from app.core.config import reset_settings_cache

    monkeypatch.setenv("RJ_APP_DATA_DIR", str(tmp_path / "thumb_data"))
    reset_settings_cache()
    try:
        monkeypatch.setattr(thumbnail_service, "get_tool_path", lambda t: "C:/tools/ffmpeg.exe" if t == "ffmpeg" else None)

        seek_calls: list[tuple[str, str]] = []
        active_now = 0
        max_active = 0

        class ThumbProc:
            pid = 4242

            def __init__(self, out_file: Path, seek_val: str, fail_half: bool) -> None:
                self._out_file = out_file
                self._seek_val = seek_val
                self._fail = fail_half and seek_val.startswith("0.5")
                self.returncode = 1 if self._fail else 0

            async def communicate(self) -> tuple[bytes, bytes]:
                nonlocal active_now, max_active
                active_now += 1
                max_active = max(max_active, active_now)
                try:
                    await asyncio.sleep(0.02)
                    if not self._fail:
                        self._out_file.parent.mkdir(parents=True, exist_ok=True)
                        img = Image.new("RGB", (320, 180), color=(10, 140, 130))
                        try:
                            img.save(self._out_file, format="JPEG")
                        finally:
                            img.close()
                        return b"", b""
                    return b"", b"seek past eof"
                finally:
                    active_now -= 1

        async def fake_exec(*cmd: str, **_kwargs):
            cmd_list = list(cmd)
            seek_val = cmd_list[cmd_list.index("-ss") + 1]
            in_name = Path(cmd_list[cmd_list.index("-i") + 1]).name
            out_path = Path(cmd_list[-1])
            seek_calls.append((in_name, seek_val))
            return ThumbProc(out_path, seek_val, fail_half=(in_name == "short.mp4"))

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)

        # Short clip falls back from 0.500s to 0.000s; remaining clips finish in 1 pass at 0.500s.
        clips: list[Path] = []
        for idx, name in enumerate(["short.mp4", "c1.mp4", "c2.mp4", "c3.mp4", "c4.mp4", "c5.mp4"]):
            p = tmp_path / "clips" / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(f"mp4-{idx}".encode())
            clips.append(p)

        results = await asyncio.gather(*(get_or_create_thumbnail(c, max_size=320) for c in clips))
        assert all(res.is_file() and res.stat().st_size > 0 for res in results)
        assert max_active <= 4
        assert ("short.mp4", "0.500") in seek_calls
        assert ("short.mp4", "0.000") in seek_calls
        for idx in range(1, 6):
            clip_seeks = [s for fname, s in seek_calls if fname == f"c{idx}.mp4"]
            assert clip_seeks == ["0.500"]
    finally:
        reset_settings_cache()


@pytest.mark.asyncio
async def test_addendum10_persistent_canonical_560_thumbs_fast_gs_svg_and_lru_eviction(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.core.config import get_settings, reset_settings_cache

    monkeypatch.setenv("RJ_APP_DATA_DIR", str(tmp_path / "app_data_536"))
    reset_settings_cache()
    try:
        active = get_settings()

        # 1) Fast direct-JPEG Ghostscript thumbnail arguments enforce -dSAFER, -sDEVICE=jpeg, -r96, --
        eps_src = tmp_path / "vector_thumb.eps"
        eps_src.write_bytes(b"%!PS-Adobe-3.0 EPSF-3.0\n")
        gs_thumb_args = build_ghostscript_thumbnail_args("C:/gs/gswin64c.exe", eps_src, tmp_path / "raw.jpg")
        assert "-dSAFER" in gs_thumb_args
        assert "-sDEVICE=jpeg" in gs_thumb_args
        assert "-dJPEGQ=80" in gs_thumb_args
        assert "-r96" in gs_thumb_args
        assert "-dGraphicsAlphaBits=2" in gs_thumb_args
        assert "-dTextAlphaBits=2" in gs_thumb_args
        assert "-dEPSCrop" in gs_thumb_args
        assert gs_thumb_args[-2] == "--"
        assert gs_thumb_args[-1] == str(eps_src.resolve())

        # 2) Portrait and landscape SVGs pass bounded dimension directly to resvg_py
        resvg_calls: list[dict[str, object]] = []
        orig_svg_to_bytes = media_prep_service.resvg_py.svg_to_bytes

        def spy_svg_to_bytes(**kwargs):
            resvg_calls.append(dict(kwargs))
            return orig_svg_to_bytes(**kwargs)

        monkeypatch.setattr(media_prep_service.resvg_py, "svg_to_bytes", spy_svg_to_bytes)
        wide_svg = tmp_path / "wide.svg"
        wide_svg.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="2240" height="560" viewBox="0 0 2240 560">'
            '<rect width="2240" height="560" fill="#14b8a6"/></svg>',
            encoding="utf-8",
        )
        tall_svg = tmp_path / "tall.svg"
        tall_svg.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 2240">'
            '<rect width="560" height="2240" fill="#079183"/></svg>',
            encoding="utf-8",
        )
        wide_out, _ = rasterize_svg_to_vision_jpg(wide_svg, tmp_path / "wide.jpg", max_edge_px=560)
        tall_out, _ = rasterize_svg_to_vision_jpg(tall_svg, tmp_path / "tall.jpg", max_edge_px=560)
        assert resvg_calls[0].get("width") == 560 and "height" not in resvg_calls[0]
        assert resvg_calls[1].get("height") == 560 and "width" not in resvg_calls[1]
        with Image.open(wide_out) as im_w, Image.open(tall_out) as im_t:
            assert im_w.size == (560, 140)
            assert im_t.size == (140, 560)

        # 3) Canonical 560px disk cache lives under cache/thumbs/, survives cleanup_stale_temp_dirs, and reuses 1 render
        gs_spawn_count = 0

        class FakeGsThumbProc:
            pid = 55110
            returncode = 0

            def __init__(self, out_file: Path) -> None:
                self._out = out_file

            async def communicate(self) -> tuple[bytes, bytes]:
                self._out.parent.mkdir(parents=True, exist_ok=True)
                img = Image.new("RGB", (480, 320), color=(9, 145, 131))
                try:
                    img.save(self._out, format="JPEG", quality=80)
                finally:
                    img.close()
                return b"", b""

        async def fake_gs_exec(*cmd: str, **_kwargs):
            nonlocal gs_spawn_count
            gs_spawn_count += 1
            out_arg = next(a for a in cmd if a.startswith("-sOutputFile="))
            return FakeGsThumbProc(Path(out_arg.split("=", 1)[1]))

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_gs_exec)

        p180 = await get_or_create_thumbnail(eps_src, max_size=180, ghostscript_path="C:/gs/gswin64c.exe")
        p320 = await get_or_create_thumbnail(eps_src, max_size=320, ghostscript_path="C:/gs/gswin64c.exe")
        p560 = await get_or_create_thumbnail(eps_src, max_size=560, ghostscript_path="C:/gs/gswin64c.exe")
        assert gs_spawn_count == 1
        assert p180 == p320 == p560
        assert p560.parent == (active.cache_dir / "thumbs").resolve()

        # Stale temp cleanup clears temp/ without deleting persistent cache/thumbs/
        orphan = active.temp_dir / "orphan_dir"
        orphan.mkdir(parents=True, exist_ok=True)
        (orphan / "scratch.tmp").write_bytes(b"tmp")
        assert cleanup_stale_temp_dirs() >= 1
        assert not orphan.exists()
        assert p560.is_file()

        # Direct thumbnail helper also works cleanly
        direct_eps = await rasterize_eps_ai_to_thumbnail_jpg(
            eps_src,
            tmp_path / "direct_gs_thumb.jpg",
            work_dir=tmp_path / "gs_work",
            ghostscript_path="C:/gs/gswin64c.exe",
        )
        assert direct_eps.is_file()
        assert gs_spawn_count == 2

        # 4) Pipeline preview seeding writes canonical 560px cache JPEG cleanly
        seed_img = tmp_path / "seed_src.png"
        _write_solid_png(seed_img, size=(1200, 600))
        vision_jpg = tmp_path / "vision_1024.jpg"
        Image.new("RGB", (1024, 512), color=(20, 160, 140)).save(vision_jpg, format="JPEG")
        seeded = seed_thumbnail_from_preview(seed_img, vision_jpg)
        assert seeded is not None and seeded.is_file()
        with Image.open(seeded) as seeded_im:
            assert max(seeded_im.size) == CANONICAL_THUMB_SIZE_PX
        # Subsequent get_or_create_thumbnail hits seeded cache even if source format were expensive
        assert await get_or_create_thumbnail(seed_img, max_size=560) == seeded

        # 5) Bounded LRU disk eviction removes oldest thumbnails first
        evict_dir = tmp_path / "evict_thumbs"
        evict_dir.mkdir(parents=True, exist_ok=True)
        import os

        for idx in range(4):
            f = evict_dir / f"t_{idx}.jpg"
            f.write_bytes(b"x" * 2048)
            os.utime(f, (1_700_000_000 + idx * 10, 1_700_000_000 + idx * 10))
        evicted = evict_thumbnail_cache_if_needed(evict_dir, max_files=2, max_bytes=10_000_000)
        assert evicted == 2
        assert sorted(p.name for p in evict_dir.glob("*.jpg")) == ["t_2.jpg", "t_3.jpg"]
    finally:
        reset_settings_cache()


@pytest.mark.asyncio
async def test_addendum10_psd_composite_prep_thumbnail_and_no_composite_error(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import struct

    from app.core.config import reset_settings_cache

    assert classify_media_type("layered_card.PSD") == "image"

    w, h = 160, 120
    header = struct.pack(">4sH6sHIIHH", b"8BPS", 1, b"\x00" * 6, 3, h, w, 8, 3)
    empty_sections = struct.pack(">III", 0, 0, 0)
    planes = bytes([14] * (w * h)) + bytes([184] * (w * h)) + bytes([166] * (w * h))
    valid_psd = tmp_path / "layered_card.psd"
    valid_psd.write_bytes(header + empty_sections + struct.pack(">H", 0) + planes)

    monkeypatch.setenv("RJ_APP_DATA_DIR", str(tmp_path / "psd_app_data"))
    reset_settings_cache()
    try:
        prep = await prepare_media(valid_psd, tmp_path / "psd_work")
        assert prep.media_type == "image"
        assert prep.extension == ".psd"
        assert len(prep.vision_paths) == 1
        with Image.open(prep.vision_paths[0]) as out_img:
            assert out_img.format == "JPEG"
            assert out_img.mode == "RGB"
            assert out_img.size == (160, 120)

        thumb_path = await get_or_create_thumbnail(valid_psd, max_size=560)
        assert thumb_path.is_file()
        assert thumb_path.stat().st_size > 0

        # PSD missing composite image data raises actionable PSD_PREP_FAILED guidance
        no_comp_psd = tmp_path / "no_composite.psd"
        no_comp_psd.write_bytes(header + empty_sections)
        with pytest.raises(MediaPrepError) as exc_psd:
            await prepare_media(no_comp_psd, tmp_path / "psd_work_bad")
        assert exc_psd.value.code == "PSD_PREP_FAILED"
        assert "maximize compatibility" in str(exc_psd.value).lower()
    finally:
        reset_settings_cache()


@pytest.mark.asyncio
async def test_subphase67_thumbnail_bounding_box_and_throttled_offloaded_eviction(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    import threading

    from app.core.config import reset_settings_cache
    from app.services import thumbnail_service
    from app.services.thumbnail_service import (
        build_ffmpeg_thumbnail_args,
        get_or_create_thumbnail,
        reset_thumbnail_eviction_state,
    )

    cmd = build_ffmpeg_thumbnail_args(
        "C:/tools/ffmpeg.exe",
        tmp_path / "portrait_9_16.mp4",
        tmp_path / "thumb.jpg",
        560,
    )
    assert (
        cmd[cmd.index("-vf") + 1]
        == "scale='min(560,iw)':'min(560,ih)':force_original_aspect_ratio=decrease"
    )

    monkeypatch.setenv("RJ_APP_DATA_DIR", str(tmp_path / "thumb_throttle_data"))
    reset_settings_cache()
    reset_thumbnail_eviction_state()
    try:
        evict_threads: list[int] = []
        loop_thread = threading.get_ident()

        def fake_evict(cache_dir=None, **_kwargs) -> int:
            evict_threads.append(threading.get_ident())
            return 0

        monkeypatch.setattr(thumbnail_service, "evict_thumbnail_cache_if_needed", fake_evict)

        for idx in range(3):
            img_path = tmp_path / f"src_{idx}.png"
            _write_solid_png(img_path, size=(120 + idx * 10, 120))
            await get_or_create_thumbnail(img_path, max_size=560)

        # Only the first write triggers eviction (initial timestamp 0.0); subsequent writes are throttled.
        assert len(evict_threads) == 1
        assert evict_threads[0] != loop_thread
    finally:
        reset_thumbnail_eviction_state()
        reset_settings_cache()


@pytest.mark.asyncio
async def test_subphase71_decompression_bomb_converted_to_item_fatal_and_http_422(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    from app.core.config import reset_settings_cache
    from app.services.media_prep_service import (
        _extract_gif_frames_pillow_sync,
        prepare_image_for_vision,
    )
    from app.services.thumbnail_service import ThumbnailError

    monkeypatch.setenv("RJ_APP_DATA_DIR", str(tmp_path / "bomb_app_data"))
    reset_settings_cache()
    try:
        src_jpg = tmp_path / "huge_panorama.jpg"
        _write_solid_png(src_jpg, size=(64, 64))
        src_psd = tmp_path / "huge_layered.psd"
        src_psd.write_bytes(b"8BPS" + b"\x00" * 32)
        src_svg = tmp_path / "huge_vector.svg"
        src_svg.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">'
            '<rect width="64" height="64" fill="#14b8a6"/></svg>',
            encoding="utf-8",
        )
        src_eps = tmp_path / "huge_vector.eps"
        src_eps.write_bytes(b"%!PS-Adobe-3.0 EPSF-3.0\n")
        src_gif = tmp_path / "huge_loop.gif"
        Image.new("RGB", (32, 32), color=(10, 20, 30)).save(src_gif, format="GIF")
        preview_jpg = tmp_path / "preview.jpg"
        Image.new("RGB", (64, 64), color=(10, 20, 30)).save(preview_jpg, format="JPEG")

        def raise_bomb(*_args, **_kwargs):
            raise Image.DecompressionBombError(
                "Image size (250000000 pixels) exceeds limit of 178956970 pixels."
            )

        monkeypatch.setattr(Image, "open", raise_bomb)

        # 1) prepare_image_for_vision (raster + PSD) -> item-fatal IMAGE_TOO_LARGE
        with pytest.raises(MediaPrepError) as exc_jpg:
            prepare_image_for_vision(src_jpg, tmp_path / "out_jpg.jpg")
        assert exc_jpg.value.code == "IMAGE_TOO_LARGE"
        assert exc_jpg.value.is_item_fatal is True

        with pytest.raises(MediaPrepError) as exc_psd:
            prepare_image_for_vision(src_psd, tmp_path / "out_psd.jpg")
        assert exc_psd.value.code == "IMAGE_TOO_LARGE"
        assert exc_psd.value.is_item_fatal is True

        # 2) rasterize_svg_to_vision_jpg -> item-fatal IMAGE_TOO_LARGE
        with pytest.raises(MediaPrepError) as exc_svg:
            rasterize_svg_to_vision_jpg(src_svg, tmp_path / "out_svg.jpg")
        assert exc_svg.value.code == "IMAGE_TOO_LARGE"
        assert exc_svg.value.is_item_fatal is True

        # 3) _extract_gif_frames_pillow_sync -> item-fatal IMAGE_TOO_LARGE
        with pytest.raises(MediaPrepError) as exc_gif:
            _extract_gif_frames_pillow_sync(
                src_gif,
                tmp_path / "gif_work",
                num_frames=2,
                max_edge_px=512,
                jpeg_quality=80,
                cancel_event=None,
            )
        assert exc_gif.value.code == "IMAGE_TOO_LARGE"
        assert exc_gif.value.is_item_fatal is True

        # 4) rasterize_eps_ai_to_thumbnail_jpg -> item-fatal IMAGE_TOO_LARGE
        class FakeGsProc:
            pid = 77701
            returncode = 0

            def __init__(self, out_file: Path) -> None:
                self._out = out_file

            async def communicate(self) -> tuple[bytes, bytes]:
                self._out.parent.mkdir(parents=True, exist_ok=True)
                self._out.write_bytes(b"\xff\xd8\xff\xd9")
                return b"", b""

        async def fake_gs_exec(*cmd: str, **_kwargs):
            out_arg = next(a for a in cmd if a.startswith("-sOutputFile="))
            return FakeGsProc(Path(out_arg.split("=", 1)[1]))

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_gs_exec)
        with pytest.raises(MediaPrepError) as exc_eps:
            await rasterize_eps_ai_to_thumbnail_jpg(
                src_eps,
                tmp_path / "out_eps_thumb.jpg",
                work_dir=tmp_path / "eps_work",
                ghostscript_path="C:/gs/gswin64c.exe",
            )
        assert exc_eps.value.code == "IMAGE_TOO_LARGE"
        assert exc_eps.value.is_item_fatal is True

        # 5) seed_thumbnail_from_preview returns None cleanly without crashing
        assert seed_thumbnail_from_preview(src_jpg, preview_jpg) is None

        # 6) get_or_create_thumbnail maps DecompressionBombError to HTTP 422 ThumbnailError
        with pytest.raises(ThumbnailError) as exc_thumb:
            await get_or_create_thumbnail(src_jpg, max_size=560)
        assert exc_thumb.value.status_code == 422
        assert exc_thumb.value.code == "IMAGE_TOO_LARGE"

        # Direct defense-in-depth catch if a helper raises DecompressionBombError directly
        monkeypatch.setattr(thumbnail_service, "prepare_image_for_vision", raise_bomb)
        with pytest.raises(ThumbnailError) as exc_direct:
            await get_or_create_thumbnail(src_jpg, max_size=560)
        assert exc_direct.value.status_code == 422
        assert exc_direct.value.code == "IMAGE_TOO_LARGE"
    finally:
        reset_settings_cache()

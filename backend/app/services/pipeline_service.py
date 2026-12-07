"""Non-destructive single-asset metadata generation, copy, rename, and ExifTool pipeline."""

from __future__ import annotations

import asyncio
import contextlib
import os
import shutil
import tempfile
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.core.ai_client import AsyncAiClient, build_vision_messages, parse_api_keys
from app.core.ai_prompt import (
    build_metadata_prompt,
    build_prompt_config_from_settings,
    normalize_priority,
    resolve_prompt_bounds,
    sync_custom_bounds_override,
)
from app.core.errors import AiClientError, is_fatal_ai_error, is_item_fatal_ai_error
from app.core.provider_presets import get_provider_preset, normalize_legacy_provider
from app.core.sanitizer import MalformedJsonError, sanitize_filename, sanitize_metadata
from app.core.security import is_encrypted_secret_token
from app.db.models import ItemStatus
from app.services.category_service import resolve_categories
from app.services.csv_service import SUPPORTED_PLATFORMS
from app.services.exif_service import ExifMetadata, ExifStatus, ExifToolWorker, embed_metadata
from app.services.media_prep_service import (
    DEFAULT_VISION_JPEG_QUALITY,
    DEFAULT_VISION_MAX_EDGE_PX,
    MediaPrepError,
    classify_media_type,
    prepare_media,
)
from app.services.thumbnail_service import seed_thumbnail_from_preview

SAFE_EXIF_STATUSES_FOR_CLEANUP: frozenset[str] = frozenset(
    {
        ExifStatus.OK.value,
        ExifStatus.SKIPPED_DISABLED.value,
        ExifStatus.SKIPPED_CSV_ONLY.value,
        ExifStatus.SKIPPED_UNSUPPORTED.value,
        ExifStatus.NO_METADATA.value,
    }
)

_MEDIA_SUBDIR_MAP: dict[str, str] = {
    "image": "Images",
    "vector": "Vectors",
    "video": "Videos",
}


@dataclass(frozen=True)
class PipelineConfig:
    """Immutable snapshot of pipeline settings for one batch execution."""

    input_dir: str
    output_dir: str
    provider: str
    model: str
    custom_base_url: str
    api_keys: tuple[str, ...]
    priority: str = "Detailed"
    title_min_words: int = 6
    title_max_chars: int = 180
    desc_min_words: int = 6
    desc_max_chars: int = 180
    custom_title_min: int = 6
    custom_title_max: int = 180
    custom_desc_min: int = 6
    custom_desc_max: int = 180
    keyword_count: int = 49
    hint: str = ""
    custom_instruction: str = ""
    inject_keywords: str = ""
    auto_category: bool = True
    rename: bool = False
    auto_foldering: bool = False
    auto_retry: bool = True
    embedding_enabled: bool = True
    embed_png_xmp: bool = False
    move_processed_originals: bool = False
    country_123rf: str = "ID"
    auto_export_csv: bool = True
    csv_export_platforms: tuple[str, ...] = SUPPORTED_PLATFORMS
    auto_detect_mature_nudity: bool = False
    editorial_content: bool = False
    editorial_location: str = ""
    editorial_date: str = ""
    vision_max_edge_px: int = DEFAULT_VISION_MAX_EDGE_PX
    vision_jpeg_quality: int = DEFAULT_VISION_JPEG_QUALITY
    workers: int = 3
    delay_seconds: float = 0.0
    language: str = "en"
    exiftool_path: str | None = None
    ghostscript_path: str | None = None
    ffmpeg_path: str | None = None
    ffprobe_path: str | None = None
    media_timeout_seconds: float = 60.0
    exif_timeout_seconds: float = 30.0
    ai_timeout_seconds: float = 120.0

    def to_settings_dict(self) -> dict[str, Any]:
        """Return a settings dictionary compatible with ``build_prompt_config_from_settings``."""
        return {
            "priority": self.priority,
            "title_min_words": self.title_min_words,
            "title_max_chars": self.title_max_chars,
            "desc_min_words": self.desc_min_words,
            "desc_max_chars": self.desc_max_chars,
            "custom_title_min": self.custom_title_min,
            "custom_title_max": self.custom_title_max,
            "custom_desc_min": self.custom_desc_min,
            "custom_desc_max": self.custom_desc_max,
            "keyword_count": self.keyword_count,
            "hint": self.hint,
            "custom_instruction": self.custom_instruction,
            "inject_keywords": self.inject_keywords,
            "auto_kategori": self.auto_category,
            "auto_detect_mature_nudity": self.auto_detect_mature_nudity,
            "language": self.language,
        }


@dataclass(frozen=True)
class PipelineItemResult:
    """Authoritative result returned by ``process_single_asset``."""

    status: ItemStatus
    output_path: str | None = None
    size_bytes: int = 0
    title: str = ""
    description: str = ""
    keywords: tuple[str, ...] = ()
    adobe_category_id: str = ""
    shutterstock_category: str = ""
    platform_meta: dict[str, str] = field(default_factory=dict)
    exif_status: str = "pending"
    exif_error_category: str | None = None
    error_code: str | None = None
    error_message: str | None = None
    http_status: int | None = None
    is_fatal: bool = False
    is_item_fatal: bool = False


def _safe_file_size(path: Path | str | None) -> int:
    if path is None:
        return 0
    try:
        candidate = Path(path)
        if candidate.is_file():
            return int(candidate.stat().st_size)
    except OSError:
        pass
    return 0


def _to_int(val: Any, default: int, low: int, high: int) -> int:
    try:
        parsed = int(val)
    except (TypeError, ValueError):
        parsed = default
    return max(low, min(high, parsed))


def _to_float(val: Any, default: float, low: float, high: float) -> float:
    try:
        parsed = float(val)
    except (TypeError, ValueError):
        parsed = default
    return max(low, min(high, parsed))


def _resolve_provider_keys(merged: dict[str, Any], provider: str) -> tuple[str, ...]:
    keys_map = merged.get("api_keys_by_provider")
    if not isinstance(keys_map, dict):
        return ()
    candidates: list[str] = [provider.strip()]
    try:
        preset = get_provider_preset(provider)
        candidates.extend([preset.name, preset.id])
    except AiClientError:
        candidates.append(provider.strip().lower())

    resolved_pool: list[str] = []
    for key_name in candidates:
        if not key_name:
            continue
        raw_pool = keys_map.get(key_name)
        if raw_pool:
            parsed = parse_api_keys(raw_pool)
            if parsed:
                resolved_pool = parsed
                break
    if not resolved_pool:
        lower_cands = {c.casefold() for c in candidates if c}
        for key_name, raw_pool in keys_map.items():
            if str(key_name or "").strip().casefold() in lower_cands and raw_pool:
                parsed = parse_api_keys(raw_pool)
                if parsed:
                    resolved_pool = parsed
                    break

    if any(is_encrypted_secret_token(key) for key in resolved_pool):
        raise AiClientError(
            "OS safeStorage encryption is unavailable; stored API keys could not be decrypted. Restart the app or re-enter your API keys in Workspace -> AI Engine.",
            code="SAFE_STORAGE_UNAVAILABLE",
            status=503,
        )
    return tuple(resolved_pool)


def _resolve_provider_model(merged: dict[str, Any], provider: str) -> str:
    explicit = str(merged.get("model") or "").strip()
    if explicit:
        return explicit
    selected_map = merged.get("selected_model_by_provider")
    if not isinstance(selected_map, dict):
        return ""
    candidates: list[str] = [provider]
    try:
        preset = get_provider_preset(provider)
        candidates.extend([preset.name, preset.id])
    except AiClientError:
        candidates.append(provider.strip().lower())
    for key_name in candidates:
        model_val = str(selected_map.get(key_name) or "").strip()
        if model_val:
            return model_val
    return ""


def build_pipeline_config(
    settings: dict[str, Any],
    *,
    input_dir: str | None = None,
    output_dir: str | None = None,
    overrides: dict[str, Any] | None = None,
) -> PipelineConfig:
    """Assemble an immutable ``PipelineConfig`` from persisted settings and run overrides."""
    merged = dict(settings or {})
    if overrides:
        for k, v in overrides.items():
            if v is not None:
                merged[k] = v
        sync_custom_bounds_override(merged, overrides)

    raw_provider = str(merged.get("provider") or "Gemini").strip()
    custom_url = str(merged.get("custom_base_url") or "").strip()
    try:
        provider_name = get_provider_preset(raw_provider).name
    except AiClientError:
        provider_name = normalize_legacy_provider(raw_provider, custom_url)

    emb_raw = merged.get("embedding", "Enable")
    if isinstance(emb_raw, bool):
        embedding_enabled = emb_raw
    else:
        embedding_enabled = str(emb_raw or "Enable").strip().lower() != "disable"

    if "embedding_enabled" in merged and merged["embedding_enabled"] is not None:
        embedding_enabled = bool(merged["embedding_enabled"])

    auto_cat = merged.get("auto_kategori")
    if auto_cat is None:
        auto_cat = merged.get("auto_category", True)

    delay_raw = merged.get("delay_seconds")
    if delay_raw is None:
        delay_raw = merged.get("delay", 0.0)

    resolved_in = str(input_dir if input_dir is not None else merged.get("input_dir") or "").strip()
    resolved_out = str(
        output_dir if output_dir is not None else merged.get("output_dir") or ""
    ).strip()

    raw_platforms = merged.get("csv_export_platforms")
    if raw_platforms is None:
        export_platforms = SUPPORTED_PLATFORMS
    else:
        valid_plat_set = set(SUPPORTED_PLATFORMS)
        normalized_plats: list[str] = []
        for entry in raw_platforms:
            key = str(entry or "").strip().lower()
            if key in valid_plat_set and key not in normalized_plats:
                normalized_plats.append(key)
        export_platforms = tuple(normalized_plats)

    return PipelineConfig(
        input_dir=resolved_in,
        output_dir=resolved_out,
        provider=provider_name,
        model=_resolve_provider_model(merged, provider_name),
        custom_base_url=str(merged.get("custom_base_url") or "").strip(),
        api_keys=_resolve_provider_keys(merged, provider_name),
        priority=normalize_priority(str(merged.get("priority") or "Detailed")),
        title_min_words=_to_int(merged.get("title_min_words"), 6, 1, 50),
        title_max_chars=_to_int(merged.get("title_max_chars"), 180, 20, 300),
        desc_min_words=_to_int(merged.get("desc_min_words"), 6, 1, 100),
        desc_max_chars=_to_int(merged.get("desc_max_chars"), 180, 20, 1000),
        custom_title_min=_to_int(merged.get("custom_title_min"), 6, 1, 50),
        custom_title_max=_to_int(merged.get("custom_title_max"), 180, 20, 300),
        custom_desc_min=_to_int(merged.get("custom_desc_min"), 6, 1, 100),
        custom_desc_max=_to_int(merged.get("custom_desc_max"), 180, 20, 1000),
        keyword_count=_to_int(merged.get("keyword_count"), 49, 5, 50),
        hint=str(merged.get("hint") or "").strip(),
        custom_instruction=str(merged.get("custom_instruction") or "").strip(),
        inject_keywords=str(merged.get("inject_keywords") or "").strip(),
        auto_category=bool(auto_cat),
        rename=bool(merged.get("rename", False)),
        auto_foldering=bool(merged.get("auto_foldering", False)),
        auto_retry=bool(merged.get("auto_retry", True)),
        embedding_enabled=embedding_enabled,
        embed_png_xmp=bool(merged.get("embed_png_xmp", False)),
        move_processed_originals=bool(merged.get("move_processed_originals", False)),
        country_123rf=str(merged.get("country_123rf") or "ID").strip().upper() or "ID",
        auto_export_csv=bool(merged.get("auto_export_csv", True)),
        csv_export_platforms=export_platforms,
        auto_detect_mature_nudity=bool(merged.get("auto_detect_mature_nudity", False)),
        editorial_content=bool(merged.get("editorial_content", False)),
        editorial_location=str(merged.get("editorial_location") or "").strip(),
        editorial_date=str(merged.get("editorial_date") or "").strip(),
        vision_max_edge_px=_to_int(
            merged.get("vision_max_edge_px"), DEFAULT_VISION_MAX_EDGE_PX, 512, 2048
        ),
        vision_jpeg_quality=_to_int(
            merged.get("vision_jpeg_quality"), DEFAULT_VISION_JPEG_QUALITY, 50, 95
        ),
        workers=_to_int(merged.get("workers"), 3, 1, 100),
        delay_seconds=_to_float(delay_raw, 0.0, 0.0, 3600.0),
        language=str(merged.get("language") or "en").strip() or "en",
        exiftool_path=merged.get("exiftool_path"),
        ghostscript_path=merged.get("ghostscript_path"),
        ffmpeg_path=merged.get("ffmpeg_path"),
        ffprobe_path=merged.get("ffprobe_path"),
        media_timeout_seconds=_to_float(merged.get("media_timeout_seconds"), 60.0, 1.0, 600.0),
        exif_timeout_seconds=_to_float(merged.get("exif_timeout_seconds"), 30.0, 1.0, 300.0),
        ai_timeout_seconds=_to_float(merged.get("ai_timeout_seconds"), 120.0, 1.0, 600.0),
    )


def resolve_output_subdir(output_dir: Path, media_type: str, auto_foldering: bool) -> Path:
    """Resolve destination folder with optional ``Images`` / ``Vectors`` / ``Videos`` bucketing."""
    if not auto_foldering:
        return output_dir
    sub = _MEDIA_SUBDIR_MAP.get(media_type)
    return (output_dir / sub) if sub else output_dir


def reserve_unique_output_path(
    dest_dir: Path,
    stem: str,
    extension: str,
    reserved: set[Path],
    lock: threading.Lock,
) -> Path:
    """Reserve a collision-safe ``stem.ext`` or ``stem (N).ext`` output path across workers."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    clean_stem = str(stem or "").strip(" .") or "untitled"
    ext = extension if extension.startswith(".") or not extension else f".{extension}"

    with lock:
        candidate = dest_dir / f"{clean_stem}{ext}"
        resolved = candidate.resolve()
        if not candidate.exists() and resolved not in reserved:
            reserved.add(resolved)
            return candidate

        idx = 1
        while True:
            alt = dest_dir / f"{clean_stem} ({idx}){ext}"
            alt_resolved = alt.resolve()
            if not alt.exists() and alt_resolved not in reserved:
                reserved.add(alt_resolved)
                return alt
            idx += 1


def is_exif_verified_for_source_cleanup(exif_status: str) -> bool:
    """Return True only when ExifTool embedding completed or was explicitly skipped as expected."""
    return str(exif_status or "").strip() in SAFE_EXIF_STATUSES_FOR_CLEANUP


def _copy_file_atomically(source_path: Path, dest_path: Path) -> Path:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{dest_path.stem}_",
        suffix=".tmp",
        dir=str(dest_path.parent),
    )
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        shutil.copy2(source_path, tmp_path)
        os.replace(tmp_path, dest_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    return dest_path


async def process_single_asset(
    source_path: Path,
    *,
    config: PipelineConfig,
    ai_client: AsyncAiClient,
    job_work_dir: Path,
    force_cancel_event: asyncio.Event,
    exif_worker: ExifToolWorker | None = None,
    reserved_paths: set[Path] | None = None,
    path_lock: threading.Lock | None = None,
    request_index: int | None = None,
    on_step: Callable[[str], None] | None = None,
) -> PipelineItemResult:
    """Execute the full non-destructive metadata pipeline for one asset."""
    if force_cancel_event.is_set():
        return PipelineItemResult(
            status=ItemStatus.CANCELLED,
            exif_status=ExifStatus.CANCELLED.value,
            error_code="CANCELLED",
            error_message="Processing cancelled before start.",
        )

    src = Path(source_path)
    if not src.is_file():
        return PipelineItemResult(
            status=ItemStatus.FAILED,
            error_code="SOURCE_NOT_FOUND",
            error_message=f"Source media file not found: {src}",
        )

    media_type = classify_media_type(src)
    if media_type == "unsupported":
        return PipelineItemResult(
            status=ItemStatus.SKIPPED,
            exif_status=ExifStatus.SKIPPED_UNSUPPORTED.value,
            error_code="UNSUPPORTED_MEDIA_FORMAT",
            error_message=f"Unsupported file extension '{src.suffix or 'none'}'.",
        )

    item_scratch = job_work_dir / f"item_{uuid.uuid4().hex[:10]}"
    item_scratch.mkdir(parents=True, exist_ok=True)
    seeded_thumb_path: Path | None = None

    try:
        if on_step is not None:
            on_step("prepare_media")
        try:
            prepared = await prepare_media(
                src,
                item_scratch,
                max_edge_px=config.vision_max_edge_px,
                jpeg_quality=config.vision_jpeg_quality,
                ghostscript_path=config.ghostscript_path,
                ffmpeg_path=config.ffmpeg_path,
                ffprobe_path=config.ffprobe_path,
                timeout_seconds=config.media_timeout_seconds,
                cancel_event=force_cancel_event,
            )
        except MediaPrepError as exc:
            if exc.code == "MEDIA_PREP_CANCELLED":
                return PipelineItemResult(
                    status=ItemStatus.CANCELLED,
                    exif_status=ExifStatus.CANCELLED.value,
                    error_code="MEDIA_PREP_CANCELLED",
                    error_message=str(exc),
                )
            return PipelineItemResult(
                status=ItemStatus.FAILED,
                error_code=exc.code,
                error_message=str(exc),
                is_fatal=False,
                is_item_fatal=exc.is_item_fatal,
            )

        if prepared.vision_paths:
            sample_preview = prepared.vision_paths[len(prepared.vision_paths) // 2]
            with contextlib.suppress(Exception):
                seeded_thumb_path = await asyncio.to_thread(
                    seed_thumbnail_from_preview,
                    src,
                    sample_preview,
                )

        if force_cancel_event.is_set():
            return PipelineItemResult(
                status=ItemStatus.CANCELLED,
                exif_status=ExifStatus.CANCELLED.value,
                error_code="CANCELLED",
                error_message="Processing cancelled after media preparation.",
            )

        prompt_cfg = build_prompt_config_from_settings(
            config.to_settings_dict(),
            is_png=prepared.is_png,
            is_video=prepared.is_video,
            is_vector=prepared.is_vector,
        )
        system_prompt, user_prompt = build_metadata_prompt(prompt_cfg)
        try:
            messages = build_vision_messages(
                system_prompt,
                user_prompt,
                images=prepared.vision_paths,
            )

            if on_step is not None:
                on_step("ai_completion")
            if force_cancel_event is None:
                ai_response = await ai_client.chat_completion(
                    messages=messages,
                    response_format={"type": "json_object"},
                    request_index=request_index,
                    cancel_event=None,
                )
            else:
                ai_task = asyncio.create_task(
                    ai_client.chat_completion(
                        messages=messages,
                        response_format={"type": "json_object"},
                        request_index=request_index,
                        cancel_event=force_cancel_event,
                    )
                )
                cancel_wait_task = asyncio.create_task(force_cancel_event.wait())
                try:
                    done, _ = await asyncio.wait(
                        {ai_task, cancel_wait_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if cancel_wait_task in done and not ai_task.done():
                        ai_task.cancel()
                        with contextlib.suppress(asyncio.CancelledError, Exception):
                            await ai_task
                        return PipelineItemResult(
                            status=ItemStatus.CANCELLED,
                            error_code="ABORTED",
                            error_message="AI request interrupted by Force Stop.",
                        )
                    ai_response = await ai_task
                finally:
                    if not cancel_wait_task.done():
                        cancel_wait_task.cancel()
                        with contextlib.suppress(asyncio.CancelledError):
                            await cancel_wait_task
        except AiClientError as exc:
            if exc.code == "ABORTED":
                return PipelineItemResult(
                    status=ItemStatus.CANCELLED,
                    exif_status=ExifStatus.CANCELLED.value,
                    error_code="ABORTED",
                    error_message=str(exc),
                )
            return PipelineItemResult(
                status=ItemStatus.FAILED,
                error_code=exc.code,
                error_message=str(exc),
                http_status=exc.status,
                is_fatal=is_fatal_ai_error(exc.code),
                is_item_fatal=is_item_fatal_ai_error(exc.code),
            )
    finally:
        shutil.rmtree(item_scratch, ignore_errors=True)

    if on_step is not None:
        on_step("sanitize")
    bounds = resolve_prompt_bounds(prompt_cfg)
    try:
        sanitized = sanitize_metadata(
            ai_response["raw_content"],
            title_max_chars=bounds["title_max_chars"],
            desc_max_chars=bounds["desc_max_chars"],
            keyword_count=prompt_cfg.keyword_count,
            inject_keywords=prompt_cfg.inject_keywords,
            allow_partial=bool(ai_response.get("truncated")),
            require_essential=True,
        )
    except MalformedJsonError as exc:
        return PipelineItemResult(
            status=ItemStatus.FAILED,
            error_code=exc.code,
            error_message=str(exc),
            is_fatal=False,
        )

    if config.auto_category:
        as_cat, ss_cat = resolve_categories(
            ai_adobe_category=sanitized["adobe_stock_category"],
            ai_shutterstock_category=sanitized["shutterstock_category"],
            title=sanitized["title"],
            description=sanitized["description"],
            keywords=sanitized["keywords"],
            is_video=prepared.is_video,
            auto_category=True,
        )
    else:
        as_cat, ss_cat = "", ""

    resolved_platform_meta: dict[str, str] = {}
    if config.auto_detect_mature_nudity:
        resolved_platform_meta["shutterstock_mature"] = (
            "yes" if sanitized.get("is_mature_content") else "no"
        )
        resolved_platform_meta["depositphotos_nudity"] = (
            "yes" if sanitized.get("is_nudity") else "no"
        )
    if config.editorial_content:
        resolved_platform_meta["shutterstock_editorial"] = "yes"
        resolved_platform_meta["depositphotos_editorial"] = "yes"
        resolved_platform_meta["vecteezy_license"] = "editorial"
        clean_loc = str(config.editorial_location or "").strip()
        clean_date = str(config.editorial_date or "").strip()
        if clean_loc:
            resolved_platform_meta["shutterstock_editorial_location"] = clean_loc
        if clean_date:
            resolved_platform_meta["shutterstock_editorial_date"] = clean_date

    if force_cancel_event.is_set():
        return PipelineItemResult(
            status=ItemStatus.CANCELLED,
            title=sanitized["title"],
            description=sanitized["description"],
            keywords=tuple(sanitized["keywords"]),
            adobe_category_id=as_cat,
            shutterstock_category=ss_cat,
            platform_meta=resolved_platform_meta,
            exif_status=ExifStatus.CANCELLED.value,
            error_code="CANCELLED",
            error_message="Processing cancelled before output copy.",
        )

    if on_step is not None:
        on_step("copy_output")
    target_stem = (
        sanitize_filename(sanitized["title"], max_length=120, fallback=src.stem)
        if config.rename
        else src.stem
    )
    dest_dir = resolve_output_subdir(
        Path(config.output_dir),
        prepared.media_type,
        config.auto_foldering,
    )
    dest_path = reserve_unique_output_path(
        dest_dir,
        target_stem,
        src.suffix,
        reserved_paths if reserved_paths is not None else set(),
        path_lock if path_lock is not None else threading.Lock(),
    )
    try:
        await asyncio.to_thread(_copy_file_atomically, src, dest_path)
    except OSError as exc:
        return PipelineItemResult(
            status=ItemStatus.FAILED,
            title=sanitized["title"],
            description=sanitized["description"],
            keywords=tuple(sanitized["keywords"]),
            adobe_category_id=as_cat,
            shutterstock_category=ss_cat,
            platform_meta=resolved_platform_meta,
            error_code="OUTPUT_COPY_FAILED",
            error_message=f"Failed to copy asset to output directory: {exc}",
            is_fatal=False,
        )

    if on_step is not None:
        on_step("embed_exif")
    exif_res = await embed_metadata(
        dest_path,
        ExifMetadata(
            title=sanitized["title"],
            description=sanitized["description"],
            keywords=sanitized["keywords"],
            keyword_count=prompt_cfg.keyword_count,
            inject_keywords="",
            preserve_manual_keywords=True,
        ),
        embedding_enabled=config.embedding_enabled,
        embed_png_xmp=config.embed_png_xmp,
        exiftool_path=config.exiftool_path,
        timeout_seconds=config.exif_timeout_seconds,
        cancel_event=force_cancel_event,
        worker=exif_worker,
    )

    if exif_res.status == ExifStatus.CANCELLED:
        out_size = await asyncio.to_thread(_safe_file_size, dest_path)
        return PipelineItemResult(
            status=ItemStatus.CANCELLED,
            output_path=str(dest_path),
            size_bytes=out_size,
            title=sanitized["title"],
            description=sanitized["description"],
            keywords=tuple(sanitized["keywords"]),
            adobe_category_id=as_cat,
            shutterstock_category=ss_cat,
            platform_meta=resolved_platform_meta,
            exif_status=exif_res.status.value,
            error_code="CANCELLED",
            error_message=exif_res.error or "ExifTool embedding cancelled.",
        )

    if seeded_thumb_path is not None and seeded_thumb_path.is_file() and dest_path.is_file():
        with contextlib.suppress(Exception):
            await asyncio.to_thread(seed_thumbnail_from_preview, dest_path, seeded_thumb_path)

    out_size = await asyncio.to_thread(_safe_file_size, dest_path)
    exif_warning_code = None if exif_res.ok else exif_res.status.value
    exif_warning_msg = None if exif_res.ok else (exif_res.error or exif_res.stderr or None)
    return PipelineItemResult(
        status=ItemStatus.COMPLETED,
        output_path=str(dest_path),
        size_bytes=out_size,
        title=sanitized["title"],
        description=sanitized["description"],
        keywords=tuple(sanitized["keywords"]),
        adobe_category_id=as_cat,
        shutterstock_category=ss_cat,
        platform_meta=resolved_platform_meta,
        exif_status=exif_res.status.value,
        exif_error_category=exif_res.error_category,
        error_code=exif_warning_code,
        error_message=exif_warning_msg,
        is_fatal=False,
    )

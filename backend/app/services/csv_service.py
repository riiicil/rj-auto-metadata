"""6-platform microstock CSV exporter with csv.writer quoting and surfaced write errors."""

from __future__ import annotations

import csv
import json
import os
import re
import tempfile
from collections.abc import Collection, Sequence
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

from sqlmodel import Session, select

from app.core.sanitizer import sanitize_description, sanitize_manual_keywords, sanitize_title
from app.db.models import ItemStatus, Job, JobItem
from app.services.category_service import resolve_categories
from app.services.media_prep_service import VECTOR_EXTENSIONS, VIDEO_EXTENSIONS

if os.name == "nt":
    import msvcrt
else:
    msvcrt = None  # type: ignore[assignment]

SUPPORTED_PLATFORMS: tuple[str, ...] = (
    "adobe_stock",
    "shutterstock",
    "123rf",
    "vecteezy",
    "depositphotos",
    "miricanvas",
)

DEFAULT_CSV_SUBDIR = "output_csv"

PLATFORM_FILENAMES: dict[str, str] = {
    "adobe_stock": "adobe_stock_export.csv",
    "shutterstock": "shutterstock_export.csv",
    "123rf": "123rf_export.csv",
    "vecteezy": "vecteezy_export.csv",
    "depositphotos": "depositphotos_export.csv",
    "miricanvas": "miri_canvas_export.csv",
}

PLATFORM_HEADERS: dict[str, list[str]] = {
    "adobe_stock": ["Filename", "Title", "Keywords", "Category", "Releases"],
    "shutterstock": [
        "Filename",
        "Description",
        "Keywords",
        "Categories",
        "Editorial",
        "Mature content",
        "illustration",
    ],
    "123rf": ["oldfilename", "123rf_filename", "description", "keywords", "country"],
    "vecteezy": ["Filename", "Title", "Description", "Keywords", "License", "Id"],
    "depositphotos": ["Filename", "description", "Keywords", "Nudity", "Editorial"],
    "miricanvas": ["fileName", "uniqueId", "elementName", "keywords", "tier", "contentType"],
}

PLATFORM_SUPPORTED_EXTENSIONS: dict[str, frozenset[str]] = {
    "shutterstock": frozenset({".eps", ".jpg", ".jpeg", ".tiff", ".tif", ".mov", ".mp4"}),
    "adobe_stock": frozenset(
        {".ai", ".eps", ".svg", ".jpg", ".jpeg", ".png", ".mov", ".mp4", ".mpg", ".mpeg"}
    ),
    "vecteezy": frozenset({".eps", ".jpg", ".jpeg", ".png", ".psd", ".mov", ".mp4"}),
    "depositphotos": frozenset(
        {
            ".eps",
            ".ai",
            ".jpg",
            ".jpeg",
            ".png",
            ".mov",
            ".mp4",
            ".mpg",
            ".mpeg",
            ".avi",
            ".wmv",
            ".asf",
            ".dv",
            ".flv",
        }
    ),
    "123rf": frozenset({".eps", ".jpg", ".jpeg", ".mov", ".mp4", ".wmv", ".avi", ".m2ts"}),
    "miricanvas": frozenset({".svg", ".jpg", ".jpeg", ".png", ".mp4", ".gif"}),
}

VECTEEZY_LICENSES: tuple[str, ...] = ("pro", "free", "editorial")
MIRICANVAS_TIERS: tuple[str, ...] = ("Premium", "Standard")
MIRICANVAS_CONTENT_TYPES: tuple[str, ...] = (
    "Photo",
    "Photo (cut-out)",
    "SVG element",
    "PNG element",
    "Background",
    "Video",
    "None",
)

_EDITORIAL_MONTH_NAMES: tuple[str, ...] = (
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)
_EDITORIAL_ISO_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_EDITORIAL_DATELINE_PREFIX_RE = re.compile(
    r"^[^\r\n]{1,180}?\s-\s(?:January|February|March|April|May|June|July|August|"
    r"September|October|November|December)\s+[1-9]\d?\s+\d{4}:\s*"
)


@dataclass(frozen=True)
class CsvExportItem:
    """Normalized asset metadata exported across the 6 stock-platform CSV schemas."""

    filename: str
    title: str
    description: str
    keywords: tuple[str, ...] = ()
    adobe_category: str = ""
    shutterstock_category: str = ""
    is_vector: bool = False
    is_video: bool = False
    extension: str = ""
    platform_meta: dict[str, str] = field(default_factory=dict)
    item_id: int | None = None


@dataclass(frozen=True)
class PlatformCsvOutcome:
    """Write result for one target platform CSV file."""

    platform: str
    path: Path
    ok: bool
    row_count: int = 0
    skipped: bool = False
    error: str | None = None
    error_type: str | None = None
    exported_item_ids: frozenset[int] = frozenset()


@dataclass(frozen=True)
class CsvExportResult:
    """Aggregated export outcome surfacing per-platform statuses and write errors."""

    ok: bool
    output_dir: Path
    outcomes: dict[str, PlatformCsvOutcome] = field(default_factory=dict)
    failed_platforms: tuple[str, ...] = ()
    exported_files: dict[str, Path] = field(default_factory=dict)
    exported_item_ids: frozenset[int] = frozenset()


@dataclass(frozen=True)
class LockedCsvFile:
    """Descriptor for an existing target CSV currently locked by another process."""

    platform: str
    filename: str
    path: Path
    reason: str


def resolve_csv_output_dir(
    base_output_dir: Path | str,
    *,
    override_dir: Path | str | None = None,
) -> Path:
    """Resolve CSV export directory to ``<Output Folder>/output_csv`` unless overridden."""
    override_str = str(override_dir or "").strip()
    if override_str:
        return Path(override_str)
    base_str = str(base_output_dir or "").strip()
    if not base_str:
        return Path("")
    base_path = Path(base_str)
    if base_path.name.casefold() == DEFAULT_CSV_SUBDIR:
        return base_path
    return base_path / DEFAULT_CSV_SUBDIR


def normalize_export_platforms(platforms: Sequence[str] | None) -> tuple[str, ...]:
    """Validate and normalize target export platform identifiers."""
    return _normalize_platforms(platforms)


def _probe_file_write_lock(target_path: Path) -> str | None:
    if not target_path.exists():
        return None
    if target_path.is_dir():
        return f"Target path is a directory: {target_path.name}"
    try:
        with target_path.open("r+b") as handle:
            if msvcrt is not None:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                try:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
    except OSError as exc:
        return str(exc) or "File is locked by another application."
    return None


def check_csv_files_locked(
    output_dir: Path | str,
    platforms: Sequence[str] | None = None,
) -> list[LockedCsvFile]:
    """Return locked target CSV files before attempting atomic overwrites."""
    selected = _normalize_platforms(platforms)
    out_root = Path(output_dir)
    locked: list[LockedCsvFile] = []
    for platform in selected:
        fname = PLATFORM_FILENAMES[platform]
        target_path = out_root / fname
        reason = _probe_file_write_lock(target_path)
        if reason is not None:
            locked.append(
                LockedCsvFile(
                    platform=platform,
                    filename=fname,
                    path=target_path,
                    reason=reason,
                )
            )
    return locked


def parse_csv_export_state(raw_json: str | None) -> dict[str, dict[str, Any]]:
    """Decode ``Job.csv_export_state_json`` safely into a per-platform metadata dict."""
    try:
        parsed = json.loads(raw_json or "{}")
    except (ValueError, TypeError):
        return {}
    if not isinstance(parsed, dict):
        return {}
    clean: dict[str, dict[str, Any]] = {}
    for plat, entry in parsed.items():
        if plat not in PLATFORM_FILENAMES or not isinstance(entry, dict):
            continue
        clean[plat] = {
            "exported_at": entry.get("exported_at"),
            "needs_reexport": bool(entry.get("needs_reexport", False)),
        }
    return clean


def mark_job_csvs_exported(
    job: Job,
    exported_platforms: Sequence[str],
    exported_at_iso: str,
) -> None:
    """Record fresh export timestamps and clear ``needs_reexport`` for exported platforms."""
    state = parse_csv_export_state(getattr(job, "csv_export_state_json", "{}"))
    for plat in exported_platforms:
        if plat in PLATFORM_FILENAMES:
            state[plat] = {
                "exported_at": exported_at_iso,
                "needs_reexport": False,
            }
    job.csv_export_state_json = json.dumps(state)


def mark_job_csvs_dirty(job: Job, platforms: Collection[str] | None = None) -> bool:
    """Mark previously exported platform CSVs as ``needs_reexport`` without touching disk files."""
    if platforms is not None:
        target_platforms = {
            str(plat or "").strip().lower()
            for plat in platforms
            if str(plat or "").strip().lower() in PLATFORM_FILENAMES
        }
        if not target_platforms:
            return False
    else:
        target_platforms = set(SUPPORTED_PLATFORMS)

    state = parse_csv_export_state(getattr(job, "csv_export_state_json", "{}"))
    changed = False

    for plat, entry in list(state.items()):
        if plat not in target_platforms:
            continue
        if not entry.get("needs_reexport"):
            entry["needs_reexport"] = True
            state[plat] = entry
            changed = True

    out_str = str(getattr(job, "output_dir", "") or "").strip()
    if out_str:
        candidate_dirs: list[Path] = []
        for candidate in (resolve_csv_output_dir(out_str), Path(out_str)):
            if str(candidate) and candidate not in candidate_dirs:
                candidate_dirs.append(candidate)
        for out_root in candidate_dirs:
            if not out_root.is_dir():
                continue
            for plat in SUPPORTED_PLATFORMS:
                if plat not in target_platforms:
                    continue
                fpath = out_root / PLATFORM_FILENAMES[plat]
                if fpath.is_file():
                    prev = state.get(plat) or {}
                    if not prev.get("needs_reexport"):
                        state[plat] = {
                            "exported_at": prev.get("exported_at"),
                            "needs_reexport": True,
                        }
                        changed = True

    if changed:
        job.csv_export_state_json = json.dumps(state)
    return changed


def sanitize_csv_field(value: Any) -> str:
    """Normalize a generic text field for CSV rows (collapses whitespace, replaces ``/``)."""
    text = str(value or "").replace("/", "-")
    text = re.sub(r"[\r\n\t]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _normalize_platforms(platforms: Sequence[str] | None) -> tuple[str, ...]:
    if platforms is None:
        return SUPPORTED_PLATFORMS
    selected: list[str] = []
    for raw in platforms:
        key = str(raw or "").strip().lower()
        if key not in PLATFORM_FILENAMES:
            raise ValueError(
                f"Unsupported CSV platform '{raw}'. Expected one of: {', '.join(SUPPORTED_PLATFORMS)}."
            )
        if key not in selected:
            selected.append(key)
    return tuple(selected)


def _decode_keywords_json(raw_json: str) -> tuple[str, ...]:
    try:
        parsed = json.loads(raw_json or "[]")
    except (ValueError, TypeError):
        return ()
    if isinstance(parsed, list):
        return tuple(str(item).strip() for item in parsed if str(item).strip())
    return ()


def _decode_platform_meta_json(raw_json: str | None) -> dict[str, str]:
    try:
        parsed = json.loads(raw_json or "{}")
    except (ValueError, TypeError):
        return {}
    if not isinstance(parsed, dict):
        return {}
    cleaned: dict[str, str] = {}
    for key, val in parsed.items():
        clean_key = str(key or "").strip()
        if clean_key and val is not None:
            cleaned[clean_key] = str(val).strip()
    return cleaned


def _get_meta_value(meta: dict[str, str], *keys: str) -> str | None:
    if not meta:
        return None
    lowered_map = {str(k).strip().lower(): v for k, v in meta.items() if str(k).strip()}
    for key in keys:
        if key.lower() in lowered_map:
            return lowered_map[key.lower()]
    return None


_META_ALIAS_TO_CANONICAL: dict[str, str] = {
    "adobe_releases": "adobe_releases",
    "releases_adobe_stock": "adobe_releases",
    "adobe_stock_releases": "adobe_releases",
    "releases": "adobe_releases",
    "shutterstock_editorial": "shutterstock_editorial",
    "editorial_shutterstock": "shutterstock_editorial",
    "shutterstock_editorial_location": "shutterstock_editorial_location",
    "editorial_location": "shutterstock_editorial_location",
    "shutterstock_editorial_date": "shutterstock_editorial_date",
    "editorial_date": "shutterstock_editorial_date",
    "shutterstock_mature": "shutterstock_mature",
    "shutterstock_mature_content": "shutterstock_mature",
    "mature_content_shutterstock": "shutterstock_mature",
    "mature_shutterstock": "shutterstock_mature",
    "shutterstock_illustration": "shutterstock_illustration",
    "illustration_shutterstock": "shutterstock_illustration",
    "country_123rf": "country_123rf",
    "123rf_country": "country_123rf",
    "vecteezy_license": "vecteezy_license",
    "license_vecteezy": "vecteezy_license",
    "depositphotos_nudity": "depositphotos_nudity",
    "nudity_depositphotos": "depositphotos_nudity",
    "depositphotos_editorial": "depositphotos_editorial",
    "editorial_depositphotos": "depositphotos_editorial",
    "miricanvas_tier": "miricanvas_tier",
    "tier_miricanvas": "miricanvas_tier",
    "miricanvas_content_type": "miricanvas_content_type",
    "content_type_miricanvas": "miricanvas_content_type",
    "miricanvas_contenttype": "miricanvas_content_type",
}

_CANONICAL_META_PLATFORM: dict[str, str] = {
    "adobe_releases": "adobe_stock",
    "shutterstock_editorial": "shutterstock",
    "shutterstock_editorial_location": "shutterstock",
    "shutterstock_editorial_date": "shutterstock",
    "shutterstock_mature": "shutterstock",
    "shutterstock_illustration": "shutterstock",
    "country_123rf": "123rf",
    "vecteezy_license": "vecteezy",
    "depositphotos_nudity": "depositphotos",
    "depositphotos_editorial": "depositphotos",
    "miricanvas_tier": "miricanvas",
    "miricanvas_content_type": "miricanvas",
}

_PLATFORM_META_AFFINITY_PATTERNS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("adobe_stock", ("adobe_", "_adobe", "_adobe_stock")),
    ("shutterstock", ("shutterstock_", "_shutterstock")),
    ("123rf", ("123rf_", "_123rf")),
    ("vecteezy", ("vecteezy_", "_vecteezy")),
    ("depositphotos", ("depositphotos_", "_depositphotos")),
    ("miricanvas", ("miricanvas_", "_miricanvas")),
)


def resolve_platform_meta_owner_and_value(
    meta: dict[str, str],
    meta_key: str,
    *,
    extension: str = "",
    is_vector: bool = False,
    default_country_123rf: str = "ID",
) -> tuple[set[str], Any]:
    """Return owning platforms and canonical normalized CSV value for ``meta_key``."""
    clean_key = str(meta_key or "").strip()
    lowered = clean_key.lower()
    canonical = _META_ALIAS_TO_CANONICAL.get(lowered)

    if canonical is None:
        for plat_id, markers in _PLATFORM_META_AFFINITY_PATTERNS:
            if any(lowered.startswith(m) or lowered.endswith(m) for m in markers):
                return {plat_id}, meta.get(clean_key)
        return set(SUPPORTED_PLATFORMS), meta.get(clean_key)

    owner = {_CANONICAL_META_PLATFORM[canonical]}
    ext = str(extension or "").strip().lower()
    if ext and not ext.startswith("."):
        ext = f".{ext}"

    if canonical == "adobe_releases":
        raw = _get_meta_value(
            meta, "adobe_releases", "releases_adobe_stock", "adobe_stock_releases", "releases"
        )
        return owner, sanitize_csv_field(raw or "")
    if canonical == "shutterstock_editorial":
        raw = _get_meta_value(meta, "shutterstock_editorial", "editorial_shutterstock")
        return owner, _normalize_yes_no(raw, default="no")
    if canonical == "shutterstock_editorial_location":
        raw = _get_meta_value(meta, "shutterstock_editorial_location", "editorial_location")
        return owner, sanitize_csv_field(raw or "")
    if canonical == "shutterstock_editorial_date":
        raw = _get_meta_value(meta, "shutterstock_editorial_date", "editorial_date")
        return owner, str(raw or "").strip()
    if canonical == "shutterstock_mature":
        raw = _get_meta_value(
            meta,
            "shutterstock_mature",
            "shutterstock_mature_content",
            "mature_content_shutterstock",
            "mature_shutterstock",
        )
        return owner, _normalize_yes_no(raw, default="no")
    if canonical == "shutterstock_illustration":
        raw = _get_meta_value(meta, "shutterstock_illustration", "illustration_shutterstock")
        default_ill = "yes" if (is_vector or ext in VECTOR_EXTENSIONS) else "no"
        return owner, _normalize_yes_no(raw, default=default_ill)
    if canonical == "country_123rf":
        raw = _get_meta_value(meta, "country_123rf", "123rf_country")
        return owner, str(raw or default_country_123rf or "ID").strip().upper() or "ID"
    if canonical == "vecteezy_license":
        raw = _get_meta_value(meta, "vecteezy_license", "license_vecteezy")
        return owner, _normalize_vecteezy_license(raw)
    if canonical == "depositphotos_nudity":
        raw = _get_meta_value(meta, "depositphotos_nudity", "nudity_depositphotos")
        return owner, _normalize_yes_no(raw, default="no")
    if canonical == "depositphotos_editorial":
        raw = _get_meta_value(meta, "depositphotos_editorial", "editorial_depositphotos")
        return owner, _normalize_yes_no(raw, default="no")
    if canonical == "miricanvas_tier":
        raw = _get_meta_value(meta, "miricanvas_tier", "tier_miricanvas")
        return owner, _normalize_miricanvas_tier(raw)
    if canonical == "miricanvas_content_type":
        raw = _get_meta_value(
            meta,
            "miricanvas_content_type",
            "content_type_miricanvas",
            "miricanvas_contenttype",
        )
        return owner, _normalize_miricanvas_content_type(raw, ext)

    return set(SUPPORTED_PLATFORMS), meta.get(clean_key)


def _normalize_yes_no(value: str | None, *, default: str = "no") -> str:
    cleaned = str(value or "").strip().lower()
    if not cleaned:
        return default
    if cleaned in ("yes", "y", "true", "1"):
        return "yes"
    if cleaned in ("no", "n", "false", "0"):
        return "no"
    return default


def _normalize_vecteezy_license(value: str | None) -> str:
    cleaned = str(value or "").strip().lower()
    if cleaned in VECTEEZY_LICENSES:
        return cleaned
    return "pro"


def _normalize_miricanvas_tier(value: str | None) -> str:
    cleaned = str(value or "").strip().lower()
    if cleaned == "standard":
        return "Standard"
    if cleaned == "premium":
        return "Premium"
    return "Premium"


_MIRICANVAS_CONTENT_TYPE_MAP: dict[str, str] = {
    "photo": "Photo",
    "photo (cut-out)": "Photo (cut-out)",
    "photo(cut-out)": "Photo (cut-out)",
    "photo (cutout)": "Photo (cut-out)",
    "photo(cutout)": "Photo (cut-out)",
    "svg element": "SVG element",
    "png element": "PNG element",
    "background": "Background",
    "video": "Video",
    "none": "None",
}


def detect_miricanvas_content_type(extension: str) -> str:
    """Detect MiriCanvas ``contentType`` automatically from lowercase file extension."""
    ext = str(extension or "").strip().lower()
    if ext and not ext.startswith("."):
        ext = f".{ext}"
    if ext in (".jpg", ".jpeg"):
        return "Photo"
    if ext == ".png":
        return "PNG element"
    if ext in (".svg", ".eps", ".ai"):
        return "SVG element"
    if ext in VIDEO_EXTENSIONS and ext != ".gif":
        return "Video"
    return "None"


def format_editorial_date_label(raw_date: str | None) -> str:
    """Format an ISO ``YYYY-MM-DD`` date as locale-independent ``Month Day Year``."""
    cleaned = str(raw_date or "").strip()
    match = _EDITORIAL_ISO_DATE_RE.fullmatch(cleaned)
    if not match:
        return ""
    year, month, day = int(match.group(1)), int(match.group(2)), int(match.group(3))
    try:
        parsed = date(year, month, day)
    except ValueError:
        return ""
    return f"{_EDITORIAL_MONTH_NAMES[parsed.month]} {parsed.day} {parsed.year}"


def strip_shutterstock_editorial_prefix(description: str | None) -> str:
    """Remove leading Shutterstock editorial dateline prefixes idempotently."""
    text = str(description or "").strip()
    while True:
        updated = _EDITORIAL_DATELINE_PREFIX_RE.sub("", text, count=1).lstrip()
        if updated == text:
            return text
        text = updated


def format_shutterstock_editorial_description(
    description: str | None,
    *,
    editorial: str | None,
    location: str | None,
    editorial_date: str | None,
    max_chars: int = 200,
) -> str:
    """Format Shutterstock CSV description with dateline when Editorial is active."""
    base_clean = sanitize_csv_field(strip_shutterstock_editorial_prefix(description))
    is_editorial = str(editorial or "").strip().lower() == "yes"
    clean_loc = sanitize_csv_field(str(location or "").strip())
    date_label = format_editorial_date_label(editorial_date)

    if is_editorial and clean_loc and date_label:
        combined = f"{clean_loc} - {date_label}: {base_clean}" if base_clean else f"{clean_loc} - {date_label}:"
        return sanitize_description(
            combined,
            max_chars=max_chars,
            ensure_trailing_period=bool(base_clean),
        )
    return sanitize_description(base_clean, max_chars=max_chars, ensure_trailing_period=True)


def _normalize_miricanvas_content_type(value: str | None, extension: str) -> str:
    cleaned = re.sub(r"\s+", " ", str(value or "").strip().lower())
    if cleaned in _MIRICANVAS_CONTENT_TYPE_MAP:
        return _MIRICANVAS_CONTENT_TYPE_MAP[cleaned]
    return detect_miricanvas_content_type(extension)


def get_item_extension(item: CsvExportItem) -> str:
    """Return normalized lowercase extension (with leading dot) for ``CsvExportItem``."""
    ext = Path(str(item.filename or "")).suffix.lower()
    if ext:
        return ext
    raw_ext = str(item.extension or "").strip().lower()
    if not raw_ext:
        return ""
    return raw_ext if raw_ext.startswith(".") else f".{raw_ext}"


def is_extension_supported_for_platform(platform: str, extension: str) -> bool:
    """Return whether ``extension`` is accepted by ``platform`` CSV export."""
    plat_key = str(platform or "").strip().lower()
    allowed = PLATFORM_SUPPORTED_EXTENSIONS.get(plat_key)
    if allowed is None:
        raise ValueError(
            f"Unsupported CSV platform '{platform}'. Expected one of: {', '.join(SUPPORTED_PLATFORMS)}."
        )
    ext = str(extension or "").strip().lower()
    if ext and not ext.startswith("."):
        ext = f".{ext}"
    return ext in allowed


def filter_items_for_platform(
    platform: str,
    items: Sequence[CsvExportItem],
) -> list[CsvExportItem]:
    """Filter ``items`` to those whose extension is supported by ``platform``."""
    return [
        item
        for item in items
        if is_extension_supported_for_platform(platform, get_item_extension(item))
    ]


def csv_item_from_job_item(item: JobItem) -> CsvExportItem:
    """Convert a persisted SQLite ``JobItem`` into a ``CsvExportItem`` decoupling title from rename."""
    export_filename = Path(item.output_path).name if item.output_path else item.filename
    ext = Path(export_filename).suffix.lower() or str(item.extension or "").lower()
    if ext and not ext.startswith("."):
        ext = f".{ext}"
    is_vector = item.media_type == "vector" or ext in VECTOR_EXTENSIONS
    is_video = item.media_type == "video" or ext in VIDEO_EXTENSIONS

    return CsvExportItem(
        filename=export_filename,
        title=item.title,
        description=item.description,
        keywords=_decode_keywords_json(item.keywords_json),
        adobe_category=item.adobe_category_id,
        shutterstock_category=item.shutterstock_category,
        is_vector=is_vector,
        is_video=is_video,
        extension=ext,
        platform_meta=_decode_platform_meta_json(getattr(item, "platform_meta_json", "{}")),
        item_id=item.id,
    )


def _build_platform_row(
    platform: str,
    item: CsvExportItem,
    *,
    auto_category: bool,
    max_keywords: int,
    country_123rf: str,
) -> list[str]:
    clean_filename = sanitize_csv_field(Path(item.filename).name)
    ext = get_item_extension(item)
    meta = item.platform_meta if isinstance(item.platform_meta, dict) else {}
    desc_200 = sanitize_description(
        sanitize_csv_field(item.description),
        max_chars=200,
        ensure_trailing_period=True,
    )

    if platform == "adobe_stock":
        as_title = sanitize_title(
            sanitize_csv_field(item.title),
            max_chars=200,
            keep_colon=True,
            ensure_trailing_period=True,
        )
        as_tags = sanitize_manual_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 49),
            platform="adobestock",
        )
        as_cat, _ = resolve_categories(
            ai_adobe_category=item.adobe_category,
            ai_shutterstock_category=item.shutterstock_category,
            title=as_title,
            description=desc_200,
            keywords=as_tags,
            is_video=item.is_video,
            auto_category=auto_category,
        )
        releases = sanitize_csv_field(
            _get_meta_value(meta, "adobe_releases", "releases_adobe_stock", "adobe_stock_releases", "releases")
            or ""
        )
        return [clean_filename, as_title, ", ".join(as_tags), as_cat, releases]

    if platform == "shutterstock":
        ss_tags = sanitize_manual_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 50),
            platform="shutterstock",
        )
        _, ss_cat = resolve_categories(
            ai_adobe_category=item.adobe_category,
            ai_shutterstock_category=item.shutterstock_category,
            title=item.title,
            description=desc_200,
            keywords=ss_tags,
            is_video=item.is_video,
            auto_category=auto_category,
        )
        editorial_val = _normalize_yes_no(
            _get_meta_value(meta, "shutterstock_editorial", "editorial_shutterstock"),
            default="no",
        )
        editorial_location = _get_meta_value(
            meta, "shutterstock_editorial_location", "editorial_location"
        )
        editorial_date = _get_meta_value(
            meta, "shutterstock_editorial_date", "editorial_date"
        )
        ss_description = format_shutterstock_editorial_description(
            item.description,
            editorial=editorial_val,
            location=editorial_location,
            editorial_date=editorial_date,
            max_chars=200,
        )
        mature_val = _normalize_yes_no(
            _get_meta_value(
                meta,
                "shutterstock_mature",
                "shutterstock_mature_content",
                "mature_content_shutterstock",
                "mature_shutterstock",
            ),
            default="no",
        )
        default_illustration = "yes" if (item.is_vector or ext in VECTOR_EXTENSIONS) else "no"
        illustration_val = _normalize_yes_no(
            _get_meta_value(meta, "shutterstock_illustration", "illustration_shutterstock"),
            default=default_illustration,
        )
        return [
            clean_filename,
            ss_description,
            ", ".join(ss_tags),
            ss_cat,
            editorial_val,
            mature_val,
            illustration_val,
        ]

    if platform == "123rf":
        rf_tags = sanitize_manual_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 50),
            platform="123rf",
        )
        item_country = _get_meta_value(meta, "country_123rf", "123rf_country")
        country_code = str(item_country or country_123rf or "ID").strip().upper() or "ID"
        return [clean_filename, "", desc_200, ", ".join(rf_tags), country_code]

    if platform == "vecteezy":
        vz_title = sanitize_title(
            sanitize_csv_field(item.title),
            max_chars=200,
            keep_colon=False,
            ensure_trailing_period=True,
        )
        vz_tags = [
            tag.lower()
            for tag in sanitize_manual_keywords(
                list(item.keywords),
                target_count=min(max(1, int(max_keywords)), 50),
                platform="vecteezy",
                strip_filetype_keywords=True,
            )
        ]
        license_val = _normalize_vecteezy_license(
            _get_meta_value(meta, "vecteezy_license", "license_vecteezy")
        )
        return [clean_filename, vz_title, desc_200, ", ".join(vz_tags), license_val, ""]

    if platform == "depositphotos":
        dp_tags = sanitize_manual_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 50),
            platform="depositphotos",
        )
        nudity_val = _normalize_yes_no(
            _get_meta_value(meta, "depositphotos_nudity", "nudity_depositphotos"),
            default="no",
        )
        editorial_val = _normalize_yes_no(
            _get_meta_value(meta, "depositphotos_editorial", "editorial_depositphotos"),
            default="no",
        )
        return [clean_filename, desc_200, ", ".join(dp_tags), nudity_val, editorial_val]

    if platform == "miricanvas":
        stem_name = Path(clean_filename).stem
        mc_title = sanitize_title(
            sanitize_csv_field(item.title),
            max_chars=100,
            keep_colon=False,
            ensure_trailing_period=False,
        ).rstrip(" .")
        mc_tags = sanitize_manual_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 25),
            platform="miricanvas",
        )
        tier_val = _normalize_miricanvas_tier(
            _get_meta_value(meta, "miricanvas_tier", "tier_miricanvas")
        )
        content_type_val = _normalize_miricanvas_content_type(
            _get_meta_value(
                meta,
                "miricanvas_content_type",
                "content_type_miricanvas",
                "miricanvas_contenttype",
            ),
            ext,
        )
        return [stem_name, "", mc_title, ", ".join(mc_tags), tier_val, content_type_val]

    raise ValueError(f"Unsupported platform '{platform}'.")


def _write_single_platform_csv(
    target_path: Path,
    header: list[str],
    rows: list[list[str]],
) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target_path.stem}_",
        suffix=".tmp.csv",
        dir=str(target_path.parent),
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle, quoting=csv.QUOTE_MINIMAL, lineterminator="\n")
            writer.writerow(header)
            writer.writerows(rows)
        os.replace(tmp_path, target_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def export_items_to_csvs(
    output_dir: Path | str,
    items: Sequence[CsvExportItem],
    *,
    platforms: Sequence[str] | None = None,
    auto_category: bool = True,
    max_keywords: int = 49,
    country_123rf: str = "ID",
    raise_on_error: bool = False,
) -> CsvExportResult:
    """Export format-compatible ``items`` atomically across selected stock-platform CSVs."""
    selected_platforms = _normalize_platforms(platforms)
    out_root = Path(output_dir)
    outcomes: dict[str, PlatformCsvOutcome] = {}
    failed: list[str] = []
    exported_files: dict[str, Path] = {}
    exported_item_ids: set[int] = set()

    for platform in selected_platforms:
        target_path = out_root / PLATFORM_FILENAMES[platform]
        header = PLATFORM_HEADERS[platform]
        compatible_items = filter_items_for_platform(platform, items)
        if not compatible_items:
            outcomes[platform] = PlatformCsvOutcome(
                platform=platform,
                path=target_path,
                ok=True,
                row_count=0,
                skipped=True,
            )
            continue

        rows = [
            _build_platform_row(
                platform,
                item,
                auto_category=auto_category,
                max_keywords=max_keywords,
                country_123rf=country_123rf,
            )
            for item in compatible_items
        ]
        try:
            _write_single_platform_csv(target_path, header, rows)
            plat_item_ids = frozenset(
                item.item_id for item in compatible_items if item.item_id is not None
            )
            outcomes[platform] = PlatformCsvOutcome(
                platform=platform,
                path=target_path,
                ok=True,
                row_count=len(rows),
                skipped=False,
                exported_item_ids=plat_item_ids,
            )
            exported_files[platform] = target_path
            exported_item_ids.update(plat_item_ids)
        except OSError as exc:
            if raise_on_error:
                raise
            outcomes[platform] = PlatformCsvOutcome(
                platform=platform,
                path=target_path,
                ok=False,
                row_count=0,
                skipped=False,
                error=str(exc),
                error_type=type(exc).__name__,
            )
            failed.append(platform)

    return CsvExportResult(
        ok=(len(failed) == 0),
        output_dir=out_root,
        outcomes=outcomes,
        failed_platforms=tuple(failed),
        exported_files=exported_files,
        exported_item_ids=frozenset(exported_item_ids),
    )


def export_job_csvs(
    session: Session,
    job_id: int,
    output_dir: Path | str,
    *,
    platforms: Sequence[str] | None = None,
    auto_category: bool = True,
    max_keywords: int = 49,
    country_123rf: str = "ID",
    include_statuses: tuple[ItemStatus, ...] = (ItemStatus.COMPLETED,),
    raise_on_error: bool = False,
) -> CsvExportResult:
    """Load persisted ``JobItem`` rows from SQLite and export all 6 platform CSV files."""
    stmt = (
        select(JobItem)
        .where(JobItem.job_id == job_id, JobItem.status.in_(include_statuses))
        .order_by(JobItem.id)
    )
    db_items = session.exec(stmt).all()
    export_items = [csv_item_from_job_item(row) for row in db_items]
    return export_items_to_csvs(
        output_dir,
        export_items,
        platforms=platforms,
        auto_category=auto_category,
        max_keywords=max_keywords,
        country_123rf=country_123rf,
        raise_on_error=raise_on_error,
    )

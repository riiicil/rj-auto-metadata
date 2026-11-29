"""6-platform microstock CSV exporter with csv.writer quoting and surfaced write errors."""

from __future__ import annotations

import csv
import json
import os
import re
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from sqlmodel import Session, select

from app.core.sanitizer import sanitize_description, sanitize_keywords, sanitize_title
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


@dataclass(frozen=True)
class PlatformCsvOutcome:
    """Write result for one target platform CSV file."""

    platform: str
    path: Path
    ok: bool
    row_count: int = 0
    error: str | None = None
    error_type: str | None = None


@dataclass(frozen=True)
class CsvExportResult:
    """Aggregated export outcome surfacing per-platform statuses and write errors."""

    ok: bool
    output_dir: Path
    outcomes: dict[str, PlatformCsvOutcome] = field(default_factory=dict)
    failed_platforms: tuple[str, ...] = ()
    exported_files: dict[str, Path] = field(default_factory=dict)


@dataclass(frozen=True)
class LockedCsvFile:
    """Descriptor for an existing target CSV currently locked by another process."""

    platform: str
    filename: str
    path: Path
    reason: str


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


def mark_job_csvs_dirty(job: Job) -> bool:
    """Mark previously exported platform CSVs as ``needs_reexport`` without touching disk files."""
    state = parse_csv_export_state(getattr(job, "csv_export_state_json", "{}"))
    changed = False

    for plat, entry in list(state.items()):
        if not entry.get("needs_reexport"):
            entry["needs_reexport"] = True
            state[plat] = entry
            changed = True

    out_str = str(getattr(job, "output_dir", "") or "").strip()
    if out_str:
        out_root = Path(out_str)
        if out_root.is_dir():
            for plat in SUPPORTED_PLATFORMS:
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


def csv_item_from_job_item(item: JobItem) -> CsvExportItem:
    """Convert a persisted SQLite ``JobItem`` into a ``CsvExportItem`` decoupling title from rename."""
    export_filename = Path(item.output_path).name if item.output_path else item.filename
    ext = Path(export_filename).suffix.lower() or str(item.extension or "").lower()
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
        as_tags = sanitize_keywords(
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
        return [clean_filename, as_title, ", ".join(as_tags), as_cat, ""]

    if platform == "shutterstock":
        ss_tags = sanitize_keywords(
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
        illustration_val = "yes" if item.is_vector else ""
        return [
            clean_filename,
            desc_200,
            ", ".join(ss_tags),
            ss_cat,
            "no",
            "",
            illustration_val,
        ]

    if platform == "123rf":
        rf_tags = sanitize_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 50),
            platform="123rf",
        )
        country_code = str(country_123rf or "ID").strip().upper() or "ID"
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
            for tag in sanitize_keywords(
                list(item.keywords),
                target_count=min(max(1, int(max_keywords)), 50),
                platform="vecteezy",
            )
        ]
        return [clean_filename, vz_title, desc_200, ", ".join(vz_tags), "pro", ""]

    if platform == "depositphotos":
        dp_tags = sanitize_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 50),
            platform="depositphotos",
        )
        return [clean_filename, desc_200, ", ".join(dp_tags), "no", "no"]

    if platform == "miricanvas":
        stem_name = Path(clean_filename).stem
        mc_title = sanitize_title(
            sanitize_csv_field(item.title),
            max_chars=100,
            keep_colon=False,
            ensure_trailing_period=False,
        ).rstrip(" .")
        mc_tags = sanitize_keywords(
            list(item.keywords),
            target_count=min(max(1, int(max_keywords)), 25),
            platform="miricanvas",
        )
        return [stem_name, "", mc_title, ",".join(mc_tags), "Premium", ""]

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
    """Export ``items`` atomically across selected stock-platform CSVs using ``csv.writer``."""
    selected_platforms = _normalize_platforms(platforms)
    out_root = Path(output_dir)
    outcomes: dict[str, PlatformCsvOutcome] = {}
    failed: list[str] = []
    exported_files: dict[str, Path] = {}

    for platform in selected_platforms:
        target_path = out_root / PLATFORM_FILENAMES[platform]
        header = PLATFORM_HEADERS[platform]
        rows = [
            _build_platform_row(
                platform,
                item,
                auto_category=auto_category,
                max_keywords=max_keywords,
                country_123rf=country_123rf,
            )
            for item in items
        ]
        try:
            _write_single_platform_csv(target_path, header, rows)
            outcomes[platform] = PlatformCsvOutcome(
                platform=platform,
                path=target_path,
                ok=True,
                row_count=len(rows),
            )
            exported_files[platform] = target_path
        except OSError as exc:
            if raise_on_error:
                raise
            outcomes[platform] = PlatformCsvOutcome(
                platform=platform,
                path=target_path,
                ok=False,
                row_count=0,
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

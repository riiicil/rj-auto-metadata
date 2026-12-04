"""Generate THIRD_PARTY_LICENSES.md accurately from installed v4 Python and JS dependencies."""

from __future__ import annotations

import importlib.metadata as importlib_metadata
import json
import re
from collections import deque
from pathlib import Path

try:
    from packaging.requirements import InvalidRequirement, Requirement
except ImportError:  # pragma: no cover - fallback when packaging is absent
    InvalidRequirement = ValueError  # type: ignore[assignment]
    Requirement = None  # type: ignore[assignment,misc]

REPO_ROOT = Path(__file__).resolve().parents[1]
OUTPUT_PATH = REPO_ROOT / "THIRD_PARTY_LICENSES.md"

_REQ_NAME_EXTRAS_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[([^\]]+)\])?")
_EXTRA_MARKER_RE = re.compile(r"""extra\s*==\s*['"]([^'"]+)['"]""")


def _normalize_dist_name(raw: str) -> str:
    return re.sub(r"[-_.]+", "-", raw.strip().lower())


def _detect_license_from_text(text: str) -> str | None:
    """Identify standard open-source licenses from raw license notice text."""
    normalized = " ".join(text.split()).lower()
    if not normalized:
        return None
    if "apache license" in normalized and (
        "version 2.0" in normalized or "http://www.apache.org/licenses/license-2.0" in normalized
    ):
        return "Apache-2.0"
    if (
        "mozilla public license version 2.0" in normalized
        or "mozilla public license, v. 2.0" in normalized
        or "https://mozilla.org/mpl/2.0/" in normalized
    ):
        return "MPL-2.0"
    if (
        "permission is hereby granted, free of charge, to any person obtaining a copy"
        in normalized
        and "without restriction" in normalized
    ):
        return "MIT"
    if (
        "permission to use, copy, modify" in normalized
        and "for any purpose with or without fee" in normalized
    ):
        return "ISC"
    if "redistribution and use in source and binary forms" in normalized:
        if (
            "neither the name of" in normalized
            or "nor the names of its contributors" in normalized
        ):
            return "BSD-3-Clause"
        if "redistributions in binary form must reproduce" in normalized:
            return "BSD-2-Clause"
    if "python software foundation license version 2" in normalized:
        return "PSF-2.0"
    return None


def _extract_license_from_files(dist: importlib_metadata.Distribution) -> str | None:
    """Inspect License-File metadata entries and dist-info license files."""
    candidate_texts: list[str] = []
    seen_rel: set[str] = set()

    def _try_read_rel(rel_path: str) -> None:
        norm_rel = rel_path.replace("\\", "/").lstrip("./")
        if not norm_rel or norm_rel in seen_rel:
            return
        seen_rel.add(norm_rel)
        try:
            content = dist.read_text(norm_rel)
        except OSError:
            content = None
        if content:
            candidate_texts.append(content)

    license_files = dist.metadata.get_all("License-File") or []
    for lf in license_files:
        cleaned = str(lf).strip().replace("\\", "/").lstrip("./")
        if not cleaned:
            continue
        _try_read_rel(cleaned)
        if not cleaned.startswith("licenses/"):
            _try_read_rel(f"licenses/{cleaned}")

    license_names_lower = {
        Path(str(lf).replace("\\", "/")).name.lower()
        for lf in license_files
        if str(lf).strip()
    }
    for file_entry in dist.files or ():
        posix = (
            file_entry.as_posix()
            if hasattr(file_entry, "as_posix")
            else str(file_entry).replace("\\", "/")
        )
        if ".dist-info/" not in posix:
            continue
        name_lower = Path(posix).name.lower()
        if not (
            name_lower in license_names_lower
            or name_lower.startswith(("license", "licence", "copying"))
        ):
            continue
        rel_in_dist_info = posix.split(".dist-info/", 1)[1]
        _try_read_rel(rel_in_dist_info)
        if hasattr(file_entry, "read_text"):
            try:
                content = file_entry.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                content = ""
            if content:
                candidate_texts.append(content)

    for text in candidate_texts:
        detected = _detect_license_from_text(text)
        if detected:
            return detected
    return None


def _extract_package_license(dist: importlib_metadata.Distribution) -> str:
    meta = dist.metadata
    license_expr = (meta.get("License-Expression") or "").strip()
    if license_expr and license_expr.upper() != "UNKNOWN":
        return license_expr
    classifiers = [
        line.split("::")[-1].strip()
        for line in meta.get_all("Classifier", [])
        if line.startswith("License ::")
    ]
    if classifiers:
        return ", ".join(dict.fromkeys(classifiers))
    raw_license = (meta.get("License") or "").strip()
    if raw_license and raw_license.upper() != "UNKNOWN":
        first_line = raw_license.splitlines()[0].strip()
        if len(first_line) <= 72:
            return first_line
        detected = _detect_license_from_text(raw_license)
        if detected:
            return detected
    from_file = _extract_license_from_files(dist)
    if from_file:
        return from_file
    return "See package metadata"


def _parse_active_requirement(
    req_str: str,
    active_extra: str,
) -> tuple[str, set[str]] | None:
    """Return (normalized_name, requested_extras) if requirement applies to active_extra."""
    cleaned = req_str.strip()
    if not cleaned:
        return None
    if Requirement is not None:
        try:
            req = Requirement(cleaned)
        except InvalidRequirement:
            return None
        if req.marker is not None and not req.marker.evaluate({"extra": active_extra}):
            return None
        extras = {_normalize_dist_name(ex) for ex in req.extras if ex.strip()}
        return _normalize_dist_name(req.name), extras

    req_part, _, marker = cleaned.partition(";")
    req_extras = {_normalize_dist_name(ex) for ex in _EXTRA_MARKER_RE.findall(marker)}
    if req_extras and (not active_extra or active_extra not in req_extras):
        return None
    match = _REQ_NAME_EXTRAS_RE.match(req_part.strip())
    if not match:
        return None
    dep_norm = _normalize_dist_name(match.group(1))
    extras_raw = match.group(2) or ""
    extras = {_normalize_dist_name(ex) for ex in extras_raw.split(",") if ex.strip()}
    return dep_norm, extras


def _collect_runtime_python_dists() -> list[tuple[str, str, str]]:
    all_dists: dict[str, importlib_metadata.Distribution] = {}
    for dist in importlib_metadata.distributions():
        name = dist.metadata.get("Name")
        if name:
            all_dists[_normalize_dist_name(name)] = dist

    root_dist = all_dists.get("rj-auto-metadata-backend")
    if root_dist is None:
        raise RuntimeError("rj-auto-metadata-backend distribution not installed in active environment.")

    visited_states: set[tuple[str, str]] = set()
    recorded_pkgs: set[str] = set()
    queue: deque[tuple[str, str]] = deque([("rj-auto-metadata-backend", "")])
    rows: list[tuple[str, str, str]] = []

    while queue:
        norm, active_extra = queue.popleft()
        if (norm, active_extra) in visited_states:
            continue
        visited_states.add((norm, active_extra))
        dist = all_dists.get(norm)
        if dist is None:
            continue

        if norm != "rj-auto-metadata-backend" and norm not in recorded_pkgs:
            recorded_pkgs.add(norm)
            pkg_name = dist.metadata.get("Name", norm)
            rows.append((pkg_name, dist.version, _extract_package_license(dist)))

        for req_str in dist.requires or []:
            parsed = _parse_active_requirement(req_str, active_extra)
            if parsed is None:
                continue
            dep_norm, requested_extras = parsed
            if dep_norm not in all_dists:
                continue
            if (dep_norm, "") not in visited_states:
                queue.append((dep_norm, ""))
            for req_extra in sorted(requested_extras):
                if (dep_norm, req_extra) not in visited_states:
                    queue.append((dep_norm, req_extra))

    return sorted(rows, key=lambda item: item[0].lower())


def _collect_electron_packages() -> list[tuple[str, str, str]]:
    pkg_json = json.loads((REPO_ROOT / "electron" / "package.json").read_text(encoding="utf-8"))
    deps: dict[str, str] = {}
    deps.update(pkg_json.get("dependencies", {}))
    deps.update(pkg_json.get("devDependencies", {}))

    rows: list[tuple[str, str, str]] = []
    for name in sorted(deps.keys(), key=str.lower):
        mod_pkg = REPO_ROOT / "electron" / "node_modules" / Path(*name.split("/")) / "package.json"
        if mod_pkg.exists():
            meta = json.loads(mod_pkg.read_text(encoding="utf-8"))
            ver = str(meta.get("version") or deps[name])
            lic = str(meta.get("license") or "See package.json")
        else:
            ver = str(deps[name])
            lic = "See package.json"
        rows.append((name, ver, lic))
    return rows


def generate() -> str:
    py_rows = _collect_runtime_python_dists()
    js_rows = _collect_electron_packages()

    lines = [
        "# Third-Party Licenses — RJ Auto Metadata",
        "",
        "This file is auto-generated from the actual v4 Python backend runtime dependencies, Electron workspace packages, and bundled local UI assets.",
        "",
        "## 1. Python Backend Runtime Dependencies",
        "",
        "| Package | Version | License |",
        "| :--- | :--- | :--- |",
    ]
    for name, version, lic in py_rows:
        lines.append(f"| `{name}` | `{version}` | {lic} |")

    lines.extend(
        [
            "",
            "## 2. Desktop Shell & Build Dependencies (`electron/`)",
            "",
            "| Package | Version | License |",
            "| :--- | :--- | :--- |",
            *[f"| `{name}` | `{version}` | {lic} |" for name, version, lic in js_rows],
            "",
            "## 3. Bundled Fonts & UI Assets",
            "",
            "| Asset | Source | License |",
            "| :--- | :--- | :--- |",
            "| Inter (`ss03`) | Rasmus Andersson / Google Fonts | SIL Open Font License 1.1 |",
            "| JetBrains Mono | JetBrains / Google Fonts | SIL Open Font License 1.1 |",
            "| Plus Jakarta Sans | Tokotype / Google Fonts | SIL Open Font License 1.1 |",
            "| Inline UI Icons | Lucide Icons (inline SVG paths) | ISC License |",
            "",
            "## 4. On-Demand User-Installed External Tools (Not Bundled)",
            "",
            "External CLI executables (`ExifTool`, `Ghostscript`, `FFmpeg`) are NOT bundled with RJ Auto Metadata installers or archives. When optionally downloaded or installed by the user at runtime, their respective upstream licenses govern their usage.",
            "",
        ]
    )
    return "\n".join(lines)


if __name__ == "__main__":
    content = generate()
    OUTPUT_PATH.write_text(content, encoding="utf-8", newline="\n")
    print(f"Generated {OUTPUT_PATH.name} cleanly.")

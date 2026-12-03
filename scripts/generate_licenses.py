"""Generate THIRD_PARTY_LICENSES.md accurately from installed v4 Python and JS dependencies."""

from __future__ import annotations

import importlib.metadata as importlib_metadata
import json
import re
from collections import deque
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
OUTPUT_PATH = REPO_ROOT / "THIRD_PARTY_LICENSES.md"

_REQ_NAME_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)")


def _normalize_dist_name(raw: str) -> str:
    return re.sub(r"[-_.]+", "-", raw.strip().lower())


def _extract_package_license(dist: importlib_metadata.Distribution) -> str:
    meta = dist.metadata
    license_expr = (meta.get("License-Expression") or "").strip()
    if license_expr:
        return license_expr
    classifiers = [
        line.split("::")[-1].strip()
        for line in meta.get_all("Classifier", [])
        if line.startswith("License ::")
    ]
    if classifiers:
        return ", ".join(dict.fromkeys(classifiers))
    raw_license = (meta.get("License") or "").strip()
    if raw_license:
        first_line = raw_license.splitlines()[0].strip()
        if len(first_line) <= 72:
            return first_line
    return "See package metadata"


def _collect_runtime_python_dists() -> list[tuple[str, str, str]]:
    all_dists: dict[str, importlib_metadata.Distribution] = {}
    for dist in importlib_metadata.distributions():
        name = dist.metadata.get("Name")
        if name:
            all_dists[_normalize_dist_name(name)] = dist

    root_dist = all_dists.get("rj-auto-metadata-backend")
    if root_dist is None:
        raise RuntimeError("rj-auto-metadata-backend distribution not installed in active environment.")

    visited: set[str] = set()
    queue: deque[str] = deque(["rj-auto-metadata-backend"])
    rows: list[tuple[str, str, str]] = []

    while queue:
        norm = queue.popleft()
        if norm in visited:
            continue
        visited.add(norm)
        dist = all_dists.get(norm)
        if dist is None:
            continue

        pkg_name = dist.metadata.get("Name", norm)
        if norm != "rj-auto-metadata-backend":
            rows.append((pkg_name, dist.version, _extract_package_license(dist)))

        for req_str in dist.requires or []:
            # Skip optional extras (e.g., '; extra == "dev"')
            if ";" in req_str and "extra ==" in req_str.split(";", 1)[1]:
                continue
            match = _REQ_NAME_RE.match(req_str.strip())
            if match:
                dep_norm = _normalize_dist_name(match.group(1))
                if dep_norm not in visited and dep_norm in all_dists:
                    queue.append(dep_norm)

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
    OUTPUT_PATH.write_text(content, encoding="utf-8")
    print(f"Generated {OUTPUT_PATH.name} cleanly.")

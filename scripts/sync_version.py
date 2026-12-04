"""Synchronize or verify canonical SemVer from root package.json across packaging manifests."""

from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from pathlib import Path

_SEMVER_RE = re.compile(
    r"^(?P<major>0|[1-9]\d*)\.(?P<minor>0|[1-9]\d*)\.(?P<patch>0|[1-9]\d*)"
    r"(?:-(?P<pre>[0-9A-Za-z.-]+))?(?:\+(?P<build>[0-9A-Za-z.-]+))?$"
)
_PRE_TAG_NUM_RE = re.compile(r"^(?P<tag>[A-Za-z]+)[._-]?(?P<num>\d+)$")


def semver_to_pep440(version: str) -> str:
    """Convert SemVer (e.g. ``4.0.0-dev.0``, ``4.0.0-rc.1``) into PEP 440 version."""
    clean = str(version or "").strip()
    match = _SEMVER_RE.fullmatch(clean)
    if not match:
        raise ValueError(f"Invalid SemVer string: '{version}'")

    base = f"{match.group('major')}.{match.group('minor')}.{match.group('patch')}"
    pre = match.group("pre")
    if not pre:
        return base

    parts = pre.split(".")
    if len(parts) == 2 and parts[1].isdigit():
        tag, num = parts[0].lower(), int(parts[1])
    else:
        single_m = _PRE_TAG_NUM_RE.fullmatch(pre)
        if single_m:
            tag, num = single_m.group("tag").lower(), int(single_m.group("num"))
        else:
            tag, num = pre.lower(), 0

    if tag in ("dev",):
        return f"{base}.dev{num}"
    if tag in ("a", "alpha"):
        return f"{base}a{num}"
    if tag in ("b", "beta"):
        return f"{base}b{num}"
    if tag in ("rc", "c"):
        return f"{base}rc{num}"
    if tag in ("post",):
        return f"{base}.post{num}"
    return f"{base}.dev{num}"


def _read_root_version(repo_root: Path) -> str:
    pkg_path = repo_root / "package.json"
    data = json.loads(pkg_path.read_text(encoding="utf-8"))
    ver = str(data.get("version") or "").strip()
    if not ver:
        raise ValueError(f"Missing 'version' in {pkg_path}")
    # Validate SemVer strictly
    semver_to_pep440(ver)
    return ver


def _update_pyproject_project_version(pyproject_path: Path, pep_version: str) -> None:
    lines = pyproject_path.read_text(encoding="utf-8").splitlines(keepends=True)
    in_project = False
    replaced = False
    out_lines: list[str] = []
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            in_project = stripped == "[project]"
        elif in_project and not replaced and re.match(r'^version\s*=\s*["\']', stripped):
            eol = "\r\n" if line.endswith("\r\n") else ("\n" if line.endswith("\n") else "")
            line = f'version = "{pep_version}"{eol}'
            replaced = True
        out_lines.append(line)
    if not replaced:
        raise ValueError(f"Could not locate [project].version in {pyproject_path}")
    pyproject_path.write_text("".join(out_lines), encoding="utf-8")


def check_or_sync_versions(repo_root: Path, *, check_only: bool) -> tuple[bool, list[str]]:
    """Verify or write-sync canonical SemVer from root package.json to electron/ and backend/."""
    canonical_semver = _read_root_version(repo_root)
    canonical_pep440 = semver_to_pep440(canonical_semver)

    electron_pkg_path = repo_root / "electron" / "package.json"
    backend_toml_path = repo_root / "backend" / "pyproject.toml"

    electron_data = json.loads(electron_pkg_path.read_text(encoding="utf-8"))
    electron_ver = str(electron_data.get("version") or "").strip()

    backend_data = tomllib.loads(backend_toml_path.read_text(encoding="utf-8"))
    backend_ver = str(backend_data.get("project", {}).get("version") or "").strip()

    drifts: list[str] = []
    if electron_ver != canonical_semver:
        drifts.append(
            f"electron/package.json version '{electron_ver}' != canonical '{canonical_semver}'"
        )
    if backend_ver != canonical_pep440:
        drifts.append(
            f"backend/pyproject.toml version '{backend_ver}' != PEP 440 '{canonical_pep440}'"
        )

    if check_only:
        return (len(drifts) == 0), drifts

    if electron_ver != canonical_semver:
        electron_data["version"] = canonical_semver
        electron_pkg_path.write_text(
            json.dumps(electron_data, indent=2) + "\n",
            encoding="utf-8",
        )
    if backend_ver != canonical_pep440:
        _update_pyproject_project_version(backend_toml_path, canonical_pep440)

    return True, []


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sync or check single-source SemVer from root package.json."
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify manifests match root package.json without modifying files.",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory.",
    )
    args = parser.parse_args(argv)
    repo_root = args.root.resolve()

    try:
        canonical = _read_root_version(repo_root)
        pep440 = semver_to_pep440(canonical)
        ok, drifts = check_or_sync_versions(repo_root, check_only=bool(args.check))
    except (OSError, ValueError, KeyError, tomllib.TOMLDecodeError) as exc:
        print(f"[VERSION_ERROR] {exc}", file=sys.stderr)
        return 1

    if args.check:
        if ok:
            print(f"[VERSION_OK] {canonical} (PEP 440: {pep440})")
            return 0
        for item in drifts:
            print(f"[VERSION_DRIFT] {item}", file=sys.stderr)
        return 1

    print(f"[VERSION_SYNCED] {canonical} (PEP 440: {pep440})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

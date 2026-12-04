"""Unit and contract tests for scripts/generate_licenses.py and bundled legal notices."""

from __future__ import annotations

import importlib.metadata as importlib_metadata
import importlib.util
import json
from email.message import EmailMessage
from pathlib import Path
from types import ModuleType

REPO_ROOT = Path(__file__).resolve().parents[3]


def _load_generate_licenses() -> ModuleType:
    script_path = REPO_ROOT / "scripts" / "generate_licenses.py"
    spec = importlib.util.spec_from_file_location("generate_licenses_mod", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_detect_license_from_text_handles_common_licenses() -> None:
    mod = _load_generate_licenses()

    assert (
        mod._detect_license_from_text(
            "Permission is hereby granted, free of charge, to any person obtaining a copy "
            'of this software and associated documentation files (the "Software"), to deal '
            "in the Software without restriction."
        )
        == "MIT"
    )
    assert (
        mod._detect_license_from_text(
            "Apache License\nVersion 2.0, January 2004\nhttp://www.apache.org/licenses/"
        )
        == "Apache-2.0"
    )
    assert (
        mod._detect_license_from_text(
            "Mozilla Public License Version 2.0\n1. Definitions"
        )
        == "MPL-2.0"
    )
    assert (
        mod._detect_license_from_text(
            "Permission to use, copy, modify, and/or distribute this software for any "
            "purpose with or without fee is hereby granted."
        )
        == "ISC"
    )
    assert (
        mod._detect_license_from_text(
            "Redistribution and use in source and binary forms, with or without modification, "
            "are permitted. Neither the name of the copyright holder nor the names of its "
            "contributors may be used to endorse."
        )
        == "BSD-3-Clause"
    )
    assert mod._detect_license_from_text("Proprietary internal notice only.") is None


def test_extract_package_license_reads_resvg_py_and_license_files() -> None:
    mod = _load_generate_licenses()

    resvg_dist = importlib_metadata.distribution("resvg_py")
    assert mod._extract_package_license(resvg_dist) == "MIT"

    class _FakeDist(importlib_metadata.Distribution):
        def __init__(self, license_text: str) -> None:
            self._license_text = license_text
            self._meta = EmailMessage()
            self._meta["Name"] = "fake-pkg"
            self._meta["Version"] = "1.0.0"
            self._meta["License-Expression"] = "UNKNOWN"
            self._meta["License"] = "UNKNOWN"
            self._meta["License-File"] = "LICENSE"

        @property
        def metadata(self) -> EmailMessage:
            return self._meta

        @property
        def version(self) -> str:
            return "1.0.0"

        @property
        def files(self):
            return []

        def read_text(self, filename: str) -> str | None:
            if filename in {"LICENSE", "licenses/LICENSE"}:
                return self._license_text
            return None

        def locate_file(self, path):
            return Path(str(path))

    fake = _FakeDist(
        "Copyright (c) 2026 Example\n"
        "Permission is hereby granted, free of charge, to any person obtaining a copy "
        "of this software to deal in the Software without restriction."
    )
    assert mod._extract_package_license(fake) == "MIT"


def test_collect_runtime_python_dists_includes_uvicorn_standard_extras() -> None:
    mod = _load_generate_licenses()
    rows = mod._collect_runtime_python_dists()
    by_name = {name.lower(): (ver, lic) for name, ver, lic in rows}

    assert "resvg_py" in by_name
    assert by_name["resvg_py"][1] == "MIT"

    for extra_pkg in ("websockets", "httptools", "pyyaml", "watchfiles", "python-dotenv"):
        assert extra_pkg in by_name, f"Expected uvicorn[standard] extra {extra_pkg}"

    for excluded in ("pytest", "ruff", "pyinstaller", "opencv-python"):
        assert excluded not in by_name, f"Dev/optional package {excluded} must not be in runtime notices"

    for name, _, lic in rows:
        assert lic != "See package metadata", f"Unresolved placeholder license for {name}"


def test_generated_notices_and_electron_extra_resources_contract() -> None:
    mod = _load_generate_licenses()
    generated = mod.generate()
    assert "See package metadata" not in generated
    assert "See package.json" not in generated

    notices_path = REPO_ROOT / "THIRD_PARTY_LICENSES.md"
    notices = notices_path.read_text(encoding="utf-8")
    assert "See package metadata" not in notices
    assert "See package.json" not in notices
    assert "| `resvg_py` |" in notices
    assert "| `websockets` |" in notices
    assert "| `httptools` |" in notices
    assert "| `PyYAML` |" in notices
    assert "| `watchfiles` |" in notices

    electron_pkg = json.loads((REPO_ROOT / "electron" / "package.json").read_text(encoding="utf-8"))
    extra_resources = electron_pkg.get("build", {}).get("extraResources", [])
    pairs = {(entry.get("from"), entry.get("to")) for entry in extra_resources if isinstance(entry, dict)}
    assert ("../LICENSE", "LICENSE") in pairs
    assert ("../THIRD_PARTY_LICENSES.md", "THIRD_PARTY_LICENSES.md") in pairs

# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 0 (Git Hygiene, Governance & Characterization Baseline — Sub-Phase `0.2` Complete)
- **Active Branch**: `task/repo-cleanup-governance` (branched from `dev` `017c2d8`)
- **Latest Commit**: *(this commit)* `docs(governance): mirror RJ governance docs, DESIGN.md, and v4 ADRs` (prior commit `8f35c03`)
- **Working Tree**: Clean on commit `0.2`
- **Build / Test State**: Baseline `pytest tests/api/ -v` passes (`13 passed`), `git ls-files -i -c --exclude-standard` empty, zero native emoji verified

---

## 2. Active In-Flight Context

Sub-Phases `0.1` (`8f35c03`) and `0.2` established the v4 rebuild workspace scaffold and full governance framework without altering legacy `src/` runtime behavior yet:
- **Repository Baseline Cleaned (`0.1`)**: Restored `.gitattributes`, fixed `.gitignore` (root-anchoring `/v[0-9]*/`, `/tools/`, `/installers/`, ignoring `*config*.json` and `safe_storage*.bin`, fixing `src/processing/vector_processing/` match), removed tracked 77 MB `sample_files/` and 94 stale `licenses/` templates, and created `package.json`, `pnpm-workspace.yaml`, and `backend/pyproject.toml`.
- **Governance & Platform Specs Mirrored (`0.2`)**: Created/rewrote `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{DOCS_STYLE,GIT_POLICY,INDEX,ARCHITECTURE,ROADMAP,DECISIONS,CURRENT_STATE,HANDOFF}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, and `docs/agent-logs/2026-11-28.md`. Left `docs/ANALISYS_REFACTORING.md` and `docs/CODEBASE_ANALYSIS.md` untouched per `AGENTS.md` Rule #2.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 0.3 (`tests/backend/`)**: Create `tests/backend/conftest.py` and offline `pytest` characterization suites in `tests/backend/unit/` (`test_categories_baseline.py`, `test_csv_schemas_baseline.py`, `test_sanitizers_baseline.py`) against existing `src/` modules.
2. **Verification (`Sub-Phase 0.3`)**: Run `pytest tests/backend/unit/ -v`, `pytest tests/api/ -v`, `git ls-files -i -c --exclude-standard`, and verify zero native emoji across new test/doc files.
3. **Commit (`Sub-Phase 0.3`)**: Update `docs/ROADMAP.md`, `docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, and prepend `Session Entry 3` to `docs/agent-logs/2026-11-28.md` in the same commit as the baseline tests (`1 Sub-Phase = 1 Commit`).

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Do NOT Touch Read-Only Legacy Docs)**: Never edit, move, or delete `docs/ANALISYS_REFACTORING.md` (and keep `docs/CODEBASE_ANALYSIS.md` untouched in Phase 0) unless explicitly authorized by the owner.
- **Trap 2 (Do NOT Launch `python main.py` Unattended)**: Launching legacy `main.py` mutates `Documents/RJ Auto Metadata/config.json` and sends GA4 telemetry if local `src/config/firebase_config.py` is present. Keep all Phase 0 verification strictly offline against `tmp_path`.
- **Trap 3 (Legacy Silent Bugs to Characterize Carefully)**: `csv_exporter.write_to_platform_csvs_safe()` has its return commented out (`None`), so `write_to_platform_csvs()` returns `False` even when files were written; `for_shutterstock.py` defines 26 image categories while `csv_exporter.py` `allowed_image` lists 20; `_try_minimal_video_metadata()` in `exif_writer.py` also lacks a return statement.
- **Trap 4 (Adobe Stock CSV `1..21` vs DOM `10001..10988`)**: CSV exports require `"1"`..`"21"`, never `10001..10988` browser-extension DOM IDs.
- **Trap 5 (Owner Decisions & Git Prerequisite Pending)**: Owner has not yet created `legacy` from `main` (`4c9d519`), fast-forwarded `dev` to `main`, pruned old branches, or ruled on `ADR-007` (`AGPL-3.0` vs `MIT`) and `ADR-006` (Depositphotos 5-col vs 7-col / Shutterstock `'Arts'` vs `'The Arts'`). Never push to `origin` or merge into `dev`/`main` without owner confirmation.

---

## 5. How to Run & Verify Locally

1. Run existing API smoke tests: `pytest tests/api/ -v`
2. Run v4 backend baseline tests (Sub-Phase 0.3+): `pytest tests/backend/unit/ -v`
3. Verify `.gitignore` safety: `git ls-files -i -c --exclude-standard` (must return empty)

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 02 | 2026-11-28 | `task/repo-cleanup-governance` | *(this commit)* | Mirrored RJ governance docs, `DESIGN.md`, v4 `ARCHITECTURE`/`ROADMAP`/`DECISIONS` (`ADR-001`..`ADR-008`), and CSV/ExifTool reference specs (`0` broken links, `0` emoji) | Sub-Phase `0.3`: Golden-master characterization tests in `tests/backend/unit/` |
| 01 | 2026-11-28 | `task/repo-cleanup-governance` | `8f35c03` | Branched `task/repo-cleanup-governance` from `dev`, added `.gitattributes`, fixed `.gitignore`, removed `sample_files/` & `licenses/`, scaffolded `package.json`, `pnpm-workspace.yaml`, `backend/pyproject.toml` (`13` smoke tests passed) | Sub-Phase `0.2`: Governance docs, `DESIGN.md`, and v4 ADRs |

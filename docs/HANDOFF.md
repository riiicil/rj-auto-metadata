# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 0 Complete (Git Hygiene, Governance & Characterization Baseline — Merged `--no-ff` to `dev`)
- **Active Branch**: `dev` (ready to branch `task/backend-core-foundation` for Phase 1)
- **Latest Commit**: Phase 0 (`0.1`..`0.3`) merged into `dev` via `--no-ff`
- **Working Tree**: Clean on `dev`
- **Build / Test State**: `pytest tests/backend/unit/ -v` (`86 passed`), `pytest tests/api/ -v` (`13 passed`), `git ls-files -i -c --exclude-standard` empty, zero native emoji verified

---

## 2. Active In-Flight Context

Phase 0 (`task/repo-cleanup-governance`) completed all 3 Sub-Phases (`0.1`..`0.3`), applied all owner ADR rulings, and merged cleanly into `dev`:
- **Sub-Phase 0.1 (`8f35c03`)**: Restored `.gitattributes`, fixed `.gitignore` (root-anchoring `/v[0-9]*/`, `/tools/`, `/installers/`, ignoring `*config*.json` & `safe_storage*.bin`, fixing `src/processing/vector_processing/` match), removed tracked 77 MB `sample_files/` and 94 stale `licenses/` templates, and scaffolded `package.json`, `pnpm-workspace.yaml`, and `backend/pyproject.toml`.
- **Sub-Phase 0.2 (`d670b7c`)**: Mirrored & adapted `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{DOCS_STYLE,GIT_POLICY,INDEX,ARCHITECTURE,ROADMAP,DECISIONS,CURRENT_STATE,HANDOFF}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, and `docs/agent-logs/2026-11-28.md`.
- **Sub-Phase 0.3 + Owner Rulings**: Added offline golden-master `pytest` suites (`tests/backend/unit/`, `86 passed`), created local `legacy` archive branch from `main` (`4c9d519`), removed `docs/ANALISYS_REFACTORING.md` & `docs/CODEBASE_ANALYSIS.md` from active branch, switched `LICENSE` to **MIT** (`ADR-007`), locked **Depositphotos 5-column** & **Shutterstock `RJ_AIO_Metadata` 26/19** specs (`ADR-006`), updated `docs/GIT_POLICY.md` release merge sequence (`git push origin dev` + `git branch -d`), and merged into `dev`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Start Phase 1 (`task/backend-core-foundation`)**: Create `git switch -c task/backend-core-foundation dev`.
2. **Sub-Phase 1.1 (`feat(core): add FastAPI app, bridge auth, SSRF guard, and date logger`)**: Build `backend/app/main.py`, unauthenticated `GET /health`, per-launch `X-Bridge-Token` middleware + WS auth, `core/security.py` SSRF guard (`validate_ai_base_url`, `is_blocked_hostname`), and secret-redacting `core/logger.py` (`logs/YYYY-MM-DD/`); omit GA4 telemetry completely.
3. **Follow Inline Doc Discipline**: Bundle code + tests (`tests/backend/`) + inline doc updates (`CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `agent-logs/YYYY-MM-DD.md`) in every single Sub-Phase commit (`1 Sub-Phase = 1 Commit`).

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Do NOT Launch `python main.py` Unattended)**: Launching legacy `main.py` mutates `Documents/RJ Auto Metadata/config.json` and sends GA4 telemetry if local `src/config/firebase_config.py` is present.
- **Trap 2 (Legacy Silent Bugs Locked by Characterization Tests)**: `csv_exporter.write_to_platform_csvs_safe()` returns `None` (`write_to_platform_csvs()` returns `False`); `for_shutterstock.py` defines 26 image categories using `'Arts'` whereas v4 canonicalizes on `'The Arts'` (`RJ_AIO_Metadata`); `"old"` in `"Golden"` can trigger substring matches in `for_shutterstock.py`; `_try_minimal_video_metadata()` in `exif_writer.py` also lacks a return statement.
- **Trap 3 (Adobe Stock CSV `1..21` vs DOM `10001..10988`)**: CSV exports require `"1"`..`"21"`, never `10001..10988` browser-extension DOM IDs.
- **Trap 4 (Shutterstock Image vs Video Categories)**: Video strictly has **19** categories and excludes the **7** image-only categories (`Abstract`, `Beauty/Fashion`, `Celebrities`, `Interiors`, `Miscellaneous`, `Parks/Outdoor`, `Vintage`), per `docs/references/platform_csv_schemas.md`.
- **Trap 5 (Remote Push & Old Branch Pruning)**: Owner push to `origin` (`dev`, `legacy`, pruning the 14 merged `task/*` branches and local `pr-4`/`pr-5`) awaits explicit owner execution/instruction.

---

## 5. How to Run & Verify Locally

1. Run v4 baseline backend tests: `pytest tests/backend/unit/ -v`
2. Run legacy API smoke tests: `pytest tests/api/ -v`
3. Verify `.gitignore` safety: `git ls-files -i -c --exclude-standard` (must return empty)

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 04 | 2026-11-28 | `dev` | *(merge commit)* | Applied owner rulings (created local `legacy` at `4c9d519`, archived legacy docs, switched `LICENSE` to MIT, locked Depositphotos 5-col & `RJ_AIO_Metadata` Shutterstock 26/19 specs, updated `GIT_POLICY.md`), amended commit `0.3`, and merged `task/repo-cleanup-governance` -> `dev` via `--no-ff` | Phase 1 (`task/backend-core-foundation`), Sub-Phase `1.1` |
| 03 | 2026-11-28 | `task/repo-cleanup-governance` | `81bf66f` | Added offline golden-master `pytest` suites in `tests/backend/unit/` covering Adobe Stock 21 / Shutterstock 26+19 categories, 6 platform CSV schemas, and sanitizers (`86 passed`, `13` smoke passed, `0` emoji) | Apply owner ADR/legacy-doc rulings and merge to `dev` |
| 02 | 2026-11-28 | `task/repo-cleanup-governance` | `d670b7c` | Mirrored RJ governance docs, `DESIGN.md`, v4 `ARCHITECTURE`/`ROADMAP`/`DECISIONS` (`ADR-001`..`ADR-008`), and CSV/ExifTool reference specs (`0` broken links, `0` emoji) | Sub-Phase `0.3`: Golden-master characterization tests in `tests/backend/unit/` |
| 01 | 2026-11-28 | `task/repo-cleanup-governance` | `8f35c03` | Branched `task/repo-cleanup-governance` from `dev`, added `.gitattributes`, fixed `.gitignore`, removed `sample_files/` & `licenses/`, scaffolded `package.json`, `pnpm-workspace.yaml`, `backend/pyproject.toml` (`13` smoke tests passed) | Sub-Phase `0.2`: Governance docs, `DESIGN.md`, and v4 ADRs |

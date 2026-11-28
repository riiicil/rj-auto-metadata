# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 1 Complete & Audited (Merging `task/backend-core-foundation` into `dev`)
- **Active Branch**: `task/backend-core-foundation` (branched from `dev` `238450d`)
- **Latest Commit**: *(this commit)* `fix(backend): add tools manifest, checksum URLs, and commit policy`
- **Working Tree**: Clean on amended polish commit
- **Build / Test State**: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`149 passed`), `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/` (`All checks passed`)

---

## 2. Active In-Flight Context

Phase 1 (`task/backend-core-foundation`) is complete across all 3 Sub-Phases (`1.1`..`1.3`) plus post-audit hardening:
- **Phase 0 Remediation (`3133584`)**: Provisioned Python `3.12` `.venv/` via `uv`, updated `package.json` `test:backend`, and added temporary `legacy-baseline` extra in `backend/pyproject.toml`.
- **Sub-Phase 1.1 (`ff15808`)**: Implemented `backend/run.py` (Proactor loop + UTF-8 stdio), `backend/app/main.py`, `backend/app/core/config.py`, `backend/app/core/security.py` (`X-Bridge-Token` HTTP `401`/`403` + WS `1008`, `enc:v1:` & masking helpers, `validate_ai_base_url` / redirect / DNS SSRF guard), `backend/app/core/logger.py` (date-foldered `logs/YYYY-MM-DD/`, secret redaction, WS ring buffer), `backend/app/api/health.py`, and `33` unit tests; GA4 telemetry completely omitted.
- **Sub-Phase 1.2 (`a99f208`)**: Implemented `backend/app/db/{models,database}.py` (`jobs`, `job_items`, `settings` SQLite WAL + PRAGMAs + cascade FK + `recover_interrupted_jobs()`), `backend/app/schemas/schemas.py` (`AppSettingsSchema`), `backend/app/api/settings.py` (`GET/PUT /api/settings`, masked secret preservation, opaque `enc:v1:` support, SSRF `400`, dead-key drop, no cwd fallback, opt-in `POST /api/settings/import-legacy`), live `db_ok` probe on `/health`, and `6` unit tests (`138` total passed).
- **Sub-Phase 1.3 (`5715d07`)**: Implemented `backend/app/services/dependency_service.py` & `backend/app/api/system.py` (`GET /api/system/dependencies`, `GET /api/system/downloads/status`, `POST /api/system/tools/{tool}/download` with `PATH`-first / `RJ_TOOLS_DIR` discovery, bounded `--version`/`-ver` probes, SSRF-checked streaming download, SHA-256 verification, Zip Slip rejection, `409` download lock, zero bundled CLI binaries) and `8` unit tests (`146` total passed).
- **Post-Audit Polish *(this commit)***: Added `backend/app/data/tools_manifest.json` (`ExifTool 13.64` w/ SHA-256, `Ghostscript 10.08.0` silent `.exe` Option A w/ SHA-256, `FFmpeg` w/ `sha256_url`), companion `sha256_url` fetcher, legacy numeric clamping on `import-legacy`, and single-line `<= 72` char commit enforcement in `AGENTS.md`/`GIT_POLICY.md` (`149` total passed).

---

## 3. Actionable Next Steps for Incoming Agent

1. **Merge Phase 1 (When Owner Confirms)**: Merge `task/backend-core-foundation` into `dev` via `git merge --no-ff` following `docs/GIT_POLICY.md`.
2. **Start Phase 2 (`task/ai-gateway-sanitizer`)**: Branch from `dev` and implement **Sub-Phase 2.1** (`feat(ai): build universal OpenAI-compat vision client, catalog filter, and key rotator`).
3. **Follow Inline Doc Discipline**: Bundle code + tests (`tests/backend/`) + inline doc updates (`CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `agent-logs/YYYY-MM-DD.md`) in every single Sub-Phase commit (`1 Sub-Phase = 1 Commit`, strict one-line Conventional Commit <= 72 chars).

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
| 09 | 2026-11-28 | `task/backend-core-foundation` -> `dev` | *(this commit)* | Added `tools_manifest.json` (`ExifTool 13.64`, `Ghostscript 10.08.0` `.exe`, `FFmpeg` `sha256_url`), silent GS Option A installer, legacy import clamping, and single-line commit policy (`149` passed); merging `-> dev` & pushing `origin/dev` | Phase 2 (`task/ai-gateway-sanitizer`), Sub-Phase `2.1` |
| 08 | 2026-11-28 | `task/backend-core-foundation` | `5715d07` | Sub-Phase `1.3`: On-demand runtime tool downloader (`ExifTool`, `Ghostscript`, `FFmpeg`), PATH/AppData discovery, SHA-256 + Zip Slip + SSRF checks, `409` lock (`146` passed) | Owner review & merge `task/backend-core-foundation` -> `dev`, then Phase 2 (`task/ai-gateway-sanitizer`) |
| 07 | 2026-11-28 | `task/backend-core-foundation` | `a99f208` | Sub-Phase `1.2`: SQLite WAL (`jobs`, `job_items`, `settings`), masked `/api/settings` + opaque `enc:v1:`, crash recovery & legacy importer (`138` passed) | Sub-Phase `1.3`: On-demand downloader for ExifTool, Ghostscript & FFmpeg |
| 06 | 2026-11-28 | `task/backend-core-foundation` | `ff15808` | Sub-Phase `1.1`: FastAPI core (`run.py`, `main.py`, `config.py`, `security.py`, `logger.py`, `health.py`) + Ruff lint config + `33` unit tests (`132` total passed) | Sub-Phase `1.2`: SQLite WAL persistence, masked settings API & crash recovery |
| 05 | 2026-11-28 | `task/backend-core-foundation` | `3133584` | Phase 0 remediation: provisioned `.venv` via `uv`, aligned `test:backend`, added `legacy-baseline` extra (`99` passed) | Sub-Phase `1.1`: FastAPI core, auth, SSRF guard, date logger |
| 04 | 2026-11-28 | `dev` | `238450d` | Applied owner rulings (created local `legacy` at `4c9d519`, archived legacy docs, switched `LICENSE` to MIT, locked Depositphotos 5-col & `RJ_AIO_Metadata` Shutterstock 26/19 specs, updated `GIT_POLICY.md`), amended commit `0.3`, and merged `task/repo-cleanup-governance` -> `dev` via `--no-ff` | Phase 1 (`task/backend-core-foundation`), Sub-Phase `1.1` |
| 03 | 2026-11-28 | `task/repo-cleanup-governance` | `81bf66f` | Added offline golden-master `pytest` suites in `tests/backend/unit/` covering Adobe Stock 21 / Shutterstock 26+19 categories, 6 platform CSV schemas, and sanitizers (`86 passed`, `13` smoke passed, `0` emoji) | Apply owner ADR/legacy-doc rulings and merge to `dev` |
| 02 | 2026-11-28 | `task/repo-cleanup-governance` | `d670b7c` | Mirrored RJ governance docs, `DESIGN.md`, v4 `ARCHITECTURE`/`ROADMAP`/`DECISIONS` (`ADR-001`..`ADR-008`), and CSV/ExifTool reference specs (`0` broken links, `0` emoji) | Sub-Phase `0.3`: Golden-master characterization tests in `tests/backend/unit/` |
| 01 | 2026-11-28 | `task/repo-cleanup-governance` | `8f35c03` | Branched `task/repo-cleanup-governance` from `dev`, added `.gitattributes`, fixed `.gitignore`, removed `sample_files/` & `licenses/`, scaffolded `package.json`, `pnpm-workspace.yaml`, `backend/pyproject.toml` (`13` smoke tests passed) | Sub-Phase `0.2`: Governance docs, `DESIGN.md`, and v4 ADRs |

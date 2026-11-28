# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 1 In Progress (Sub-Phase 1.1 Complete)
- **Active Branch**: `task/backend-core-foundation` (branched from `dev` `238450d`)
- **Latest Commit**: *(this commit)* `feat(core): add FastAPI app, bridge auth, SSRF guard, and date logger`
- **Working Tree**: Clean on Sub-Phase 1.1 commit
- **Build / Test State**: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`132 passed`), `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/` (`All checks passed`)

---

## 2. Active In-Flight Context

Phase 1 is underway on `task/backend-core-foundation`:
- **Phase 0 Remediation (`3133584`)**: Provisioned Python `3.12` `.venv/` via `uv`, updated `package.json` `test:backend`, and added temporary `legacy-baseline` extra in `backend/pyproject.toml`.
- **Sub-Phase 1.1 *(this commit)***: Implemented `backend/run.py` (Proactor loop + UTF-8 stdio), `backend/app/main.py`, `backend/app/core/config.py`, `backend/app/core/security.py` (`X-Bridge-Token` HTTP `401`/`403` + WS `1008`, `enc:v1:` & masking helpers, `validate_ai_base_url` / redirect / DNS SSRF guard), `backend/app/core/logger.py` (date-foldered `logs/YYYY-MM-DD/`, secret redaction, WS ring buffer), `backend/app/api/health.py` (public `GET /health`, `POST /api/system/shutdown`, `POST /api/system/open-logs`, `WS /ws/jobs`), and `tests/backend/unit/test_core_security_logger.py` (`33` unit tests); GA4 telemetry completely omitted.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 1.2 (`feat(db): add SQLite WAL persistence, masked settings API, and crash recovery`)**: Implement `backend/app/db/{models,database}.py` (`jobs`, `job_items`, `settings`), WAL PRAGMAs, `recover_interrupted_jobs()`, `backend/app/schemas/schemas.py`, and `backend/app/api/settings.py` (`GET/PUT /api/settings`, opaque `enc:v1:` + masked key preservation, SSRF validation, opt-in legacy `config.json` importer, dropping dead keys and cwd fallback writes).
2. **Sub-Phase 1.3 (`feat(tools): add on-demand runtime downloader for ExifTool, Ghostscript, and FFmpeg`)**: Implement `services/dependency_service.py` and `api/system.py` endpoints with SHA-256 verification and `409` download lock.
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
| 06 | 2026-11-28 | `task/backend-core-foundation` | *(this commit)* | Sub-Phase `1.1`: FastAPI core (`run.py`, `main.py`, `config.py`, `security.py`, `logger.py`, `health.py`) + Ruff lint config + `33` unit tests (`132` total passed) | Sub-Phase `1.2`: SQLite WAL persistence, masked settings API & crash recovery |
| 05 | 2026-11-28 | `task/backend-core-foundation` | `3133584` | Phase 0 remediation: provisioned `.venv` via `uv`, aligned `test:backend`, added `legacy-baseline` extra (`99` passed) | Sub-Phase `1.1`: FastAPI core, auth, SSRF guard, date logger |
| 04 | 2026-11-28 | `dev` | `238450d` | Applied owner rulings (created local `legacy` at `4c9d519`, archived legacy docs, switched `LICENSE` to MIT, locked Depositphotos 5-col & `RJ_AIO_Metadata` Shutterstock 26/19 specs, updated `GIT_POLICY.md`), amended commit `0.3`, and merged `task/repo-cleanup-governance` -> `dev` via `--no-ff` | Phase 1 (`task/backend-core-foundation`), Sub-Phase `1.1` |
| 03 | 2026-11-28 | `task/repo-cleanup-governance` | `81bf66f` | Added offline golden-master `pytest` suites in `tests/backend/unit/` covering Adobe Stock 21 / Shutterstock 26+19 categories, 6 platform CSV schemas, and sanitizers (`86 passed`, `13` smoke passed, `0` emoji) | Apply owner ADR/legacy-doc rulings and merge to `dev` |
| 02 | 2026-11-28 | `task/repo-cleanup-governance` | `d670b7c` | Mirrored RJ governance docs, `DESIGN.md`, v4 `ARCHITECTURE`/`ROADMAP`/`DECISIONS` (`ADR-001`..`ADR-008`), and CSV/ExifTool reference specs (`0` broken links, `0` emoji) | Sub-Phase `0.3`: Golden-master characterization tests in `tests/backend/unit/` |
| 01 | 2026-11-28 | `task/repo-cleanup-governance` | `8f35c03` | Branched `task/repo-cleanup-governance` from `dev`, added `.gitattributes`, fixed `.gitignore`, removed `sample_files/` & `licenses/`, scaffolded `package.json`, `pnpm-workspace.yaml`, `backend/pyproject.toml` (`13` smoke tests passed) | Sub-Phase `0.2`: Governance docs, `DESIGN.md`, and v4 ADRs |

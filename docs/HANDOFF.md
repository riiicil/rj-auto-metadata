# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 2 Complete (`task/ai-gateway-sanitizer`, Ready for Owner Review & Merge to `dev`)
- **Active Branch**: `task/ai-gateway-sanitizer` (branched from `dev` `3795b83`)
- **Latest Commit**: *(this commit)* `feat(ai): port prompt engine, sanitizer, and JSON normalizer`
- **Working Tree**: Clean on Sub-Phase 2.2 commit
- **Build / Test State**: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`186 passed`), `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/` (`All checks passed`)

---

## 2. Active In-Flight Context

Phase 2 (`task/ai-gateway-sanitizer`) is complete across both Sub-Phases (`2.1` and `2.2`), plus Phase 0-1 verification fixes (`56c8f2b`):
- **Phase 0-1 Audit Fixes (`56c8f2b`)**: Hardened non-secret `"****"` save behavior in `settings.py`, added legacy `priority` alias (`Details`/`Kualitas`/`Fast`) and blank numeric handling in `import-legacy`, blocked decimal/hex/octal IPv4 literals in `is_blocked_hostname`, enabled `resolve_dns=True` for live tool downloads, and synced `ROADMAP.md` (`158 passed`).
- **Sub-Phase 2.1 (`073748a`)**: Implemented `backend/app/core/{errors,provider_presets,ai_client}.py`, `backend/app/services/provider_service.py`, `backend/app/api/providers.py` (`GET /api/providers`, `POST /api/providers/models`, `POST /api/providers/verify-keys`), schemas, and `13` offline tests (`171` total passed).
- **Sub-Phase 2.2 *(this commit)***: Implemented stateless `PromptConfig` + `build_metadata_prompt()` in `backend/app/core/ai_prompt.py` (all Advanced bounds wired independently, Adobe Stock `1..21`, Shutterstock `26`/`19`, fixed `'Sports/Recreation'` and `'The Arts'`) and `backend/app/core/sanitizer.py` (`extract_and_parse_json` with fence/`<think>`/trailing-comma/partial salvage, `normalize_llm_metadata_keys`, `smart_clamp` avoiding `"Dr."`/`"No."` cuts, Vecteezy-only filetype filter, trademark/spam filters, case-insensitive dedup preserving first case, pre-EXIF `inject_keywords`, and Unicode+Windows-reserved-name `sanitize_filename`) with `15` unit tests (`186` total passed).

---

## 3. Actionable Next Steps for Incoming Agent

1. **Merge Phase 2 (When Owner Confirms)**: Merge `task/ai-gateway-sanitizer` into `dev` via `git merge --no-ff` following `docs/GIT_POLICY.md`.
2. **Start Phase 3 (`task/media-metadata-pipeline`)**: Branch from `dev` and implement **Sub-Phase 3.1** (`feat(media): build single-pass media prep with 1024px vision resize, resvg-py, and video frames`).
3. **Keep Inline Doc Discipline**: Bundle code + tests + inline doc updates (`CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `agent-logs/YYYY-MM-DD.md`) in every single Sub-Phase commit.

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
| 11 | 2026-11-28 | `task/ai-gateway-sanitizer` | *(this commit)* | Sub-Phase `2.2`: stateless `ai_prompt.py`, `sanitizer.py` (JSON normalizer/salvage, `smart_clamp`, Vecteezy/trademark filters, reserved filenames) (`186` passed) | Owner review & merge `-> dev`, then Phase 3 (`task/media-metadata-pipeline`) |
| 10 | 2026-11-28 | `task/ai-gateway-sanitizer` | `073748a` | Phase 0-1 verification fixes (`56c8f2b`) + Sub-Phase `2.1`: universal async vision client, 4-tier filter, `Retry-After` rotator, `/api/providers/*` (`171` passed) | Sub-Phase `2.2`: prompt engine, sanitizer, JSON normalizer |
| 09 | 2026-11-28 | `task/backend-core-foundation` -> `dev` | `07e41d1` | Added `tools_manifest.json` (`ExifTool 13.64`, `Ghostscript 10.08.0` `.exe`, `FFmpeg` `sha256_url`), silent GS Option A installer, legacy import clamping, and single-line commit policy (`149` passed); merged `-> dev` (`3795b83`) | Phase 2 (`task/ai-gateway-sanitizer`), Sub-Phase `2.1` |
| 08 | 2026-11-28 | `task/backend-core-foundation` | `5715d07` | Sub-Phase `1.3`: On-demand runtime tool downloader (`ExifTool`, `Ghostscript`, `FFmpeg`), PATH/AppData discovery, SHA-256 + Zip Slip + SSRF checks, `409` lock (`146` passed) | Owner review & merge `task/backend-core-foundation` -> `dev`, then Phase 2 (`task/ai-gateway-sanitizer`) |
| 07 | 2026-11-28 | `task/backend-core-foundation` | `a99f208` | Sub-Phase `1.2`: SQLite WAL (`jobs`, `job_items`, `settings`), masked `/api/settings` + opaque `enc:v1:`, crash recovery & legacy importer (`138` passed) | Sub-Phase `1.3`: On-demand downloader for ExifTool, Ghostscript & FFmpeg |
| 06 | 2026-11-28 | `task/backend-core-foundation` | `ff15808` | Sub-Phase `1.1`: FastAPI core (`run.py`, `main.py`, `config.py`, `security.py`, `logger.py`, `health.py`) + Ruff lint config + `33` unit tests (`132` total passed) | Sub-Phase `1.2`: SQLite WAL persistence, masked settings API & crash recovery |
| 05 | 2026-11-28 | `task/backend-core-foundation` | `3133584` | Phase 0 remediation: provisioned `.venv` via `uv`, aligned `test:backend`, added `legacy-baseline` extra (`99` passed) | Sub-Phase `1.1`: FastAPI core, auth, SSRF guard, date logger |
| 04 | 2026-11-28 | `dev` | `238450d` | Applied owner rulings (created local `legacy` at `4c9d519`, archived legacy docs, switched `LICENSE` to MIT, locked Depositphotos 5-col & `RJ_AIO_Metadata` Shutterstock 26/19 specs, updated `GIT_POLICY.md`), amended commit `0.3`, and merged `task/repo-cleanup-governance` -> `dev` via `--no-ff` | Phase 1 (`task/backend-core-foundation`), Sub-Phase `1.1` |
| 03 | 2026-11-28 | `task/repo-cleanup-governance` | `81bf66f` | Added offline golden-master `pytest` suites in `tests/backend/unit/` covering Adobe Stock 21 / Shutterstock 26+19 categories, 6 platform CSV schemas, and sanitizers (`86 passed`, `13` smoke passed, `0` emoji) | Apply owner ADR/legacy-doc rulings and merge to `dev` |
| 02 | 2026-11-28 | `task/repo-cleanup-governance` | `d670b7c` | Mirrored RJ governance docs, `DESIGN.md`, v4 `ARCHITECTURE`/`ROADMAP`/`DECISIONS` (`ADR-001`..`ADR-008`), and CSV/ExifTool reference specs (`0` broken links, `0` emoji) | Sub-Phase `0.3`: Golden-master characterization tests in `tests/backend/unit/` |
| 01 | 2026-11-28 | `task/repo-cleanup-governance` | `8f35c03` | Branched `task/repo-cleanup-governance` from `dev`, added `.gitattributes`, fixed `.gitignore`, removed `sample_files/` & `licenses/`, scaffolded `package.json`, `pnpm-workspace.yaml`, `backend/pyproject.toml` (`13` smoke tests passed) | Sub-Phase `0.2`: Governance docs, `DESIGN.md`, and v4 ADRs |

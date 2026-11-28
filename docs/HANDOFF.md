# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 6 In Progress — Sub-Phase `6.1` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui` (staying on branch per owner request for live UI/UX testing & revisions)
- **Latest Commit**: *(this commit)* `build(release): add dev/app/build scripts and PyInstaller packaging`
- **Working Tree**: Clean on Sub-Phase 6.1 commit
- **Build / Test State**: `dev.ps1 -SmokeTest` (`[SMOKE_OK]`); `check.ps1` (`16` frontend, `119` backend pytest, Ruff clean); `build.ps1 -Clean` produced `dist/setup.exe`, Portable exe, `releases/v4.0.0-dev.0.zip` (`0` forbidden tools/secrets); packaged CDP smoke passed (`0` errors)

---

## 2. Active In-Flight Context

Sub-Phase `6.1` is complete directly on `task/electron-vanilla-ui`:
- **Legacy Cleanup (`src/`, `main.py`, `tests/api/`, `backend/pyproject.toml`)**: Removed superseded v3 runtime files and Phase 0 `src/`-coupled characterization baseline tests (`v3.12.3` remains archived on `legacy` `4c9d519`), uninstalled `openai`/`portalocker`/`requests`, installed `pyinstaller 6.22.3`, and imported `fastapi_app` directly in `backend/run.py` for frozen execution.
- **Launch, Check & Release Build Pipeline (`scripts/`, `THIRD_PARTY_LICENSES.md`)**: Implemented `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}` (all clearing `ELECTRON_RUN_AS_NODE` cleanly) and auto-generated `THIRD_PARTY_LICENSES.md` from actual v4 Python + JS + font/icon licenses. `build.ps1 -Clean` bundled `rj-auto-metadata-backend.exe` (`--onedir`), packaged NSIS `dist/setup.exe` (`104.12 MB`), Portable exe (`95.95 MB`), and `releases/v4.0.0-dev.0.zip` (`104.13 MB`) with clean win-unpacked audit and verified live packaged boot via CDP.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Owner Interactive Testing & Revisions**: Owner tests the live app (`.\scripts\app.ps1`, `scripts\app.bat`, `.\scripts\dev.ps1`, or `dist\`) and requests any UI/UX or workflow adjustments directly on `task/electron-vanilla-ui`.
2. **Sub-Phase `6.2` (`chore(release)`)**: After revisions settle, synchronize `4.0.0` across manifests/docs, refresh `README.md` / `CONTRIBUTING.md` / `CHANGELOG.md`, run the final verification matrix, and await owner approval before `--no-ff` merge to `dev` / release on `main`.
3. **Keep Inline Doc Discipline**: Never push to `origin` or merge branches without explicit owner approval.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Do NOT Launch `python main.py` Unattended)**: Launching legacy `main.py` mutates `Documents/RJ Auto Metadata/config.json` and sends GA4 telemetry if local `src/config/firebase_config.py` is present.
- **Trap 2 (Legacy Silent Bugs Locked by Characterization Tests)**: `csv_exporter.write_to_platform_csvs_safe()` returns `None` (`write_to_platform_csvs()` returns `False`); `for_shutterstock.py` defines 26 image categories using `'Arts'` whereas v4 canonicalizes on `'The Arts'` (`RJ_AIO_Metadata`); `"old"` in `"Golden"` can trigger substring matches in `for_shutterstock.py`; `_try_minimal_video_metadata()` in `exif_writer.py` also lacks a return statement.
- **Trap 3 (Adobe Stock CSV `1..21` vs DOM `10001..10988`)**: CSV exports require `"1"`..`"21"`, never `10001..10988` browser-extension DOM IDs.
- **Trap 4 (Shutterstock Image vs Video Categories)**: Video strictly has **19** categories and excludes the **7** image-only categories (`Abstract`, `Beauty/Fashion`, `Celebrities`, `Interiors`, `Miscellaneous`, `Parks/Outdoor`, `Vintage`), per `docs/references/platform_csv_schemas.md`.
- **Trap 5 (Remote Push & Old Branch Pruning)**: Owner push to `origin` (`dev`, `legacy`, pruning the 14 merged `task/*` branches and local `pr-4`/`pr-5`) awaits explicit owner execution/instruction.

---

## 5. How to Run & Verify Locally

1. Run v4 backend tests: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v`
2. Run legacy API smoke tests: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/api/ -v`
3. Run Ruff linter: `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/`
4. Verify `.gitignore` safety: `git ls-files -i -c --exclude-standard` (must return empty)

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `6.1`: removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Owner live UI/UX testing & revisions, then Sub-Phase `6.2` |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean; Phase 5 complete | Owner confirmation to `--no-ff` merge `-> dev`, then Phase 6 |
| 22 | 2026-11-28 | `task/electron-vanilla-ui` | `1120a8d` | Sub-Phase `5.3`: complete `Workspace`, `Results`, and `Settings` pages + live Electron/FastAPI CDP smoke verification (`0` console/CSP errors) | Sub-Phase `5.4`: Offline `node --test` frontend & preload suites |
| 21 | 2026-11-28 | `task/electron-vanilla-ui` | `607e5f0` | Sub-Phase `5.2`: Raycast dark shell (`index.html`, `@layer` CSS, bundled fonts), `CustomSelect`, controls, modal, `ApiBridge`, `BridgeWsClient`, `AppStore`, `AppRouter` (`0` CSP/console errors) | Sub-Phase `5.3`: Implement Workspace, Results, and Settings pages |
| 20 | 2026-11-28 | `task/electron-vanilla-ui` | `1fa3427` | Sub-Phase `5.1`: hardened Electron shell (`main.ts`, `preload.ts`), `safeStorage` IPC, `app://rjam/`, `taskkill /T /F`, `resources/icons/` (`tsc` exit 0) | Sub-Phase `5.2`: Raycast dark shell, bridge, WS client & components |
| 19 | 2026-11-28 | `task/electron-vanilla-ui` | `5130d9c` | Phase 0-4 audit verification fixes: retry override precedence, provider-switch model sync, `ROADMAP.md` sync (`218` passed) | Sub-Phase `5.1`: Electron shell, `safeStorage` IPC, backend lifecycle |
| 18 | 2026-11-28 | `task/queue-orchestrator-ws` -> `dev` | `777d1d3` | Sub-Phase `4.2`: `folders`, `jobs`, `assets`, `exports`, `system/validate-folders` routers, job-scoped `/ws/jobs` + `/ws/jobs/{job_id}`, and E2E integration suite (`217` passed); merged `-> dev` (`74549d0`) | Phase 5 (`task/electron-vanilla-ui`), Sub-Phase `5.1` |
| 17 | 2026-11-28 | `task/queue-orchestrator-ws` | `9019545` | Sub-Phase `4.1`: `pipeline_service.py`, `queue_service.py`, `compute_job_rollup()`, non-destructive copy, 3-fail/fatal breaker, Graceful/Force Stop, partial retry (`214` passed) | Sub-Phase `4.2`: `folders`, `jobs`, `assets`, `exports` routers & `/ws/jobs` integration tests |
| 16 | 2026-11-28 | `task/queue-orchestrator-ws` | `11a5d85` | Phase 0-3 audit fixes: startup `cleanup_stale_temp_dirs()`, `Job.cancelled_items` migration, ExifTool pipe/error guard, SVG error catch, `package.json` pytest config (`209` passed) | Sub-Phase `4.1`: QueueService, non-destructive pipeline, and circuit breaker |
| 15 | 2026-11-28 | `task/media-metadata-pipeline` -> `dev` | `534dffd` | Sub-Phase `3.3`: AI-first category resolver (`category_service.py`) & 6-platform `csv.writer` exporter (`csv_service.py`) (`206` passed); merged `-> dev` (`dcb0d22`) | Phase 4 (`task/queue-orchestrator-ws`) |
| 14 | 2026-11-28 | `task/media-metadata-pipeline` | `0b09e77` | Sub-Phase `3.2`: declarative `EMBED_PROFILES` ExifTool embedder, `-@` argfiles, `-stay_open` worker, pre-EXIF injection (`203` passed) | Sub-Phase `3.3`: AI-first category resolver & 6-platform CSV exporter |
| 13 | 2026-11-28 | `task/media-metadata-pipeline` | `7be3214` | Sub-Phase `3.1`: single-pass `1024px/q82` media prep, `resvg-py` SVG SSRF guard, `-dSAFER` Ghostscript, video frames, scoped temp cleanup (`192` passed) | Sub-Phase `3.2`: declarative ExifTool embedder (`exif_service.py`) |
| 12 | 2026-11-28 | `task/media-metadata-pipeline` | `7eac9f3` | Phase 0-2 audit fixes: cross-origin redirect header strip, `json_object` 400 heal, staging dir cleanup, legacy `embedding` import (`187` passed) | Sub-Phase `3.1`: single-pass media prep (`media_prep_service.py`) |
| 11 | 2026-11-28 | `task/ai-gateway-sanitizer` -> `dev` | `5be72be` | Sub-Phase `2.2`: stateless `ai_prompt.py`, `sanitizer.py` (JSON normalizer/salvage, `smart_clamp`, Vecteezy/trademark filters, reserved filenames) (`186` passed); merged `-> dev` (`5551590`) | Phase 3 (`task/media-metadata-pipeline`), Sub-Phase `3.1` |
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

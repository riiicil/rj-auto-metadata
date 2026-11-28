# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 Complete — Sub-Phases `5.1`-`5.4` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui` (branched from `dev` `74549d0`, awaiting owner merge approval)
- **Latest Commit**: *(this commit)* `test(frontend): add node --test suites for UI, bridge, and preload`
- **Working Tree**: Clean on Sub-Phase 5.4 commit
- **Build / Test State**: `tsc --noEmit` & Electron `build` exit 0; `node --test tests/frontend/*.test.mjs` (`16 passed`); `pytest` (`218 passed`); Ruff (`All checks passed`)

---

## 2. Active In-Flight Context

Phase `5` (`5.1`-`5.4`) is complete on `task/electron-vanilla-ui`:
- **`tests/frontend/_dom_shim.mjs` & `*.test.mjs`**: Added pure-Node offline test suites (`16` subtests across `4` test files) covering `validators.js`, `AppStore`, `ApiBridge`, `BridgeWsClient`, `CustomSelect`, `custom_controls.js`, `ItemDetailModal`, `AppRouter`, `Workspace`/`Results`/`Settings` page interactions, `preload.ts` / `main.ts` IPC channel parity & Electron security helpers (`resolveAppProtocolPath`, `isAllowedExternalUrl`, `isAllowedOpenPath`, `safeStorage`, `taskkill /T /F`), and static lint checks (zero native emojis, CSS `@layer` + zero nested comments + defined tokens, local fonts/assets, and zero hardcoded AI model IDs).
- **Important Dev/Packaging Note**: IDE shells injecting `ELECTRON_RUN_AS_NODE=1` cause Electron CLI to run in Node mode; Phase 6 `scripts/dev.ps1` / `app.ps1` should clear `ELECTRON_RUN_AS_NODE` before spawning Electron.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Merge & Branch on Owner Approval**: Merge `task/electron-vanilla-ui` into `dev` (`git merge --no-ff`) only after explicit owner confirmation, then branch `task/packaging-release-v4` from `dev`.
2. **Phase 6 (`Sub-Phases 6.1`-`6.2`)**: Build PyInstaller `--onedir` + `electron-builder` scripts (`scripts/{dev,app,build,check}.ps1`, `app.bat`), remove legacy v3 runtime files, generate `THIRD_PARTY_LICENSES.md`, sync `4.0.0` manifests, and run packaged verification.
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
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean; Phase 5 complete | Owner confirmation to `--no-ff` merge `-> dev`, then Phase 6 |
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

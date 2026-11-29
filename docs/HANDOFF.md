# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 In Progress — Sub-Phase `5.6` `[COMPLETE]` on `task/electron-vanilla-ui` (executing Addendum 4 UI/UX Studio Redesign `5.6`-`5.10`)
- **Active Branch**: `task/electron-vanilla-ui`
- **Latest Commit**: *(this commit)* `feat(api): add multi-source, CSV lock, thumbnail, and EXIF re-embed`
- **Working Tree**: Clean on Sub-Phase 5.6 commit
- **Build / Test State**: `pytest tests/backend/` (`122 passed`); Ruff clean; Electron `typecheck` & `build` exited `0`; `preload_contract.test.mjs` (`3 passed`)

---

## 2. Active In-Flight Context

Sub-Phase `5.6` implemented the full backend and Electron preload foundation for the Addendum 4 Studio redesign while maintaining 100% backward compatibility with Phase 1-4 APIs:
- **Multi-Source Discovery & Auto-Export Sync (`queue_service.py`, `pipeline_service.py`, `folders.py`, `schemas.py`, `models.py`, `database.py`)**: Added `Job.source_paths_json`, `Job.csv_export_state_json`, `AppSettingsSchema.auto_export_csv` + `csv_export_platforms` (6 canonical platforms), `discover_media_from_sources()`, `POST /api/folders/inspect-sources`, and `source_paths` support in `POST /api/jobs`.
- **CSV File-Lock Guard & Stale State (`csv_service.py`, `exports.py`, `jobs.py`, `main.py`)**: Added `check_csv_files_locked()` using OS write-handle + Windows `msvcrt.locking` probes before any write, returning HTTP `423` + `X-Error-Code: CSV_FILE_LOCKED` (exposed in CORS `expose_headers`) with `locked_files[]`. Editing any `JobItem` flags existing exported CSVs as `needs_reexport: true` without touching disk files until explicit export.
- **Cached Thumbnails & Optional EXIF Re-Embed (`thumbnail_service.py`, `folders.py`, `jobs.py`)**: Added SHA-256 disk-cached JPEG thumbnail service covering raster images, `.svg` (`resvg-py`), `.eps`/`.ai` (Ghostscript `-dSAFER`), and video frames (FFmpeg/OpenCV), served via `GET /api/assets/{item_id}/thumbnail` and allowlist-protected `GET /api/folders/thumbnail` (`403` outside allowlist). Added `re_embed_exif: bool` on `PATCH /api/assets/{item_id}` / `PATCH /api/jobs/{job_id}/items/{item_id}` and `POST /api/assets/{item_id}/re-embed`.
- **Electron Multi-Select & Drop Path Resolution (`electron/src/{main,preload}.ts`)**: Added `selectFiles()`, `selectFolders()`, and sandbox-safe `getPathForFile(file)` (`webUtils.getPathForFile`) plus `source_paths` allowlist extraction in `extractAllowedJobRoots()`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 5.7 (`feat(ui): upgrade RJ Suite shell, design tokens, autosave, and nav`)**: Upgrade `@layer` CSS tokens/layout (`--rc-border-subtle`, `#242728` controls + focus halo, `#ffffff` primary ink, `40px` titlebar + full-height controls, `48px` 4-route activity bar with `Ctrl+1`..`Ctrl+4` tooltips, consistent `46px` `.hud-footer`), fix `validators.js` (`EXPORT_PLATFORMS` parity with backend, `exif_ok`, terminal job statuses), add `settings_autosave.js`, `thumbnail_loader.js`, `dialog_modal.js`, and stub `pages/logs.js`.
2. **Sub-Phase 5.8**: Rebuild `workspace.js` + `workspace_preview_modal.js` (multi-source Dropzone, List/Grid, AI Engine in 360px Inspector with debounced autosave, exact `.hud-footer` state machine).
3. **Sub-Phase 5.9**: Rebuild `results.js` (`Gallery | CSV` bidirectional sync, keyword chips, EXIF re-embed, `423 CSV_FILE_LOCKED` modal), `logs.js`, and 2-tab `settings.js` (`Vision & Defaults` | `External Tools & Runtime`).
4. **Sub-Phase 5.10**: Update `tests/frontend/*.test.mjs`, sync `DESIGN.md`/`ARCHITECTURE.md`/`ROADMAP.md`, run `scripts/check.ps1` + `scripts/build.ps1 -Clean` + packaged CDP verification.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (Windows `msvcrt.locking` vs `read_bytes`)**: Windows byte-range locks via `msvcrt.locking` block even read access from other handles while held; unlock before reading target CSV files in tests.
- **Trap 2 (CSP & Thumbnail Fetching)**: Never pass `X-Bridge-Token` in `<img src="...?token=...">` query params; always fetch via `ApiBridge.fetchThumbnailBlob()` with the `X-Bridge-Token` header and render via cached `URL.createObjectURL(blob)` (revoking on LRU eviction).
- **Trap 3 (`EXPORT_PLATFORMS` Naming Mismatch in Pre-5.7 `validators.js`)**: Backend `csv_service.py` uses `adobe_stock`, `shutterstock`, `123rf`, `vecteezy`, `depositphotos`, `miricanvas` (`*_export.csv` / `miri_canvas_export.csv`). Fix `validators.js` in `5.7` before building synced selectors.
- **Trap 4 (`ELECTRON_RUN_AS_NODE` Shell Env)**: Always clear `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue` before launching Electron in PowerShell.
- **Trap 5 (Zero Emoji & Zero Hardcoded AI Models)**: Keep zero native emojis and zero real model slugs in all code, CSS, tests, and docs.

---

## 5. How to Run & Verify Locally

1. Run backend tests: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v`
2. Run Ruff linter: `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/`
3. Check & build Electron: `pnpm --filter @rj-auto-metadata/electron run typecheck && pnpm --filter @rj-auto-metadata/electron run build`
4. Run frontend tests: `node --test tests/frontend/*.test.mjs`
5. Verify `.gitignore` safety: `git ls-files -i -c --exclude-standard` (must return empty)

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 25 | 2026-11-29 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.6`: multi-source `inspect-sources` & jobs, `auto_export_csv`, `423 CSV_FILE_LOCKED`, stale CSV tracking, cached thumbnails, EXIF re-embed, Electron `selectFiles`/`selectFolders`/`getPathForFile` (`122` pytest passed) | Sub-Phase `5.7`: RJ Suite shell, tokens, 4-route nav, autosave & thumbnail loader |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | `befb773` | Sub-Phase `5.5` (former `6.1`): removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Addendum 4 UI/UX Redesign (`Sub-Phase 5.6`-`5.10`) |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean | Sub-Phase `5.5` packaging & dev scripts |
| 22 | 2026-11-28 | `task/electron-vanilla-ui` | `1120a8d` | Sub-Phase `5.3`: initial `Workspace`, `Results`, and `Settings` pages + live Electron/FastAPI CDP smoke verification | Sub-Phase `5.4`: Offline `node --test` frontend & preload suites |
| 21 | 2026-11-28 | `task/electron-vanilla-ui` | `607e5f0` | Sub-Phase `5.2`: Raycast dark shell (`index.html`, `@layer` CSS, bundled fonts), `CustomSelect`, controls, modal, `ApiBridge`, `BridgeWsClient`, `AppStore`, `AppRouter` | Sub-Phase `5.3`: Implement Workspace, Results, and Settings pages |

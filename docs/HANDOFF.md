# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 (`Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5 Studio UI`) — Sub-Phase `5.11` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui`
- **Latest Commit**: *(this commit)* `fix(backend): resolve ExifTool timeout, pipeline steps, and item API` (`39cefee` prior)
- **Working Tree**: Clean upon Sub-Phase `5.11` commit
- **Build / Test State**: `.\scripts\check.ps1` exited `0` (`[CHECK_OK]`: Electron `tsc`, `17` frontend `node --test`, `130` backend `pytest`, Ruff clean, git tracked-ignored clean)

---

## 2. Active In-Flight Context

Sub-Phase `5.11` (the first work package of Addendum 5 on `task/electron-vanilla-ui`) is complete and verified:
- **ExifTool `-stay_open` Timeout Fix & Profiles (`backend/app/services/exif_service.py`)**: Filtered standalone `"--"` lines in `ExifToolWorker.execute()` for stdin `-stay_open` mode (preventing ExifTool from interpreting `-execute<N>` as a filename and hanging for `30.0s`) while retaining `"--"` in one-shot `_run_exiftool_argfile()`. Expanded `EMBED_PROFILES` with `.tiff`/`.tif` (`xmp_iptc`) and explicit CSV-only skips for `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`.
- **Expanded Input Extensions & GIF Fallback (`backend/app/services/media_prep_service.py`, `queue_service.py`)**: Added `.tiff`/`.tif` to `IMAGE_EXTENSIONS` and `.mpg`/`.m2ts`/`.asf`/`.dv`/`.gif` to `VIDEO_EXTENSIONS`, implemented `_extract_gif_frames_pillow_sync` fallback inside `extract_video_frames()` when FFmpeg fails or is absent, and kept `requires_ffmpeg` false for `.gif`-only batches.
- **SQLite `platform_meta_json`, Real `size_bytes`, Granular `pipeline_step`, & Asset Deletion (`backend/app/{db,schemas,api,services}/`)**: Added `JobItem.platform_meta_json` + additive SQLite `ALTER TABLE` startup migration in `database.py`, exposed `size_bytes` (from `output_path` fallback `source_path`) and `platform_meta` on `JobItemOut` & `JobItemPatchRequest`, wired `on_step` in `queue_service.py:_process_item_id()` to emit `pipeline_step` (`prepare_media`, `ai_completion`, `sanitize`, `copy_output`, `embed_exif`) over `WS /ws/jobs` (cleared on retry/terminal), and added `DELETE /api/assets/{item_id}` + `POST /api/assets/bulk-delete` with active-job `409` guard, rollup recomputation, and CSV dirtying (files on disk preserved).

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 5.12 (`backend/app/services/csv_service.py`, `queue_service.py`, `api/exports.py`)**: Implement `resolve_csv_output_dir()` (`<Output Folder>/output_csv` default), align all 6 platform CSV schemas & `PLATFORM_SUPPORTED_EXTENSIONS` format filtering + zero-compatible CSV skip, and update `docs/references/` + CSV unit tests.
2. **Sub-Phases 5.13-5.16 (`frontend/`, `electron/`, `tests/`)**: Complete remaining Addendum 5 UI upgrades, test suite expansion, and packaged CDP verification per [`docs/ROADMAP.md`](ROADMAP.md).
3. **Git Boundary**: Keep work on `task/electron-vanilla-ui`; do NOT merge to `dev` or push to `origin` without explicit owner authorization.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (DPI Fractional Bounding Rects on Windows)**: `getBoundingClientRect().height` on scaled Windows displays can return `39.995px` for `40px` CSS height; compare with `Math.round(...)` in CDP checks.
- **Trap 2 (Temp Chrome Session Cleanup on Windows)**: Wait ~400ms after `taskkill /T /F` on Electron before removing temporary `electron-session-dev` folders so Chromium LevelDB handles release cleanly.
- **Trap 3 (Autosave Race Across Provider Switching)**: Flush current provider inputs (`api_keys_by_provider[prev]`, `custom_base_url`, `selected_model_by_provider[prev]`) before switching `activeProvider` and queuing autosave.
- **Trap 4 (`ELECTRON_RUN_AS_NODE` Shell Env)**: Always clear `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue` before launching Electron in PowerShell.
- **Trap 5 (ExifTool `-stay_open` Stdin `--` Directive)**: Never pass a standalone `"--"` line to `ExifToolWorker` `-stay_open` stdin before `-execute<N>`; keep `"--"` only in argfile subprocess runs.

---

## 5. How to Run & Verify Locally

1. Run unified verification gate: `.\scripts\check.ps1` (`[CHECK_OK]`: Electron `tsc`, `17` frontend tests, `130` pytest, Ruff, git ignored check)
2. Run backend tests only: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v`
3. Build full clean installer/portable/ZIP: `.\scripts\build.ps1 -Clean`
4. Launch Electron dev mode cleanly: `.\scripts\dev.ps1`

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 31 | 2026-11-29 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.11`: Fixed ExifTool `-stay_open` `--` timeout, expanded `.tiff`/`.tif`/`.mpg`/`.m2ts`/`.asf`/`.dv`/`.gif` (+ Pillow GIF fallback), added `JobItem.platform_meta_json` migration, `size_bytes`, granular `pipeline_step` WS events, and `DELETE` / `bulk-delete` asset APIs (`130` pytest + `check.ps1` `[CHECK_OK]`) | Sub-Phase `5.12`: 6-platform CSV schema alignment, format filters, and `output_csv` default |
| 30 | 2026-11-29 | `task/electron-vanilla-ui` | `39cefee` | RJ Suite 1:1 Parity Pass: fixed variable `@font-face` ranges (`100 900`), `36px` chrome, `36x36` rounded nav, `.hud-sidebar-scroll` + unclipped `.hud-section-box`, dark-glass switches/Inter steppers, single CSV Export CTA, `.rc-settings-panel` horizontal rows, verified via `check.ps1`, `build.ps1 -Clean`, and inspected CDP PNG screenshots | Sub-Phase `5.11`: Addendum 5 ExifTool timeout, expanded extensions & item API |
| 29 | 2026-11-29 | `task/electron-vanilla-ui` | `41e4339` | Sub-Phase `5.10`: Updated `tests/frontend/*.test.mjs` (`17 passed`), fixed `SettingsAutosave` `_waiters`, synced `DESIGN.md`/`ARCHITECTURE.md`, ran `scripts/check.ps1` (`[CHECK_OK]`) + `scripts/build.ps1 -Clean` & verified packaged `RJ Auto Metadata.exe` CDP (`0` errors) | Visual parity inspection vs `RJ_Curator` / `RJ_Auto_Clipper` |
| 28 | 2026-11-29 | `task/electron-vanilla-ui` | `26e1214` | Sub-Phase `5.9`: Rebuilt `results.js` (`Gallery \| CSV` sync, emerald toggles, `Needs Re-export`, `423` retry modal), `item_detail_modal.js` (chips + `Save & Re-embed EXIF`), `logs.js`, 2-tab `settings.js`, and cleaned legacy CSS (`0` CDP errors) | Sub-Phase `5.10`: Rewrite frontend tests, sync `DESIGN.md`/`ARCHITECTURE.md`, `check.ps1` + `build.ps1` & packaged CDP smoke |
| 27 | 2026-11-29 | `task/electron-vanilla-ui` | `63467ac` | Sub-Phase `5.8`: Rebuilt Workspace Studio (`workspace.js` multi-source staging, List/Grid thumbnails, AI Engine Inspector w/ autosave, `.hud-footer` state machine) + read-only `workspace_preview_modal.js` (`0` CDP errors) | Sub-Phase `5.9`: Results `Gallery \| CSV`, `Logs` polish, 2-tab `Settings` & legacy CSS cleanup |
| 26 | 2026-11-29 | `task/electron-vanilla-ui` | `09cb99a` | Sub-Phase `5.7`: RJ Suite `@layer` CSS (`40px` titlebar, `--rc-border-subtle`, focus halos, `#10b981` cards), 4-route activity bar + `Ctrl+1`..`Ctrl+4`, `SettingsAutosave`, `ThumbnailLoader`, `dialog_modal.js`, `validators.js` fixes (`0` CDP errors) | Sub-Phase `5.8`: Workspace Studio rebuild, AI Engine in Inspector & `.hud-footer` state machine |
| 25 | 2026-11-29 | `task/electron-vanilla-ui` | `767843f` | Sub-Phase `5.6`: multi-source `inspect-sources` & jobs, `auto_export_csv`, `423 CSV_FILE_LOCKED`, stale CSV tracking, cached thumbnails, EXIF re-embed, Electron `selectFiles`/`selectFolders`/`getPathForFile` (`122` pytest passed) | Sub-Phase `5.7`: RJ Suite shell, tokens, 4-route nav, autosave & thumbnail loader |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | `befb773` | Sub-Phase `5.5` (former `6.1`): removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Addendum 4 UI/UX Redesign (`Sub-Phase 5.6`-`5.10`) |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean | Sub-Phase `5.5` packaging & dev scripts |

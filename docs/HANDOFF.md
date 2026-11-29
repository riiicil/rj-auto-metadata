# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 (`Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5 Studio UI`) — Sub-Phase `5.12` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui`
- **Latest Commit**: *(this commit)* `feat(export): align 6-platform CSV schemas, filters, and output_csv` (`c4a9585` prior)
- **Working Tree**: Clean upon Sub-Phase `5.12` commit
- **Build / Test State**: `.\scripts\check.ps1` exited `0` (`[CHECK_OK]`: Electron `tsc`, `17` frontend `node --test`, `134` backend `pytest`, Ruff clean, git tracked-ignored clean)

---

## 2. Active In-Flight Context

Sub-Phase `5.12` (Addendum 5 CSV alignment & format filtering on `task/electron-vanilla-ui`) is complete and verified:
- **Default `output_csv/` Resolution (`backend/app/services/csv_service.py`, `queue_service.py`, `api/exports.py`)**: Added `resolve_csv_output_dir()` defaulting all auto-exports and `GET`/`POST /api/exports/{job_id}` paths to `<Output Folder>/output_csv` (avoiding double-nesting and preserving explicit custom overrides), updated `mark_job_csvs_dirty()` to scan both `<Output Folder>/output_csv` and `<Output Folder>`, and gated `move_processed_originals` on non-empty `csv_result.exported_files`.
- **6-Platform Schema Alignment & Per-Item `platform_meta` (`csv_service.py`, `schemas.py`)**: Removed `Id` from Vecteezy (exact 5 columns, `License` in `pro`/`free`/`editorial`), defaulted Shutterstock `Editorial`/`Mature content` to `"no"` and `illustration` to `"yes"` for vectors else `"no"`, wired Adobe `Releases`, 123RF per-item `country` fallback `"ID"`, Depositphotos `Nudity`/`Editorial` (`"no"` default), and MiriCanvas physical 6-col (`uniqueId=""`, `", "` keyword joining, `tier` `Premium`/`Standard`, `contentType` with `detect_miricanvas_content_type()`).
- **Per-Platform Format Filtering & Zero-Compatible Skip (`csv_service.py`, `api/exports.py`)**: Added `PLATFORM_SUPPORTED_EXTENSIONS` (including `.mp4` for Depositphotos) and `filter_items_for_platform()`; platforms with `0` compatible completed assets skip file creation (`skipped=True`, `row_count=0`, skipped in `check_csv_files_locked`), and `GET /api/exports/{job_id}` / `/api/exports/platforms` now expose `compatible_count`, `total_completed`, and `supported_extensions`. Also synced `docs/references/exiftool_format_matrix.md` for `5.11` extensions/worker rules and `docs/references/platform_csv_schemas.md` with canonical `platform_meta` keys.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 5.13 (`frontend/`, `electron/src/main.ts`, `tests/frontend/`)**: Upgrade `CustomSelect` (single-open registry + `.dropup`/`.align-right`), align sidebar SVGs in `index.html`, sync `validators.js` & `electron/src/main.ts` extensions/helpers (`PLATFORM_SUPPORTED_EXTENSIONS` matching `csv_service.py`, `ISO_3166_COUNTRIES`, `MIRICANVAS_CONTENT_TYPES`, `VECTEEZY_LICENSES`, `detectMiriCanvasContentType`, `normalizeStatusBadge`), extend `state.js` dual selection + 5-accordion defaults, and add Addendum 5 shared CSS classes.
2. **Sub-Phases 5.14-5.16 (`frontend/`, `tests/`, `scripts/`)**: Execute Workspace Studio/Inspector refinements (`5.14`), Results/Modal/Settings upgrades (`5.15`, using canonical `platform_meta` keys in [`docs/references/platform_csv_schemas.md`](references/platform_csv_schemas.md)), and Addendum 5 test + `build.ps1 -Clean` CDP verification (`5.16`).
3. **Git Boundary**: Keep work on `task/electron-vanilla-ui`; do NOT merge to `dev` or push to `origin` without explicit owner authorization.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (DPI Fractional Bounding Rects on Windows)**: `getBoundingClientRect().height` on scaled Windows displays can return `39.995px` for `40px` CSS height; compare with `Math.round(...)` in CDP checks.
- **Trap 2 (Temp Chrome Session Cleanup on Windows)**: Wait ~400ms after `taskkill /T /F` on Electron before removing temporary `electron-session-dev` folders so Chromium LevelDB handles release cleanly.
- **Trap 3 (Autosave Race Across Provider Switching)**: Flush current provider inputs (`api_keys_by_provider[prev]`, `custom_base_url`, `selected_model_by_provider[prev]`) before switching `activeProvider` and queuing autosave.
- **Trap 4 (`ELECTRON_RUN_AS_NODE` Shell Env)**: Always clear `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue` before launching Electron in PowerShell.
- **Trap 5 (ExifTool `-stay_open` Stdin `--` Directive)**: Never pass a standalone `"--"` line to `ExifToolWorker` `-stay_open` stdin before `-execute<N>`; keep `"--"` only in argfile subprocess runs.
- **Trap 6 (`platform_meta` Keys & `output_csv/` Paths)**: Use canonical keys from `docs/references/platform_csv_schemas.md` (`adobe_releases`, `shutterstock_editorial`, `shutterstock_mature`, `shutterstock_illustration`, `country_123rf`, `vecteezy_license`, `depositphotos_nudity`, `depositphotos_editorial`, `miricanvas_tier`, `miricanvas_content_type`), and let backend `resolve_csv_output_dir()` append `output_csv/` automatically unless the user explicitly sets a custom override directory.

---

## 5. How to Run & Verify Locally

1. Run unified verification gate: `.\scripts\check.ps1` (`[CHECK_OK]`: Electron `tsc`, `17` frontend tests, `134` pytest, Ruff, git ignored check)
2. Run backend tests only: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v`
3. Build full clean installer/portable/ZIP: `.\scripts\build.ps1 -Clean`
4. Launch Electron dev mode cleanly: `.\scripts\dev.ps1`

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 32 | 2026-11-29 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.12`: Added `resolve_csv_output_dir()` (`output_csv/` default), aligned all 6 platform CSV schemas & per-item `platform_meta` overrides, added `PLATFORM_SUPPORTED_EXTENSIONS` filtering + 0-compatible skip, updated reference specs (`134` pytest + `check.ps1` `[CHECK_OK]`) | Sub-Phase `5.13`: `CustomSelect`, shell icons, validators & state |
| 31 | 2026-11-29 | `task/electron-vanilla-ui` | `c4a9585` | Sub-Phase `5.11`: Fixed ExifTool `-stay_open` `--` timeout, expanded `.tiff`/`.tif`/`.mpg`/`.m2ts`/`.asf`/`.dv`/`.gif` (+ Pillow GIF fallback), added `JobItem.platform_meta_json` migration, `size_bytes`, granular `pipeline_step` WS events, and `DELETE` / `bulk-delete` asset APIs (`130` pytest + `check.ps1` `[CHECK_OK]`) | Sub-Phase `5.12`: 6-platform CSV schema alignment, format filters, and `output_csv` default |
| 30 | 2026-11-29 | `task/electron-vanilla-ui` | `39cefee` | RJ Suite 1:1 Parity Pass: fixed variable `@font-face` ranges (`100 900`), `36px` chrome, `36x36` rounded nav, `.hud-sidebar-scroll` + unclipped `.hud-section-box`, dark-glass switches/Inter steppers, single CSV Export CTA, `.rc-settings-panel` horizontal rows, verified via `check.ps1`, `build.ps1 -Clean`, and inspected CDP PNG screenshots | Sub-Phase `5.11`: Addendum 5 ExifTool timeout, expanded extensions & item API |
| 29 | 2026-11-29 | `task/electron-vanilla-ui` | `41e4339` | Sub-Phase `5.10`: Updated `tests/frontend/*.test.mjs` (`17 passed`), fixed `SettingsAutosave` `_waiters`, synced `DESIGN.md`/`ARCHITECTURE.md`, ran `scripts/check.ps1` (`[CHECK_OK]`) + `scripts/build.ps1 -Clean` & verified packaged `RJ Auto Metadata.exe` CDP (`0` errors) | Visual parity inspection vs `RJ_Curator` / `RJ_Auto_Clipper` |
| 28 | 2026-11-29 | `task/electron-vanilla-ui` | `26e1214` | Sub-Phase `5.9`: Rebuilt `results.js` (`Gallery \| CSV` sync, emerald toggles, `Needs Re-export`, `423` retry modal), `item_detail_modal.js` (chips + `Save & Re-embed EXIF`), `logs.js`, 2-tab `settings.js`, and cleaned legacy CSS (`0` CDP errors) | Sub-Phase `5.10`: Rewrite frontend tests, sync `DESIGN.md`/`ARCHITECTURE.md`, `check.ps1` + `build.ps1` & packaged CDP smoke |
| 27 | 2026-11-29 | `task/electron-vanilla-ui` | `63467ac` | Sub-Phase `5.8`: Rebuilt Workspace Studio (`workspace.js` multi-source staging, List/Grid thumbnails, AI Engine Inspector w/ autosave, `.hud-footer` state machine) + read-only `workspace_preview_modal.js` (`0` CDP errors) | Sub-Phase `5.9`: Results `Gallery \| CSV`, `Logs` polish, 2-tab `Settings` & legacy CSS cleanup |
| 26 | 2026-11-29 | `task/electron-vanilla-ui` | `09cb99a` | Sub-Phase `5.7`: RJ Suite `@layer` CSS (`40px` titlebar, `--rc-border-subtle`, focus halos, `#10b981` cards), 4-route activity bar + `Ctrl+1`..`Ctrl+4`, `SettingsAutosave`, `ThumbnailLoader`, `dialog_modal.js`, `validators.js` fixes (`0` CDP errors) | Sub-Phase `5.8`: Workspace Studio rebuild, AI Engine in Inspector & `.hud-footer` state machine |
| 25 | 2026-11-29 | `task/electron-vanilla-ui` | `767843f` | Sub-Phase `5.6`: multi-source `inspect-sources` & jobs, `auto_export_csv`, `423 CSV_FILE_LOCKED`, stale CSV tracking, cached thumbnails, EXIF re-embed, Electron `selectFiles`/`selectFolders`/`getPathForFile` (`122` pytest passed) | Sub-Phase `5.7`: RJ Suite shell, tokens, 4-route nav, autosave & thumbnail loader |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | `befb773` | Sub-Phase `5.5` (former `6.1`): removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Addendum 4 UI/UX Redesign (`Sub-Phase 5.6`-`5.10`) |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean | Sub-Phase `5.5` packaging & dev scripts |

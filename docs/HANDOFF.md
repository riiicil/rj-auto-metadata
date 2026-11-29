# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 (`Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5 Studio UI`) — Sub-Phase `5.15` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui`
- **Latest Commit**: *(this commit)* `feat(ui): upgrade Results Gallery/CSV, split Studio modal, and Settings` (`61caef7` prior)
- **Working Tree**: Clean upon Sub-Phase `5.15` commit
- **Build / Test State**: `.\scripts\check.ps1` exited `0` (`[CHECK_OK]`: Electron `tsc`, `21` frontend `node --test`, `134` backend `pytest`, Ruff clean, git tracked-ignored clean) + isolated Electron CDP smoke check `[CDP_SMOKE_515_OK]` (`0` errors)

---

## 2. Active In-Flight Context

Sub-Phase `5.15` (Results Gallery/CSV upgrades, split autosave Metadata Studio Modal & cleaned Settings on `task/electron-vanilla-ui`) is complete and verified:
- **API Bridge, Validators & Styles (`frontend/services/{api_bridge,validators}.js`, `frontend/styles/{components,pages}.css`)**: Added `deleteAsset`/`bulkDeleteAssets` bridge methods, `stripFileExtension`/`resolveDefaultCsvOutputDir`/`resolveItemPlatformMeta` helpers, `.platform-meta-group:has(.custom-select.is-open)` stacking context rule, `.platform-meta-three-col`, and `.csv-pill-btn`.
- **Split Scrollable Autosave Studio Modal (`frontend/components/item_detail_modal.js`)**: Rebuilt modal into `.modal-dialog--studio` / `.item-modal-grid--split` with fixed left preview pane (raw filepath removed below Open/Reveal) and independently scrollable `.item-modal-editor-pane`; simplified Title/Desc counters to `x/y chars`; added all 6 platform metadata control groups (Adobe Stock `Category`+`Releases`, Shutterstock `Category`+`Editorial`/`Mature content`/`Illustration`, searchable 249-country ISO 3166-1 alpha-2 `Country` for 123RF, Vecteezy `License`, Depositphotos `Nudity`/`Editorial`, MiriCanvas `Tier`/`Content Type`); replaced `Cancel`/`Save` with debounced autosave + flush on `X`/Escape/backdrop + `Saved` pill; renamed EXIF action button to `Re-embed EXIF (Optional)`.
- **Results Gallery & Filtered 6-Platform CSV (`frontend/pages/results.js`)**: Removed `#resFooterGoCsvBtn`, `#resFooterEditBtn`, and `#resRefreshBtn`; converted `Grid | List` toggle to icon buttons; replaced Gallery List `<table>` with horizontal `.rc-clip-card.is-list` cards; ported Curator dual `selectedItemIds`/`checkedItemIds` + `#resSelectionBar` (`Select All`/`Deselect All`, `Delete (N)` calling `deleteAsset`/`bulkDeleteAssets`, `Clear`, separate `Delete Job`); renamed `"Studio"` CSV header to `"Action"`; aligned all 6 platform CSV preview schemas (omitting MiriCanvas `uniqueId` in UI while exporting empty on disk, removing erroneous Depositphotos `Title`/`Categories` and 123RF `Title`); added `PLATFORM_SUPPORTED_EXTENSIONS` row filtering + `X / Y compatible` / `0 compatible` badges; defaulted CSV output display and API export to `<Output Folder>/output_csv` (keeping `Browse` as manual override).
- **Cleaned Settings (`frontend/pages/settings.js`)**: Removed `123RF Country Code` (`#setCountry123rfInput`) from `Vision & Defaults`.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 5.16 (`tests/`, `DESIGN.md`, `docs/`, `scripts/`)**: Expand Addendum 5 frontend and backend test suites (`ExifTool -stay_open` live/unit checks, `size_bytes`, `pipeline_step` badges, 6-platform CSV schemas & format filtering, `output_csv` default, `CustomSelect` single-open & `.dropup`, Workspace 5-accordion Inspector & Curator checkbox state machine, Results Gallery card-list & `Delete (N)`, split autosave Metadata Studio modal with 6-platform controls & ISO 3166-1 alpha-2 country picker), sync `DESIGN.md` & `docs/ARCHITECTURE.md` & `docs/ROADMAP.md`, run `scripts/check.ps1`, and rebuild/verify packaged `scripts/build.ps1 -Clean` via isolated CDP smoke test.
2. **Git Boundary**: Keep work on `task/electron-vanilla-ui`; do NOT merge to `dev` or push to `origin` without explicit owner authorization.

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

1. Run unified verification gate: `.\scripts\check.ps1` (`[CHECK_OK]`: Electron `tsc`, `21` frontend tests, `134` pytest, Ruff, git ignored check)
2. Run backend tests only: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v`
3. Build full clean installer/portable/ZIP: `.\scripts\build.ps1 -Clean`
4. Launch Electron dev mode cleanly: `.\scripts\dev.ps1`

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 35 | 2026-11-29 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.15`: Upgraded Results Gallery (removed `CSV & Export`/`Edit Item`/`Refresh`, icon-only `Grid \| List`, horizontal `.rc-clip-card.is-list` cards, dual selection + `Delete (N)` vs `Delete Job`), filtered 6-platform CSV preview (`Action` header, `output_csv` default), split scrollable autosave Metadata Studio modal (6-platform controls + searchable 249-country 123RF picker, `Re-embed EXIF (Optional)`, zero raw filepath, `x/y chars`), and removed `123RF Country Code` from Settings (`21` frontend tests + `check.ps1` `[CHECK_OK]` + CDP `[CDP_SMOKE_515_OK]`) | Sub-Phase `5.16`: Expand Addendum 5 suites, sync docs, and verify rebuilt `dist/` build |
| 34 | 2026-11-29 | `task/electron-vanilla-ui` | `61caef7` | Sub-Phase `5.14`: Refined Workspace Studio (removed progress strip & recursive switch, Curator toolbar + flush-right `+ Add` popover + dual checkbox selection, pixel-space `.row-border-glow`, live `pipeline_step` badges, and 5-accordion Inspector with `Output Setting`, 2-col `AI Engine` + `.rj-btn-link` + spinning refresh, and `CSV Settings` w/ `output_csv` hint & mixed-format notice; `20` frontend tests + `check.ps1` `[CHECK_OK]` + CDP `[CDP_SMOKE_OK]`) | Sub-Phase `5.15`: Results Gallery/CSV, split autosave Studio modal & Settings |
| 33 | 2026-11-29 | `task/electron-vanilla-ui` | `36b179f` | Sub-Phase `5.13`: Upgraded `CustomSelect` (single-open registry + modal/viewport `.is-dropup`/`.is-align-right`), aligned `index.html`/`icons.js` SVGs, synced 21 `MEDIA_EXTENSIONS`/`PLATFORM_SUPPORTED_EXTENSIONS`/249 `ISO_3166_COUNTRIES`/step badges in `validators.js` & `main.ts`, added dual-selection & 5-accordion state in `state.js`, added Addendum 5 CSS (`19` frontend tests + `check.ps1` `[CHECK_OK]`) | Sub-Phase `5.14`: Workspace toolbar, Curator checkboxes, glow & 5-accordion Inspector |
| 32 | 2026-11-29 | `task/electron-vanilla-ui` | `d550a91` | Sub-Phase `5.12`: Added `resolve_csv_output_dir()` (`output_csv/` default), aligned all 6 platform CSV schemas & per-item `platform_meta` overrides, added `PLATFORM_SUPPORTED_EXTENSIONS` filtering + 0-compatible skip, updated reference specs (`134` pytest + `check.ps1` `[CHECK_OK]`) | Sub-Phase `5.13`: `CustomSelect`, shell icons, validators & state |
| 31 | 2026-11-29 | `task/electron-vanilla-ui` | `c4a9585` | Sub-Phase `5.11`: Fixed ExifTool `-stay_open` `--` timeout, expanded `.tiff`/`.tif`/`.mpg`/`.m2ts`/`.asf`/`.dv`/`.gif` (+ Pillow GIF fallback), added `JobItem.platform_meta_json` migration, `size_bytes`, granular `pipeline_step` WS events, and `DELETE` / `bulk-delete` asset APIs (`130` pytest + `check.ps1` `[CHECK_OK]`) | Sub-Phase `5.12`: 6-platform CSV schema alignment, format filters, and `output_csv` default |
| 30 | 2026-11-29 | `task/electron-vanilla-ui` | `39cefee` | RJ Suite 1:1 Parity Pass: fixed variable `@font-face` ranges (`100 900`), `36px` chrome, `36x36` rounded nav, `.hud-sidebar-scroll` + unclipped `.hud-section-box`, dark-glass switches/Inter steppers, single CSV Export CTA, `.rc-settings-panel` horizontal rows, verified via `check.ps1`, `build.ps1 -Clean`, and inspected CDP PNG screenshots | Sub-Phase `5.11`: Addendum 5 ExifTool timeout, expanded extensions & item API |
| 29 | 2026-11-29 | `task/electron-vanilla-ui` | `41e4339` | Sub-Phase `5.10`: Updated `tests/frontend/*.test.mjs` (`17 passed`), fixed `SettingsAutosave` `_waiters`, synced `DESIGN.md`/`ARCHITECTURE.md`, ran `scripts/check.ps1` (`[CHECK_OK]`) + `scripts/build.ps1 -Clean` & verified packaged `RJ Auto Metadata.exe` CDP (`0` errors) | Visual parity inspection vs `RJ_Curator` / `RJ_Auto_Clipper` |
| 28 | 2026-11-29 | `task/electron-vanilla-ui` | `26e1214` | Sub-Phase `5.9`: Rebuilt `results.js` (`Gallery \| CSV` sync, emerald toggles, `Needs Re-export`, `423` retry modal), `item_detail_modal.js` (chips + `Save & Re-embed EXIF`), `logs.js`, 2-tab `settings.js`, and cleaned legacy CSS (`0` CDP errors) | Sub-Phase `5.10`: Rewrite frontend tests, sync `DESIGN.md`/`ARCHITECTURE.md`, `check.ps1` + `build.ps1` & packaged CDP smoke |
| 27 | 2026-11-29 | `task/electron-vanilla-ui` | `63467ac` | Sub-Phase `5.8`: Rebuilt Workspace Studio (`workspace.js` multi-source staging, List/Grid thumbnails, AI Engine Inspector w/ autosave, `.hud-footer` state machine) + read-only `workspace_preview_modal.js` (`0` CDP errors) | Sub-Phase `5.9`: Results `Gallery \| CSV`, `Logs` polish, 2-tab `Settings` & legacy CSS cleanup |
| 26 | 2026-11-29 | `task/electron-vanilla-ui` | `09cb99a` | Sub-Phase `5.7`: RJ Suite `@layer` CSS (`40px` titlebar, `--rc-border-subtle`, focus halos, `#10b981` cards), 4-route activity bar + `Ctrl+1`..`Ctrl+4`, `SettingsAutosave`, `ThumbnailLoader`, `dialog_modal.js`, `validators.js` fixes (`0` CDP errors) | Sub-Phase `5.8`: Workspace Studio rebuild, AI Engine in Inspector & `.hud-footer` state machine |
| 25 | 2026-11-29 | `task/electron-vanilla-ui` | `767843f` | Sub-Phase `5.6`: multi-source `inspect-sources` & jobs, `auto_export_csv`, `423 CSV_FILE_LOCKED`, stale CSV tracking, cached thumbnails, EXIF re-embed, Electron `selectFiles`/`selectFolders`/`getPathForFile` (`122` pytest passed) | Sub-Phase `5.7`: RJ Suite shell, tokens, 4-route nav, autosave & thumbnail loader |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | `befb773` | Sub-Phase `5.5` (former `6.1`): removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Addendum 4 UI/UX Redesign (`Sub-Phase 5.6`-`5.10`) |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean | Sub-Phase `5.5` packaging & dev scripts |

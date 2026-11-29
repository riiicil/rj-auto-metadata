# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 In Progress — Sub-Phase `5.9` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui`
- **Latest Commit**: *(this commit)* `feat(ui): rebuild Results Gallery/CSV, Logs page, and 2-tab Settings`
- **Working Tree**: Clean on Sub-Phase 5.9 commit
- **Build / Test State**: `node --check` passed on `19` frontend JS files; live Electron + FastAPI CDP smoke launch verified rebuilt Results (`Gallery | CSV`), Metadata Studio modal, live Logs, and 2-tab Settings (`0` console/CSP/runtime errors)

---

## 2. Active In-Flight Context

Sub-Phase `5.9` completed the UI rebuild for `item_detail_modal.js`, `results.js`, `logs.js`, and 2-tab `settings.js`, and removed temporary legacy CSS classes from `pages.css`:
- **Metadata Studio Modal (`frontend/components/item_detail_modal.js`)**: Renders cached `560px` `ThumbnailLoader` preview, dual-mode keyword chips editor (`Chips` w/ `Enter`/comma/`Backspace` + `Raw CSV` synced view), Adobe/Shutterstock `CustomSelect` pickers, `Save`, and `Save & Re-embed EXIF` (disabled cleanly when active job is executing or `output_path` is absent).
- **Results Gallery & CSV Studio (`frontend/pages/results.js`)**: Centered `Gallery | CSV` topbar + `.studio-toolbar--wrap`; `Gallery` supports `Grid | List`, cached thumbnails, multi-select, and `focusItemId` highlight; `CSV` renders platform-tailored editable inline `.csv-cell-input` tables bidirectionally synced via SQLite `patchAsset` + right-side emerald `#10b981` `.platform-toggle-card` toggles synced with Workspace via `SettingsAutosave`, `Needs Re-export` dirty CSV badges, and `openCsvLockModal` + `Retry Export` on HTTP `423 CSV_FILE_LOCKED`.
- **Logs & 2-Tab Settings (`frontend/pages/{logs,settings}.js`)**: Polished `#/logs` with render signature deduplication, direct `Open Logs Folder`, and routing to Settings Tab 2; rebuilt `#/settings` into 2 centered tabs (`Vision & Defaults` autosave + `Import Legacy Config` using `{ source_path, overwrite: true }`, and `External Tools & Runtime` `.rc-dep-table` with download polling + `Open Logs Folder`), zero AI Engine cards and zero manual Save buttons.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 5.10 (`test(ui): update test suites and verify rebuilt dev and dist builds`)**: Update `tests/frontend/{_dom_shim,preload_contract,state_and_bridge,pages_and_controls,ui_contracts_and_lint}.test.mjs` covering all Addendum 4 behaviors, sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`, run `.\scripts\check.ps1`, run `.\scripts\build.ps1 -Clean`, verify packaged `dist\win-unpacked\RJ Auto Metadata.exe` via CDP smoke check, clean temporary scratch smoke files, and commit.

---

## 4. Critical Gotchas & Architectural Traps

- **Trap 1 (DPI Fractional Bounding Rects on Windows)**: `getBoundingClientRect().height` on scaled Windows displays can return `39.995px` for `40px` CSS height; compare with `Math.round(...)` in CDP checks.
- **Trap 2 (Temp Chrome Session Cleanup on Windows)**: Wait ~400ms after `taskkill /T /F` on Electron before removing temporary `electron-session-dev` folders so Chromium LevelDB handles release cleanly.
- **Trap 3 (Autosave Race Across Provider Switching)**: Flush current provider inputs (`api_keys_by_provider[prev]`, `custom_base_url`, `selected_model_by_provider[prev]`) before switching `activeProvider` and queuing autosave.
- **Trap 4 (`ELECTRON_RUN_AS_NODE` Shell Env)**: Always clear `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue` before launching Electron in PowerShell.

---

## 5. How to Run & Verify Locally

1. Run backend tests: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v`
2. Run Ruff linter: `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/`
3. Check & build Electron: `pnpm --filter @rj-auto-metadata/electron run typecheck && pnpm --filter @rj-auto-metadata/electron run build`
4. Run frontend syntax checks: `node --check frontend/app.js` (across all `frontend/**/*.js`)
5. Run frontend test suites: `node --test tests/frontend/*.test.mjs` *(being synced in Sub-Phase `5.10`)*

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 28 | 2026-11-29 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.9`: Rebuilt `results.js` (`Gallery \| CSV` sync, emerald toggles, `Needs Re-export`, `423` retry modal), `item_detail_modal.js` (chips + `Save & Re-embed EXIF`), `logs.js`, 2-tab `settings.js`, and cleaned legacy CSS (`0` CDP errors) | Sub-Phase `5.10`: Rewrite frontend tests, sync `DESIGN.md`/`ARCHITECTURE.md`, `check.ps1` + `build.ps1` & packaged CDP smoke |
| 27 | 2026-11-29 | `task/electron-vanilla-ui` | `63467ac` | Sub-Phase `5.8`: Rebuilt Workspace Studio (`workspace.js` multi-source staging, List/Grid thumbnails, AI Engine Inspector w/ autosave, `.hud-footer` state machine) + read-only `workspace_preview_modal.js` (`0` CDP errors) | Sub-Phase `5.9`: Results `Gallery \| CSV`, `Logs` polish, 2-tab `Settings` & legacy CSS cleanup |
| 26 | 2026-11-29 | `task/electron-vanilla-ui` | `09cb99a` | Sub-Phase `5.7`: RJ Suite `@layer` CSS (`40px` titlebar, `--rc-border-subtle`, focus halos, `#10b981` cards), 4-route activity bar + `Ctrl+1`..`Ctrl+4`, `SettingsAutosave`, `ThumbnailLoader`, `dialog_modal.js`, `validators.js` fixes (`0` CDP errors) | Sub-Phase `5.8`: Workspace Studio rebuild, AI Engine in Inspector & `.hud-footer` state machine |
| 25 | 2026-11-29 | `task/electron-vanilla-ui` | `767843f` | Sub-Phase `5.6`: multi-source `inspect-sources` & jobs, `auto_export_csv`, `423 CSV_FILE_LOCKED`, stale CSV tracking, cached thumbnails, EXIF re-embed, Electron `selectFiles`/`selectFolders`/`getPathForFile` (`122` pytest passed) | Sub-Phase `5.7`: RJ Suite shell, tokens, 4-route nav, autosave & thumbnail loader |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | `befb773` | Sub-Phase `5.5` (former `6.1`): removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Addendum 4 UI/UX Redesign (`Sub-Phase 5.6`-`5.10`) |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean | Sub-Phase `5.5` packaging & dev scripts |

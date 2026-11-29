# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 In Progress — Sub-Phase `5.7` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui`
- **Latest Commit**: *(this commit)* `feat(ui): upgrade RJ Suite shell, design tokens, autosave, and nav`
- **Working Tree**: Clean on Sub-Phase 5.7 commit
- **Build / Test State**: `node --check` passed on `18` frontend JS files; live Electron + FastAPI CDP smoke launch verified 4-route shell (`0` console/CSP errors); CSS tokens & zero-emoji lint verified clean

---

## 2. Active In-Flight Context

Sub-Phase `5.7` upgraded the desktop shell, `@layer` design system, and shared frontend infrastructure to 100% RJ Suite (`RJ_Curator` & `RJ_Auto_Clipper`) parity:
- **CSS Architecture & Chrome (`frontend/styles/*.css`, `index.html`)**: Applied `--rc-border-subtle: rgba(255, 255, 255, 0.06)`, `#242728` interactive borders with `0 0 0 3px rgba(7, 145, 131, 0.22)` focus halo, `#ffffff` primary ink, `Inter` `"calt" 1, "kern" 1, "liga" 1, "ss03" 1`, `.tabular-nums`, `40px` titlebar with monochrome `(v4.0.0)` + left breadcrumb + flush `40px` window controls, `48px` 4-route activity bar (`Workspace #/` `Ctrl+1`, `Results #/results` `Ctrl+2`, `Logs #/logs` `Ctrl+3`, bottom `Settings #/settings` `Ctrl+4`) with `2px` active indicator bar + CSS tooltips, and consistent `46px` `.hud-footer` across routes. Added `.rj-checkbox`, `.hud-section-box`, `.hud-queue-row` + `.row-border-glow`, `.rc-dep-table`, emerald `#10b981` `.platform-toggle-card`, and `.kw-chips-wrap`.
- **Shared Services & Fixes (`frontend/services/`, `frontend/components/`, `state.js`, `router.js`, `app.js`, `pages/logs.js`)**: Created `SettingsAutosave` (`settings_autosave.js` with `500ms` debounce + automatic `flush()` on route change), `ThumbnailLoader` (`thumbnail_loader.js` with authenticated blob LRU cache), and `dialog_modal.js` (`openConfirmDialog`, `openCsvLockModal`). Fixed `EXPORT_PLATFORMS` in `validators.js` to match `csv_service.py` (`*_export.csv` / `miri_canvas_export.csv`), `isTerminalJobStatus()`, and `exif_ok` status badges.

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 5.8 (`feat(ui): rebuild Workspace studio, AI inspector, and footer state`)**: Create read-only `frontend/components/workspace_preview_modal.js` (`Show in Gallery` enabled strictly for `completed`) and rebuild `frontend/pages/workspace.js` (multi-source Dropzone + toolbar, List/Grid toggle, single-click multi-select vs double-click preview modal, zero logs in Workspace, `360px` collapsible autosave Inspector with AI Engine moved from Settings + Output & Auto-Export CSV + Pipeline + Prompt bounds, and exact `.hud-footer` state machine `Start` / `Stop` / `Stopping... + Force Stop` / `Clear + Reset`).
2. **Sub-Phase 5.9 (`feat(ui): rebuild Results Gallery/CSV, Logs page, and 2-tab Settings`)**: Upgrade `item_detail_modal.js` (keyword chips + raw toggle + `Save & Re-embed EXIF`), rebuild `results.js` (`Gallery | CSV` bidirectional SQLite sync, emerald platform toggles synced with Workspace, `Needs Re-export` badge, `423 CSV_FILE_LOCKED` warning modal), polish `logs.js`, and rebuild 2-tab `settings.js` (`Vision & Defaults` | `External Tools & Runtime` + `Open Logs Folder`).
3. **Sub-Phase 5.10 (`test(ui): update test suites and verify rebuilt dev and dist builds`)**: Update `tests/frontend/*.test.mjs`, sync `DESIGN.md`/`ARCHITECTURE.md`/`ROADMAP.md`, run `scripts/check.ps1` + `scripts/build.ps1 -Clean` + packaged CDP smoke check.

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
5. Run frontend test suites: `node --test tests/frontend/*.test.mjs` *(re-synced in Sub-Phase `5.10` after `5.8`-`5.9` page rebuilds)*

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 26 | 2026-11-29 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.7`: RJ Suite `@layer` CSS (`40px` titlebar, `--rc-border-subtle`, focus halos, `#10b981` cards), 4-route activity bar + `Ctrl+1`..`Ctrl+4`, `SettingsAutosave`, `ThumbnailLoader`, `dialog_modal.js`, `validators.js` fixes (`0` CDP errors) | Sub-Phase `5.8`: Workspace Studio rebuild, AI Engine in Inspector & `.hud-footer` state machine |
| 25 | 2026-11-29 | `task/electron-vanilla-ui` | `767843f` | Sub-Phase `5.6`: multi-source `inspect-sources` & jobs, `auto_export_csv`, `423 CSV_FILE_LOCKED`, stale CSV tracking, cached thumbnails, EXIF re-embed, Electron `selectFiles`/`selectFolders`/`getPathForFile` (`122` pytest passed) | Sub-Phase `5.7`: RJ Suite shell, tokens, 4-route nav, autosave & thumbnail loader |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | `befb773` | Sub-Phase `5.5` (former `6.1`): removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Addendum 4 UI/UX Redesign (`Sub-Phase 5.6`-`5.10`) |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean | Sub-Phase `5.5` packaging & dev scripts |

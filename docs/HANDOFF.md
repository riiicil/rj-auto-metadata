# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase 5 In Progress — Sub-Phase `5.8` `[COMPLETE]` on `task/electron-vanilla-ui`
- **Active Branch**: `task/electron-vanilla-ui`
- **Latest Commit**: *(this commit)* `feat(ui): rebuild Workspace studio, AI inspector, and footer state`
- **Working Tree**: Clean on Sub-Phase 5.8 commit
- **Build / Test State**: `node --check` passed on `19` frontend JS files; live Electron + FastAPI CDP smoke launch verified rebuilt Workspace Studio (`0` console/CSP/runtime errors)

---

## 2. Active In-Flight Context

Sub-Phase `5.8` created `frontend/components/workspace_preview_modal.js` and rebuilt `frontend/pages/workspace.js` as a dedicated RJ Suite staging, AI Engine configuration, and live execution studio:
- **Multi-Source Staging & Queue (`workspace.js`, `workspace_preview_modal.js`)**: Unified empty-state Dropzone supporting drag-and-drop via `webUtils.getPathForFile`, `Add Files`, and `Add Folder` (`POST /api/folders/inspect-sources`), inline List/Grid switcher (`ThumbnailLoader` `blob:app://rjam/` cached thumbnails), in-place single-click/`Ctrl`/`Shift` multi-select + remove (`Del`) without breaking `dblclick`, and read-only `WorkspacePreviewModal` (`Show in Gallery` enabled strictly for `completed` items, routing to `#/results` with `results.focusItemId`). Zero logs drawer in Workspace (`Logs` lives exclusively in `#/logs`).
- **`360px` Global AI & Job Inspector (`workspace.js`)**: Moved complete AI Engine setup from Settings (Provider `CustomSelect`, Custom Base URL SSRF-validated, masked/revealable API Keys, Model filter + `Show all` toggle + `Verify Keys` & `Fetch Models`, preserving per-provider URLs/keys/models when switching providers), Output Folder + `Auto-Export CSV` toggle + summary badge (`Configure Platforms ->`), Pipeline (`Workers`, `Retry`, `Compression`, `Frame Count`, `Preserve Originals` warning), and Prompt & Metadata Bounds (`Keywords Min-Max`, `Title Min-Max`, `Desc Min-Max`, `Inject`, `Custom Rules`), all wired through `SettingsAutosave`.
- **Unified `.hud-footer` State Machine**: Transitions cleanly across `Idle` (`Start`), `Running` (`Stop` + SVG `.row-border-glow` on active rows), `Stopping` (`Stopping...` + `Force Stop`), and `Post-Run` (`Clear` staged queue without deleting SQLite jobs + `Reset` returning staged items to `ready`).

---

## 3. Actionable Next Steps for Incoming Agent

1. **Sub-Phase 5.9 (`feat(ui): rebuild Results Gallery/CSV, Logs page, and 2-tab Settings`)**: Upgrade `item_detail_modal.js` (keyword chips + raw toggle + `Save & Re-embed EXIF`), rebuild `results.js` (`Gallery | CSV` bidirectional SQLite sync, emerald platform toggle cards synced with Workspace, `Needs Re-export` badge, `423 CSV_FILE_LOCKED` modal), polish `logs.js`, and rebuild 2-tab `settings.js` (`Vision & Defaults` | `External Tools & Runtime` + `Open Logs Folder`).
2. **Sub-Phase 5.10 (`test(ui): update test suites and verify rebuilt dev and dist builds`)**: Update `tests/frontend/*.test.mjs`, sync `DESIGN.md`/`ARCHITECTURE.md`/`ROADMAP.md`, run `scripts/check.ps1` + `scripts/build.ps1 -Clean` + packaged CDP smoke check.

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
| 27 | 2026-11-29 | `task/electron-vanilla-ui` | *(this commit)* | Sub-Phase `5.8`: Rebuilt Workspace Studio (`workspace.js` multi-source staging, List/Grid thumbnails, AI Engine Inspector w/ autosave, `.hud-footer` state machine) + read-only `workspace_preview_modal.js` (`0` CDP errors) | Sub-Phase `5.9`: Results `Gallery \| CSV`, `Logs` polish, 2-tab `Settings` & legacy CSS cleanup |
| 26 | 2026-11-29 | `task/electron-vanilla-ui` | `09cb99a` | Sub-Phase `5.7`: RJ Suite `@layer` CSS (`40px` titlebar, `--rc-border-subtle`, focus halos, `#10b981` cards), 4-route activity bar + `Ctrl+1`..`Ctrl+4`, `SettingsAutosave`, `ThumbnailLoader`, `dialog_modal.js`, `validators.js` fixes (`0` CDP errors) | Sub-Phase `5.8`: Workspace Studio rebuild, AI Engine in Inspector & `.hud-footer` state machine |
| 25 | 2026-11-29 | `task/electron-vanilla-ui` | `767843f` | Sub-Phase `5.6`: multi-source `inspect-sources` & jobs, `auto_export_csv`, `423 CSV_FILE_LOCKED`, stale CSV tracking, cached thumbnails, EXIF re-embed, Electron `selectFiles`/`selectFolders`/`getPathForFile` (`122` pytest passed) | Sub-Phase `5.7`: RJ Suite shell, tokens, 4-route nav, autosave & thumbnail loader |
| 24 | 2026-11-28 | `task/electron-vanilla-ui` | `befb773` | Sub-Phase `5.5` (former `6.1`): removed legacy `src/`/`main.py`/`tests/api/`, added `scripts/{dev,app,check,build}.ps1` & `THIRD_PARTY_LICENSES.md`, built PyInstaller + `electron-builder` installer/portable/ZIP & verified packaged CDP boot (`0` errors) | Addendum 4 UI/UX Redesign (`Sub-Phase 5.6`-`5.10`) |
| 23 | 2026-11-28 | `task/electron-vanilla-ui` | `d21ad7f` | Sub-Phase `5.4`: offline `node --test` suites (`16 passed`), Electron `tsc`/build clean, `pytest` (`218 passed`), Ruff clean | Sub-Phase `5.5` packaging & dev scripts |

# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-29*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 5 In Progress — Sub-Phase 5.8 Complete (Workspace Studio, AI Engine Inspector & Footer State Machine)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell, Zero-Build Vanilla ESM & Addendum 4 Studio UI**: `[IN_PROGRESS]` (`5.1`-`5.8` `[COMPLETE]`, `5.9`-`5.10` `[PLANNED]`)
- **Phase TBD — Packaging Polish & v4.0.0 Release Readiness**: `[DEFERRED]` (deferred until Phase 5 UI/UX redesign settles)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Active | Phase 5: Electron Shell, Packaging Pipeline (`5.5`), and Addendum 4 Studio UI/UX Redesign (`5.6`-`5.10`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; legacy `src/` & characterization baselines removed in `5.5` | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-{28,29}.md` | Full English zero-emoji governance suite + formal ADRs + Addendum 4 Studio specs (`5.10` sync) | `[IN_PROGRESS]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP pipeline verified in `5.5` (re-verified in `5.10`) | Unified v4 dev/app launchers, offline verifier, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | Complete Phase 1-4 core + Sub-Phase `5.6` Studio extensions: additive `Job.source_paths_json` & `Job.csv_export_state_json`, `auto_export_csv` & synced `csv_export_platforms` in `AppSettingsSchema`, `POST /api/folders/inspect-sources`, allowlisted `GET /api/folders/thumbnail`, `GET /api/assets/{item_id}/thumbnail` (`thumbnail_service.py`), OS CSV lock pre-check (`423 CSV_FILE_LOCKED` + CORS `X-Error-Code`), stale `needs_reexport` tracking, and optional EXIF re-embed (`re_embed_exif` / `POST /api/assets/{item_id}/re-embed`) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + multi-source + thumbnails + CSV lock + EXIF re-embed | `[COMPLETE]` |
| **Electron Shell (`electron/`)** | `electron/src/{main,preload}.ts` hardened (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `app://rjam/`, `taskkill /T /F`) + Sub-Phase `5.6` `selectFiles()`, `selectFolders()`, `getPathForFile(file)` (`webUtils.getPathForFile`), and `source_paths` root allowlisting | Hardened Electron shell supporting multi-select dialogs & sandbox-safe drag-and-drop paths | `[COMPLETE]` |
| **Vanilla ESM UI (`frontend/`)** | Sub-Phase `5.8` complete: RJ Suite `@layer` CSS (`40px` titlebar, `--rc-border-subtle`, focus halos, `#10b981` emerald cards), 4-route activity bar (`Ctrl+1`..`Ctrl+4`), `SettingsAutosave`, `ThumbnailLoader`, `dialog_modal.js`, `workspace_preview_modal.js`, rebuilt Workspace Studio (`pages/workspace.js` with Dropzone, List/Grid thumbnails, multi-select vs double-click preview, `360px` AI Engine/Pipeline Inspector, exact `.hud-footer` state machine); `5.9` (`Results`, `Logs`, `Settings`) next | RJ Suite 4-route Raycast Dark Precision UI (`Workspace`, `Results`, `Logs`, `Settings`) with 100% autosave | `[IN_PROGRESS]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (MIT), `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `THIRD_PARTY_LICENSES.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md`, `references/`, `agent-logs/2026-11-{28,29}.md`.
- **Backend (`backend/`)**: `run.py`, `pyproject.toml`, `app/{main.py,core/*,data/tools_manifest.json,db/{models,database}.py,schemas/schemas.py,api/{health,settings,providers,system,folders,jobs,exports}.py,services/{dependency_service,provider_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,pipeline_service,queue_service}.py}`.
- **Desktop Shell & UI (`electron/`, `frontend/`)**: `electron/src/{main,preload}.ts`, `resources/icons/`, `frontend/`.
- **Test Suites & Scripts (`tests/`, `scripts/`)**: `tests/backend/{conftest.py,unit/*,integration/{test_phase4_api_and_ws,test_phase5_studio_api}.py}`, `tests/frontend/*`, `scripts/{dev,app,check,build}.ps1`, `scripts/app.bat`, `scripts/generate_licenses.py`.

---

## 5. What Does NOT Exist Yet

- Sub-Phase `5.9`: Rebuilt `Results` (`Gallery | CSV` bidirectional sync, keyword chips, EXIF re-embed, `423` lock popup), `Logs` full polish (`pages/logs.js`), and 2-tab `Settings` (`pages/settings.js`).
- Sub-Phase `5.10`: Updated `tests/frontend/*.test.mjs`, `DESIGN.md`/`ARCHITECTURE.md` sync, and rebuilt `dist/` CDP smoke check.
- `Phase TBD`: `4.0.0` release manifest sync and `README`/`CHANGELOG`/`CONTRIBUTING` refresh.

---

## 6. Testing & Build Verification Status

- **Sub-Phase 5.5 (`befb773`)**: `scripts/check.ps1` (`[CHECK_OK]`), `scripts/build.ps1 -Clean` (NSIS/Portable/ZIP), and packaged CDP smoke test passed cleanly (`0` console/CSP errors).
- **Sub-Phase 5.6 (`767843f`)**: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v` (`122 passed`); Ruff clean; Electron `typecheck` & `build` exited `0`.
- **Sub-Phase 5.7 (`09cb99a`)**: `node --check` passed on `18` frontend JS files; live Electron CDP smoke test verified 4-route shell (`0` errors).
- **Sub-Phase 5.8 *(this commit)***:
  - `node --check` passed on all `19` `.js` modules under `frontend/`.
  - Live Electron + FastAPI CDP smoke test verified Dropzone multi-source `inspect-sources`, cached `blob:app://rjam/` thumbnails, List/Grid views, `Ctrl+Click` multi-select, double-click read-only `WorkspacePreviewModal` (`Show in Gallery` enabled on `completed` -> routes to `#/results`), AI Engine `Custom -> Gemini -> Custom` config preservation + debounced autosave (`saved`), and exact `.hud-footer` state machine (`Start` -> `Stop` + `.row-border-glow` -> `Stopping...` + `Force Stop` -> `Clear` + `Reset`) with `0` console/CSP/runtime errors.

---

## 7. Immediate Next Step

- Execute **Sub-Phase 5.9** (`feat(ui): rebuild Results Gallery/CSV, Logs page, and 2-tab Settings`) on `task/electron-vanilla-ui`.

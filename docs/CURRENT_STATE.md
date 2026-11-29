# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-29*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 5 Complete — Addendum 4 RJ Suite UI/UX Redesign, Verification & Packaging Clean*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell, Zero-Build Vanilla ESM & Addendum 4 Studio UI**: `[COMPLETE]` (`5.1`-`5.10` `[COMPLETE]`)
- **Phase TBD — Packaging Polish & v4.0.0 Release Readiness**: `[DEFERRED]` (deferred until owner approves v4.0.0 release prep)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Complete (`5.1`-`5.10`) | Phase 5: Electron Shell, Packaging Pipeline (`5.5`), and Addendum 4 Studio UI/UX Redesign (`5.6`-`5.10`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; legacy `src/` & characterization baselines removed in `5.5` | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-{28,29}.md` all synchronized with Addendum 4 (`5.10`) | Full English zero-emoji governance suite + formal ADRs + Addendum 4 Studio specs | `[COMPLETE]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP rebuilt & verified in `5.10` | Unified v4 dev/app launchers, offline verifier, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | Complete Phase 1-4 core + Sub-Phase `5.6` Studio extensions (`Job.source_paths_json`, `Job.csv_export_state_json`, `auto_export_csv`, `csv_export_platforms`, `POST /api/folders/inspect-sources`, `thumbnail_service.py`, `423 CSV_FILE_LOCKED` + CORS `X-Error-Code`, `needs_reexport`, `re_embed_exif` / `POST /api/assets/{item_id}/re-embed`) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + multi-source + thumbnails + CSV lock + EXIF re-embed | `[COMPLETE]` |
| **Electron Shell (`electron/`)** | `electron/src/{main,preload}.ts` hardened (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `app://rjam/`, `taskkill /T /F`) + Sub-Phase `5.6` `selectFiles()`, `selectFolders()`, `getPathForFile(file)` (`webUtils.getPathForFile`), and `source_paths` root allowlisting | Hardened Electron shell supporting multi-select dialogs & sandbox-safe drag-and-drop paths | `[COMPLETE]` |
| **Vanilla ESM UI (`frontend/`)** | Sub-Phase `5.7`-`5.10` + RJ Suite parity pass complete: variable `@font-face` fonts (`Inter` `100 900`, `JetBrains Mono` `100 900`, `Plus Jakarta Sans` `200 800`), `36px` frameless titlebar, `36x36` rounded nav buttons, unclipped `.hud-sidebar-scroll` + `.hud-section-box`, dark-glass switches & Inter steppers, monochrome `#1a1c1e` topbar tabs, single CTA Results CSV, `.rc-settings-panel`/`.rc-settings-row` Settings, `17` tests passing | RJ Suite 4-route Raycast Dark Precision UI (`Workspace`, `Results`, `Logs`, `Settings`) with 100% autosave | `[COMPLETE]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (MIT), `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `THIRD_PARTY_LICENSES.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md`, `references/`, `agent-logs/2026-11-{28,29}.md`.
- **Backend (`backend/`)**: `run.py`, `pyproject.toml`, `app/{main.py,core/*,data/tools_manifest.json,db/{models,database}.py,schemas/schemas.py,api/{health,settings,providers,system,folders,jobs,exports}.py,services/{dependency_service,provider_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,pipeline_service,queue_service}.py}`.
- **Desktop Shell & UI (`electron/`, `frontend/`)**: `electron/src/{main,preload}.ts`, `resources/icons/`, `frontend/`.
- **Test Suites & Scripts (`tests/`, `scripts/`)**: `tests/backend/{conftest.py,unit/*,integration/{test_phase4_api_and_ws,test_phase5_studio_api}.py}`, `tests/frontend/{_dom_shim.mjs,preload_contract.test.mjs,state_and_bridge.test.mjs,pages_and_controls.test.mjs,ui_contracts_and_lint.test.mjs}`, `scripts/{dev,app,check,build}.ps1`, `scripts/app.bat`, `scripts/generate_licenses.py`.

---

## 5. What Does NOT Exist Yet

- `Phase TBD`: `4.0.0` release manifest sync and `README`/`CHANGELOG`/`CONTRIBUTING` refresh.

---

## 6. Testing & Build Verification Status

- **Sub-Phase 5.5 (`befb773`)**: Initial packaging baseline verified.
- **Sub-Phase 5.6 (`767843f`)**: `pytest tests/backend/` (`122 passed`); Ruff & Electron clean.
- **Sub-Phase 5.7 (`09cb99a`)**: RJ Suite chrome & shared services verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.8 (`63467ac`)**: Rebuilt Workspace Studio verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.9 (`26e1214`)**: Rebuilt `Results`, `Logs`, and 2-tab `Settings` verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.10 *(this commit)***:
  - Updated `tests/frontend/*.test.mjs` (`17 passed, 0 failed`): covers DOM shim, Electron preload/main multi-source contracts, `ApiBridge` (`X-Bridge-Token`, `inspectSources`, `reEmbedAssetExif`, `fetchThumbnailBlob`, `423 CSV_FILE_LOCKED`), `SettingsAutosave` debounce/waiters/flush, `ThumbnailLoader` LRU eviction, 4-route `AppRouter`, rebuilt `Workspace` / `Results` (`Gallery | CSV`, Keyword Chips, `Save & Re-embed EXIF`, emerald platform sync, `423` retry modal) / `Logs` / 2-tab `Settings`, and CSS `@layer` / token / zero-emoji / zero-hardcoded-model lint checks.
  - `.\scripts\check.ps1`: `[CHECK_OK]` (`tsc --noEmit`, `tsc`, `17` frontend `node --test`, `122` backend `pytest`, `Ruff`, git tracked-ignored clean).
  - `.\scripts\build.ps1 -Clean`: built PyInstaller `--onedir` backend, `dist\win-unpacked\RJ Auto Metadata.exe`, NSIS `setup.exe`, Portable `.exe`, and `releases\v4.0.0-dev.0.zip` cleanly.
  - Packaged CDP smoke check against `dist\win-unpacked\RJ Auto Metadata.exe`: verified `40px` initial and `36px` post-parity titlebar, `48px` 4-route sidebar with `36x36` rounded nav buttons, `46px` `.hud-footer`, variable font loading (`Inter`/`JetBrains Mono`/`Plus Jakarta Sans`), unclipped Inspector accordions, real PyInstaller `resvg-py`/`Pillow` SVG thumbnail creation in `Results`, `#/logs`, 2-tab `#/settings`, and `#/` Dropzone with `0` console/CSP/runtime errors.

---

## 7. Immediate Next Step

- Await owner authorization on `task/electron-vanilla-ui` to `--no-ff` merge Phase 5 into `dev` and schedule `Phase TBD` (`v4.0.0` release prep).

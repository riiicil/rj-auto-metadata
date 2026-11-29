# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-29*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 5 (`Sub-Phase 5.12` Complete — Addendum 5 6-Platform CSV Schemas, Format Filtering, `platform_meta` Wiring & `output_csv/` Default)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5 Studio UI**: `[IN_PROGRESS]` (`5.1`-`5.12` `[COMPLETE]`, `5.13`-`5.16` `[PLANNED]`)
- **Phase TBD — Packaging Polish & v4.0.0 Release Readiness**: `[DEFERRED]` (deferred until owner approves v4.0.0 release prep)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Active (`5.1`-`5.12`) | Phase 5: Electron Shell, Packaging Pipeline (`5.5`), Addendum 4 (`5.6`-`5.10`), and Addendum 5 (`5.11`-`5.16`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; legacy `src/` & characterization baselines removed in `5.5` | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-{28,29}.md` synchronized through Sub-Phase `5.12` | Full English zero-emoji governance suite + formal ADRs + Addendum 4/5 Studio specs | `[COMPLETE]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP rebuilt & verified in `5.10` | Unified v4 dev/app launchers, offline verifier, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | Complete Phase 1-4 core + Sub-Phase `5.6`/`5.11` extensions + Sub-Phase `5.12` 6-platform CSV alignment (`resolve_csv_output_dir` -> `<Output Folder>/output_csv`, `PLATFORM_SUPPORTED_EXTENSIONS` filtering & 0-compatible skip, Vecteezy 5-col without `Id`, Shutterstock `"no"`/`"yes"` defaults, MiriCanvas `", "` keywords + `tier`/`contentType` detection, per-item `platform_meta` wiring across all 6 schemas, and `compatible_count`/`total_completed` export status fields) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + multi-source + thumbnails + CSV lock + EXIF re-embed + Addendum 5 API | `[COMPLETE]` |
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

- `Sub-Phase 5.13`–`5.16`: Addendum 5 `CustomSelect` & shell icon fixes, Workspace 5-accordion Inspector & Curator selection, Results/Modal/Settings UI revisions, and Addendum 5 test/build verification.
- `Phase TBD`: `4.0.0` release manifest sync and `README`/`CHANGELOG`/`CONTRIBUTING` refresh.

---

## 6. Testing & Build Verification Status

- **Sub-Phase 5.5 (`befb773`)**: Initial packaging baseline verified.
- **Sub-Phase 5.6 (`767843f`)**: `pytest tests/backend/` (`122 passed`); Ruff & Electron clean.
- **Sub-Phase 5.7 (`09cb99a`)**: RJ Suite chrome & shared services verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.8 (`63467ac`)**: Rebuilt Workspace Studio verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.9 (`26e1214`)**: Rebuilt `Results`, `Logs`, and 2-tab `Settings` verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.10 (`41e4339` + `39cefee`)**: Frontend test suites (`17 passed`), `.\scripts\check.ps1` (`[CHECK_OK]`), `.\scripts\build.ps1 -Clean`, and packaged CDP smoke checks verified (`0` errors).
- **Sub-Phase 5.11 (`c4a9585`)**: `pytest` (`130 passed`) + `.\scripts\check.ps1` (`[CHECK_OK]`).
- **Sub-Phase 5.12 *(this commit)***:
  - Updated & expanded `tests/backend/unit/{test_category_and_csv_service,test_queue_and_pipeline}.py` and `tests/backend/integration/{test_phase4_api_and_ws,test_phase5_studio_api}.py` covering `resolve_csv_output_dir()` (`<Output Folder>/output_csv` + explicit override), all 6 aligned platform schemas, `platform_meta` overrides across all 6 platforms, `PLATFORM_SUPPORTED_EXTENSIONS` filtering (including `.mp4` for Depositphotos), zero-compatible CSV skip, and `compatible_count`/`total_completed` export status.
  - `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v`: `134 passed` (`0 failed`).
  - `.\scripts\check.ps1`: `[CHECK_OK]` (`tsc --noEmit`, `tsc`, `17` frontend `node --test`, `134` backend `pytest`, `Ruff`, git tracked-ignored clean).

---

## 7. Immediate Next Step

- Execute **Sub-Phase 5.13** (`fix(ui): upgrade CustomSelect, shell icons, validators, and state`) on `task/electron-vanilla-ui`.

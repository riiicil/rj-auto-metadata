# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-30*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 5 (`Sub-Phase 5.16` Complete — Addendum 5 Test Suites, Docs Sync & Verified Packaged Build)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5 Studio UI**: `[COMPLETE]` (`5.1`-`5.16` `[COMPLETE]`)
- **Phase TBD — Packaging Polish & v4.0.0 Release Readiness**: `[DEFERRED]` (deferred until owner approves v4.0.0 release prep)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Complete (`5.1`-`5.16`) | Phase 5: Electron Shell, Packaging Pipeline (`5.5`), Addendum 4 (`5.6`-`5.10`), and Addendum 5 (`5.11`-`5.16`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; legacy `src/` & characterization baselines removed in `5.5` | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-{28,29}.md` synchronized through Sub-Phase `5.16` | Full English zero-emoji governance suite + formal ADRs + Addendum 4/5 Studio specs | `[COMPLETE]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP rebuilt & verified via `scripts/build.ps1 -Clean` and CDP smoke test in `5.16` | Unified v4 dev/app launchers, offline verifier, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | Complete Phase 1-4 core + Sub-Phase `5.6`/`5.11` extensions + Sub-Phase `5.12` 6-platform CSV alignment (`resolve_csv_output_dir` -> `<Output Folder>/output_csv`, `PLATFORM_SUPPORTED_EXTENSIONS` filtering & 0-compatible skip, Vecteezy 5-col without `Id`, Shutterstock `"no"`/`"yes"` defaults, MiriCanvas `", "` keywords + `tier`/`contentType` detection, per-item `platform_meta` wiring across all 6 schemas, and `compatible_count`/`total_completed` export status fields) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + multi-source + thumbnails + CSV lock + EXIF re-embed + Addendum 5 API | `[COMPLETE]` |
| **Electron Shell (`electron/`)** | `electron/src/{main,preload}.ts` hardened (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `app://rjam/`, `taskkill /T /F`), `selectFiles`/`selectFolders`/`webUtils.getPathForFile`, `source_paths` root allowlisting, plus Sub-Phase `5.13` `DEFAULT_MEDIA_EXTENSIONS` (21 extensions), expanded `ALLOWED_OPEN_FILE_EXTENSIONS` (`.tiff`/`.tif`/`.mpg`/`.m2ts`/`.asf`/`.dv`), and `buildFileDialogFilters(..., fallbackToMedia)` on `select-files` | Hardened Electron shell supporting multi-select dialogs & sandbox-safe drag-and-drop paths | `[COMPLETE]` |
| **Vanilla ESM UI (`frontend/`)** | Complete Sub-Phase `5.7`-`5.10` RJ Suite UI + Addendum 5 `5.13`-`5.15` refinements (`CustomSelect` single-open & `.is-dropup`, Workspace Curator toolbar/`+ Add` popover/dual selection/pixel glow/`pipeline_step` badges/5-accordion Inspector, Results horizontal `.rc-clip-card.is-list`/`Delete (N)` vs `Delete Job`/extension-filtered 6-platform CSV previews/`output_csv` default, split scrollable autosave Studio Modal w/ 6-platform controls & searchable 249-country 123RF picker, cleaned 2-tab Settings); `24` frontend tests passing | RJ Suite 4-route Raycast Dark Precision UI (`Workspace`, `Results`, `Logs`, `Settings`) with 100% autosave & Addendum 5 refinements | `[COMPLETE]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (MIT), `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `THIRD_PARTY_LICENSES.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md`, `references/`, `agent-logs/2026-11-{28,29}.md`.
- **Backend (`backend/`)**: `run.py`, `pyproject.toml`, `app/{main.py,core/*,data/tools_manifest.json,db/{models,database}.py,schemas/schemas.py,api/{health,settings,providers,system,folders,jobs,exports}.py,services/{dependency_service,provider_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,pipeline_service,queue_service}.py}`.
- **Desktop Shell & UI (`electron/`, `frontend/`)**: `electron/src/{main,preload}.ts`, `resources/icons/`, `frontend/`.
- **Test Suites & Scripts (`tests/`, `scripts/`)**: `tests/backend/{conftest.py,unit/*,integration/{test_phase4_api_and_ws,test_phase5_studio_api}.py}`, `tests/frontend/{_dom_shim.mjs,preload_contract.test.mjs,state_and_bridge.test.mjs,pages_and_controls.test.mjs,ui_contracts_and_lint.test.mjs}`, `scripts/{dev,app,check,build}.ps1`, `scripts/app.bat`, `scripts/generate_licenses.py`.

---

## 5. What Does NOT Exist Yet

- `Phase TBD`: `4.0.0` release manifest sync and `README`/`CHANGELOG`/`CONTRIBUTING` refresh (deferred until owner approval).

---

## 6. Testing & Build Verification Status

- **Sub-Phase 5.5 (`befb773`)**: Initial packaging baseline verified.
- **Sub-Phase 5.6 (`767843f`)**: `pytest tests/backend/` (`122 passed`); Ruff & Electron clean.
- **Sub-Phase 5.7 (`09cb99a`)**: RJ Suite chrome & shared services verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.8 (`63467ac`)**: Rebuilt Workspace Studio verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.9 (`26e1214`)**: Rebuilt `Results`, `Logs`, and 2-tab `Settings` verified via live Electron CDP (`0` errors).
- **Sub-Phase 5.10 (`41e4339` + `39cefee`)**: Frontend test suites (`17 passed`), `.\scripts\check.ps1` (`[CHECK_OK]`), `.\scripts\build.ps1 -Clean`, and packaged CDP smoke checks verified (`0` errors).
- **Sub-Phase 5.11 (`c4a9585`)**: `pytest` (`130 passed`) + `.\scripts\check.ps1` (`[CHECK_OK]`).
- **Sub-Phase 5.12 (`d550a91`)**: `pytest` (`134 passed`) + `.\scripts\check.ps1` (`[CHECK_OK]`).
- **Sub-Phase 5.13 (`36b179f`)**: `19` frontend `node --test`, `134` backend `pytest`, and `.\scripts\check.ps1` (`[CHECK_OK]`).
- **Sub-Phase 5.14 (`61caef7`)**: `20` frontend `node --test`, `134` backend `pytest`, `.\scripts\check.ps1` (`[CHECK_OK]`), and CDP smoke check (`0` errors).
- **Sub-Phase 5.15 (`4ab8f37`)**: `21` frontend `node --test`, `134` backend `pytest`, `.\scripts\check.ps1` (`[CHECK_OK]`), and CDP smoke check (`0` errors).
- **Sub-Phase 5.16 *(this commit)***:
  - Expanded backend suites (`tests/backend/unit/test_exif_service.py` live `-stay_open` `.jpg`/`.tiff` embedding against `C:\exiftool\exiftool.exe` + `tests/backend/integration/test_phase5_studio_api.py` WebSocket `pipeline_step` sequence & REST `size_bytes`) -> `136 passed`.
  - Expanded frontend suites (`tests/frontend/ui_contracts_and_lint.test.mjs` Addendum 5 CSS rules + `tests/frontend/pages_and_controls.test.mjs` Workspace `Shift+Click`/`Clear`/`+Add Escape`, Results `Delete (1)`/`Select All`/`0 compatible`/inline CSV toggles, and `openItemDetailModal` debounced autosave/backdrop flush/searchable 123RF/`Escape` precedence/non-vector defaults/`jobLocked`) -> `24 passed`.
  - Synchronized `DESIGN.md` & `docs/ARCHITECTURE.md` with Addendum 5 UI, pipeline, EXIF, CSV, and REST/WS API contracts.
  - `node --check` across all `frontend/**/*.js`: `[NODE_CHECK_OK]`.
  - `.\scripts\check.ps1`: `[CHECK_OK]` (Electron `tsc --noEmit` & `tsc`, `24` frontend `node --test`, `136` backend `pytest`, Ruff clean, git tracked-ignored clean).
  - `.\scripts\build.ps1 -Clean`: exited `0` (generated clean `dist/setup.exe`, Portable `.exe`, `dist/win-unpacked/RJ Auto Metadata.exe`, and `releases/v4.0.0-dev.0.zip` with forbidden-binary audit passing).
  - Isolated packaged CDP smoke check (`dist/win-unpacked/RJ Auto Metadata.exe`): `[CDP_SMOKE_516_DIST_OK]` (`0` console/runtime/network/HTTP errors across all 4 routes, modals, `CustomSelect` single-open & `.is-dropup`, 6-platform CSV previews, and `Delete (1)`).

---

## 7. Immediate Next Step

- Phase 5 (`5.1`-`5.16`) is complete on `task/electron-vanilla-ui`; await explicit owner review/approval to `--no-ff` merge into `dev` or begin `Phase TBD` release prep.

# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-30*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 5 (`Sub-Phase 5.20` Complete — Addendum 6 Metadata Editor Modal & Fixed-Width CSV Table)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5/6 Studio UI**: `[IN_PROGRESS]` (`5.1`-`5.20` `[COMPLETE]`, `5.21`-`5.22` `[PLANNED]`)
- **Phase TBD — Packaging Polish & v4.0.0 Release Readiness**: `[DEFERRED]` (deferred until owner approves v4.0.0 release prep)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Active (`5.1`-`5.20`) | Phase 5: Electron Shell, Packaging Pipeline (`5.5`), Addendum 4 (`5.6`-`5.10`), Addendum 5 (`5.11`-`5.16`), and Addendum 6 (`5.17`-`5.20` `[COMPLETE]`, `5.21`-`5.22` `[PLANNED]`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; legacy `src/` & characterization baselines removed in `5.5` | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-{28,29,30}.md` synchronized through Sub-Phase `5.20` | Full English zero-emoji governance suite + formal ADRs + Addendum 4/5/6 Studio specs | `[COMPLETE]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP rebuilt & verified via `scripts/build.ps1 -Clean` and CDP smoke test in `5.16` | Unified v4 dev/app launchers, offline verifier, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | Complete Phase 1-4 core + Addendum 4/5 (`5.6`/`5.11`/`5.12`) + Sub-Phase `5.17` (`POST /api/settings/reveal-keys` with `Cache-Control: no-store` & zero logging, `Custom` bounds override synchronization via `sync_custom_bounds_override()`, explicit `WARNING` log + `csv_export` WS skip event when `auto_export_csv=True` with 0 platforms, magic-byte `detect_format_mismatch()`, `-m` minor-error retry, and `classify_exif_error()` diagnostics) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + multi-source + thumbnails + CSV lock + EXIF resilience + Addendum 5/6 API | `[COMPLETE]` |
| **Electron Shell (`electron/`)** | `electron/src/{main,preload}.ts` hardened (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `app://rjam/`, `taskkill /T /F`), `selectFiles`/`selectFolders`/`webUtils.getPathForFile`, `source_paths` root allowlisting, plus Sub-Phase `5.13` `DEFAULT_MEDIA_EXTENSIONS` (21 extensions), expanded `ALLOWED_OPEN_FILE_EXTENSIONS` (`.tiff`/`.tif`/`.mpg`/`.m2ts`/`.asf`/`.dv`), and `buildFileDialogFilters(..., fallbackToMedia)` on `select-files` | Hardened Electron shell supporting multi-select dialogs & sandbox-safe drag-and-drop paths | `[COMPLETE]` |
| **Vanilla ESM UI (`frontend/`)** | Complete Sub-Phase `5.7`-`5.10` RJ Suite UI + Addendum 5 (`5.13`-`5.15`) + Sub-Phase `5.18`-`5.19` + Sub-Phase `5.20` (`Metadata Editor — ...` modal header, ~35% widened preview pane, `.platform-meta-pair` 2-col cards, `btn--teal` dirty-gated `#modalReEmbedBtn`, auto-hiding `#modalAutosavePill`, dynamic EXIF error banner, `.csv-preview-table` fixed column widths, inline searchable Category/Country `CustomSelect` overlays with `.is-viewport-overlay` CSS/width fix, hidden `123rf_filename` in UI, uniform extensionless stems with tooltip, removed `Export Directory` sidebar block, and reactive `csv_export`/`job_finished` WS refresh); `29` frontend tests passing | RJ Suite 4-route Raycast Dark Precision UI (`Workspace`, `Results`, `Logs`, `Settings`) with 100% autosave & Addendum 5/6 refinements | `[COMPLETE]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (MIT), `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `THIRD_PARTY_LICENSES.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md`, `references/`, `agent-logs/2026-11-{28,29,30}.md`.
- **Backend (`backend/`)**: `run.py`, `pyproject.toml`, `app/{main.py,core/*,data/tools_manifest.json,db/{models,database}.py,schemas/schemas.py,api/{health,settings,providers,system,folders,jobs,exports}.py,services/{dependency_service,provider_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,pipeline_service,queue_service}.py}`.
- **Desktop Shell & UI (`electron/`, `frontend/`)**: `electron/src/{main,preload}.ts`, `resources/icons/`, `frontend/`.
- **Test Suites & Scripts (`tests/`, `scripts/`)**: `tests/backend/{conftest.py,unit/*,integration/{test_phase4_api_and_ws,test_phase5_studio_api}.py}`, `tests/frontend/{_dom_shim.mjs,preload_contract.test.mjs,state_and_bridge.test.mjs,pages_and_controls.test.mjs,ui_contracts_and_lint.test.mjs}`, `scripts/{dev,app,check,build}.ps1`, `scripts/app.bat`, `scripts/generate_licenses.py`.

---

## 5. What Does NOT Exist Yet

- `Sub-Phase 5.21`-`5.22`: Addendum 6 Settings External Tools table & 4-state download lock + Logs footer/empty-state/level color polish (`5.21`), and final test/doc/build verification (`5.22`) (`[PLANNED]`).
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
- **Sub-Phase 5.16 (`bd426eb`)**: Expanded backend (`136` pytest) & frontend (`24` tests), synced `DESIGN.md`/`ARCHITECTURE.md`, `.\scripts\check.ps1` (`[CHECK_OK]`), `.\scripts\build.ps1 -Clean` exited `0`, and packaged CDP smoke test `[CDP_SMOKE_516_DIST_OK]`.
- **Sub-Phase 5.17 (`7862986`)**: Added `POST /api/settings/reveal-keys`, synchronized `Custom` bounds override across prompt/pipeline/queue/API, added auto-CSV 0-platform warning/WS event, added EXIF magic-byte mismatch detection/`-m` retry/`classify_exif_error()`, and expanded backend suites (`151` pytest + `check.ps1` `[CHECK_OK]`).
- **Sub-Phase 5.18 (`e2dc224`)**: Workspace controls, AI Engine reveal/Verify summary, and Preview Modal polish (`25` frontend `node --test`, `check.ps1` `[CHECK_OK]`, `[CDP_SMOKE_518_OK]`).
- **Sub-Phase 5.19 (`d89f11f`)**: Upgraded Results Gallery popovers, inline `Delete Job`, `CustomSelect` hover actions/overlay positioning, and Gallery cards (`27` frontend tests, `.\scripts\check.ps1` `[CHECK_OK]`, `[CDP_SMOKE_519_OK]`).
- **Sub-Phase 5.20 *(this commit)***:
  - Fixed Sub-Phase `5.19` `CustomSelect` `.is-viewport-overlay` CSS anchor reset (`left/right/top/bottom: auto; width: max-content`) and overlay width cap (`custom_select.js`, `components.css`) so live Chromium table dropdowns stay compact instead of stretching to viewport width.
  - Upgraded `frontend/components/item_detail_modal.js`, `frontend/styles/components.css`, and `frontend/styles/pages.css`: renamed header to `Metadata Editor — ...`, widened left preview column to `minmax(300px, 35%)`, paired right-pane platform cards into `.platform-meta-pair` 2-column grids (`123RF`+`Vecteezy`, `Depositphotos`+`MiriCanvas`), styled `#modalReEmbedBtn` as `btn--teal` with edit/retryable-EXIF dirty-gating, added dynamic `#modalErrorBannerHost`, and added `savedDisplayMs` auto-hide on `#modalAutosavePill`.
  - Refined `frontend/pages/results.js`, `frontend/state.js`, `frontend/app.js`, and `frontend/styles/pages.css`: removed `Export Directory` block from right sidebar, hid `123rf_filename` in UI, removed `media_type` sub-labels, displayed uniform extensionless UI stems with full-filename `title` tooltips, enforced `.csv-preview-table` (`table-layout: fixed; width: 100%;`) + proportional `<colgroup>`, mounted inline searchable Category/Country `CustomSelect` (`overlay: true`) dropdowns, and wired reactive `csv_export` / `job_finished` WS refreshes.
  - Expanded `tests/frontend/{pages_and_controls,state_and_bridge,ui_contracts_and_lint}.test.mjs` (`29` passing), ran `node --check`, passed `.\scripts\check.ps1` (`[CHECK_OK]`), and verified live isolated Electron + FastAPI CDP checks (`[CDP_SMOKE_520_OK]`, `0` console/runtime/HTTP errors).

---

## 7. Immediate Next Step

- Execute **Sub-Phase 5.21** on `task/electron-vanilla-ui`: reorder Settings External Tools table (`Tool | Path | Version | Status | Action`, drop `/ Source`), implement 4-state dependency download/disabled `Installed` button lock, auto-hide `#setAutosavePill` and remove `#setViewLiveLogsBtn` from Settings footer, remove `#logsWsBadge` and `#logsOpenSettingsToolsBtn` from Logs footer, center the `.logs-viewport` empty state, and sharpen log-level color hierarchy.

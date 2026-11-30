# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-30*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 5 (`Sub-Phase 5.22` Complete — Addendum 6 Test Expansion, Doc Sync, Clean Build & Packaged CDP Verification)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5/6 Studio UI**: `[COMPLETE]` (`5.1`-`5.22` `[COMPLETE]`)
- **Phase TBD — Packaging Polish & v4.0.0 Release Readiness**: `[DEFERRED]` (deferred until owner approves v4.0.0 release prep)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Complete (`5.1`-`5.22`) | Phase 5: Electron Shell, Packaging Pipeline (`5.5`), Addendum 4 (`5.6`-`5.10`), Addendum 5 (`5.11`-`5.16`), and Addendum 6 (`5.17`-`5.22` `[COMPLETE]`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; legacy `src/` & characterization baselines removed in `5.5` | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-{28,29,30}.md` synchronized through Sub-Phase `5.22` | Full English zero-emoji governance suite + formal ADRs + Addendum 4/5/6 Studio specs | `[COMPLETE]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP rebuilt & verified via `scripts/build.ps1 -Clean` + `-SkipBackendBundle` and packaged CDP smoke test in `5.22` | Unified v4 dev/app launchers, offline verifier, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | Complete Phase 1-4 core + Addendum 4/5 (`5.6`/`5.11`/`5.12`) + Sub-Phase `5.17` (`POST /api/settings/reveal-keys` with `Cache-Control: no-store` & zero logging, `Custom` bounds override synchronization via `sync_custom_bounds_override()`, explicit `WARNING` log + `csv_export` WS skip event when `auto_export_csv=True` with 0 platforms, magic-byte `detect_format_mismatch()`, `-m` minor-error retry, and `classify_exif_error()` diagnostics) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + multi-source + thumbnails + CSV lock + EXIF resilience + Addendum 5/6 API | `[COMPLETE]` |
| **Electron Shell (`electron/`)** | `electron/src/{main,preload}.ts` hardened (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `app://rjam/`, `taskkill /T /F`), `selectFiles`/`selectFolders`/`webUtils.getPathForFile`, `source_paths` root allowlisting, plus Sub-Phase `5.13` `DEFAULT_MEDIA_EXTENSIONS` (21 extensions), expanded `ALLOWED_OPEN_FILE_EXTENSIONS` (`.tiff`/`.tif`/`.mpg`/`.m2ts`/`.asf`/`.dv`), and `buildFileDialogFilters(..., fallbackToMedia)` on `select-files` | Hardened Electron shell supporting multi-select dialogs & sandbox-safe drag-and-drop paths | `[COMPLETE]` |
| **Vanilla ESM UI (`frontend/`)** | Complete Sub-Phase `5.7`-`5.21` RJ Suite Addendum 4/5/6 Studio UI + Sub-Phase `5.22` `SettingsAutosave.flush()` fix (preserving `_savedResetTimer` across no-op route-transition flushes); `34` frontend tests passing & packaged CDP smoke verified (`[CDP_SMOKE_522_DIST_OK]`) | RJ Suite 4-route Raycast Dark Precision UI (`Workspace`, `Results`, `Logs`, `Settings`) with 100% autosave & Addendum 5/6 refinements | `[COMPLETE]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (MIT), `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `THIRD_PARTY_LICENSES.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md`, `references/`, `agent-logs/2026-11-{28,29,30}.md`.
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
- **Sub-Phase 5.16 (`bd426eb`)**: Expanded backend (`136` pytest) & frontend (`24` tests), synced `DESIGN.md`/`ARCHITECTURE.md`, `.\scripts\check.ps1` (`[CHECK_OK]`), `.\scripts\build.ps1 -Clean` exited `0`, and packaged CDP smoke test `[CDP_SMOKE_516_DIST_OK]`.
- **Sub-Phase 5.17 (`7862986`)**: Added `POST /api/settings/reveal-keys`, synchronized `Custom` bounds override across prompt/pipeline/queue/API, added auto-CSV 0-platform warning/WS event, added EXIF magic-byte mismatch detection/`-m` retry/`classify_exif_error()`, and expanded backend suites (`151` pytest + `check.ps1` `[CHECK_OK]`).
- **Sub-Phase 5.18 (`e2dc224`)**: Workspace controls, AI Engine reveal/Verify summary, and Preview Modal polish (`25` frontend `node --test`, `check.ps1` `[CHECK_OK]`, `[CDP_SMOKE_518_OK]`).
- **Sub-Phase 5.19 (`d89f11f`)**: Upgraded Results Gallery popovers, inline `Delete Job`, `CustomSelect` hover actions/overlay positioning, and Gallery cards (`27` frontend tests, `.\scripts\check.ps1` `[CHECK_OK]`, `[CDP_SMOKE_519_OK]`).
- **Sub-Phase 5.20 (`730e621`)**: Fixed `5.19` `.is-viewport-overlay` CSS/JS anchor stretch, upgraded `Metadata Editor` modal (`minmax(300px, 35%)`, `.platform-meta-pair`, `btn--teal` dirty-gated EXIF retry, dynamic error banner, auto-hiding `#modalAutosavePill`), refined Results CSV table (`table-layout: fixed` + `<colgroup>`, inline Category/Country `CustomSelect`s, uniform extensionless stems w/ tooltip, hidden `123rf_filename`, removed `Export Directory`), wired reactive `csv_export`/`job_finished` WS refresh (`29` frontend tests, `check.ps1` `[CHECK_OK]`, `[CDP_SMOKE_520_OK]`).
- **Sub-Phase 5.21 (`9e15464`)**:
  - Audited `5.20` (`730e621`) deliverables against Addendum 6 with `0` missing/broken items.
  - Updated `frontend/pages/settings.js` and `frontend/styles/components.css`: reordered External Tools & Runtime table columns strictly to `Tool | Path | Version | Status | Action` (removing `/ Source` and `· path` / `· appdata` clutter), implemented the 4-state dependency download state machine (`Missing` -> `Download` locking sibling actions while downloading, `Active Download` -> disabled `.btn--dep-progress` `%`/`...` + amber phase badge, `Failed` -> red `Failed` badge + `Retry`, `Installed / On PATH` -> disabled `.btn--dep-installed` `Installed`), updated `#setAutosavePill` to auto-hide on `idle`, and removed `#setViewLiveLogsBtn` from the footer.
  - Updated `frontend/pages/logs.js` and `frontend/styles/pages.css`: removed `#logsWsBadge` and `#logsOpenSettingsToolsBtn` from the footer while retaining `#logsOpenFolderBtn`, centered `.logs-viewport.is-empty` / `.logs-empty-state`, normalized level filtering (`INFO` incl. `SUCCESS`, `WARNING` incl. `WARN`, `ERROR` incl. `CRITICAL`), and styled `.log-line-level` vs `.log-line-message` color hierarchy.
  - Expanded `tests/frontend/{pages_and_controls,ui_contracts_and_lint}.test.mjs` (`31` passing), ran `node --check`, passed `.\scripts\check.ps1` (`[CHECK_OK]`), and verified live isolated Electron + FastAPI CDP checks (`[CDP_SMOKE_521_OK]`, `0` console/runtime/CSP errors).
- **Sub-Phase 5.22 *(this commit)***:
  - Audited `5.21` (`9e15464`) deliverables against Addendum 6 with `0` missing/broken items.
  - Expanded backend integration tests in `tests/backend/integration/test_phase5_studio_api.py` (`test_ws_auto_csv_zero_platform_warning_and_auto_export_event_refresh`, `test_api_reveal_keys_and_unfiltered_daily_disk_logs`) and frontend tests in `tests/frontend/{pages_and_controls,state_and_bridge}.test.mjs` (`34` frontend `node --test`, `153` backend `pytest`).
  - Caught and fixed `SettingsAutosave.flush()` timer-cancellation bug in `frontend/services/settings_autosave.js` during packaged CDP smoke testing so no-op route-transition flushes preserve `_savedResetTimer` (`saved` -> `idle` auto-hide), with a unit regression test added in `tests/frontend/state_and_bridge.test.mjs`.
  - Synchronized `DESIGN.md`, `docs/ARCHITECTURE.md`, and `docs/ROADMAP.md` with final Addendum 6 specs.
  - Passed `.\scripts\check.ps1` (`[CHECK_OK]`), `.\scripts\build.ps1 -Clean` + `-SkipBackendBundle` (`dist/setup.exe` `104.2 MB`, Portable `96.02 MB`, `releases/v4.0.0-dev.0.zip` `104.21 MB`), and packaged `dist/win-unpacked/RJ Auto Metadata.exe` CDP verification (`[CDP_SMOKE_522_DIST_OK]`, `0` console/runtime/CSP errors).

---

## 7. Immediate Next Step

- Phase 5 (`task/electron-vanilla-ui`, Sub-Phases `5.1`-`5.22`) is complete and verified; await owner review/authorization before any `--no-ff` merge to `dev`, remote push, or deferred Phase TBD (`4.0.0`) release manifest synchronization.

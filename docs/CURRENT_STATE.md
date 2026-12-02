# Current Project State — RJ Auto Metadata

*Last Updated: 2026-12-02*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 5 Complete (`Sub-Phase 5.39` Complete — Addendum 10 Test Suites, Docs Sync, Clean Packaging Build & Packaged CDP Smoke; `Phase TBD` Deferred)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5/6/7/8/9/10 Studio UI**: `[COMPLETE]` (`5.1`-`5.39` `[COMPLETE]`)
- **Phase TBD — Packaging Polish & v4.0.0 Release Readiness**: `[DEFERRED]` (deferred until owner approves v4.0.0 release prep)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Active (`5.1`-`5.39` `[COMPLETE]`) | Phase 5: Electron Shell, Packaging (`5.5`), Addendum 4 (`5.6`-`5.10`), Addendum 5 (`5.11`-`5.16`), Addendum 6 (`5.17`-`5.22`), Addendum 7 (`5.23`-`5.27`), Addendum 8 (`5.28`-`5.32`), Addendum 9 (`5.33`-`5.35`), and Addendum 10 (`5.36`-`5.39`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; legacy `src/` & characterization baselines removed in `5.5` | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-{28,29,30}.md`, `2026-12-01.md` & `2026-12-02.md` updated through Sub-Phase `5.37` | Full English zero-emoji governance suite + formal ADRs + Addendum 4-10 Studio specs | `[COMPLETE]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py,sync_version.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP verified; `sync_version.py --check` gated in `check.ps1` & `build.ps1` | Unified v4 dev/app launchers, offline verifier, single-source SemVer sync, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | Complete Phase 1-4 core + Addendum 4-9 + Sub-Phases `5.36`-`5.37` (`JobLog` SQLite `job_logs` + `GET /api/logs`, persistent `cache/thumbs/` `560px` cache, `.psd` Pillow composite prep + `psd_xmp`/`8BPS` EXIF + Vecteezy 7 formats, dynamic `resolve_app_version()`) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + multi-source + persistent `560px` thumbnails + `job_logs` + `.psd` + CSV lock + EXIF resilience | `[COMPLETE]` |
| **Electron Shell (`electron/`)** | `electron/src/{main,preload}.ts` hardened (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `app://rjam/`, `taskkill /T /F`), `DEFAULT_MEDIA_EXTENSIONS` (`22` exts incl. `psd`), dynamic `getAppVersion()` + `RJ_APP_VERSION` child env injection, `redactBridgeLogText()` & deduplicated Python stdlib stdout forwarding | Hardened Electron shell supporting multi-select dialogs, `.psd`, dynamic SemVer, and secret-redacted bridge logs | `[COMPLETE]` |
| **Vanilla ESM UI (`frontend/`)** | Complete Sub-Phase `5.7`-`5.38` RJ Suite UI (Workspace in-place patching, Logs API hydration + WS dedup, canonical `560px` thumbnail reuse, Depositphotos unclipped `EDITORIAL` column, sidebar `#resVideoCsvNote`, centered toasts, zero `"SQLite"` user-facing copy, and Single/Bulk modal `dirtyFields` sparse payloads) | RJ Suite 4-route Raycast Dark Precision UI (`Workspace`, `Results`, `Logs`, `Settings`) with 100% autosave & Addendum 5-10 refinements | `[COMPLETE]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (MIT), `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `THIRD_PARTY_LICENSES.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md`, `references/`, `agent-logs/2026-11-{28,29,30}.md`, `agent-logs/2026-12-01.md`, `agent-logs/2026-12-02.md`.
- **Backend (`backend/`)**: `run.py`, `pyproject.toml`, `app/{main.py,core/*,data/tools_manifest.json,db/{models,database}.py,schemas/schemas.py,api/{health,settings,providers,system,folders,jobs,logs,exports}.py,services/{dependency_service,provider_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,pipeline_service,queue_service}.py}`.
- **Desktop Shell & UI (`electron/`, `frontend/`)**: `electron/src/{main,preload}.ts`, `resources/icons/`, `frontend/`.
- **Test Suites & Scripts (`tests/`, `scripts/`)**: `tests/backend/{conftest.py,unit/*,integration/{test_phase4_api_and_ws,test_phase5_studio_api}.py}`, `tests/frontend/{_dom_shim.mjs,preload_contract.test.mjs,state_and_bridge.test.mjs,pages_and_controls.test.mjs,ui_contracts_and_lint.test.mjs}`, `scripts/{dev,app,check,build}.ps1`, `scripts/app.bat`, `scripts/{generate_licenses,sync_version}.py`.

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
- **Sub-Phase 5.22 (`08307b5`)**:
  - Audited `5.21` (`9e15464`) deliverables against Addendum 6 with `0` missing/broken items.
  - Expanded backend integration tests (`153` pytest) & frontend suites (`34` tests), caught/fixed `SettingsAutosave.flush()`, synced `DESIGN.md`/`ARCHITECTURE.md`/`ROADMAP.md`, rebuilt `dist/`/`releases/`, and passed packaged CDP smoke check (`[CDP_SMOKE_522_DIST_OK]`).
- **Sub-Phase 5.23 (`51bfbd3`)**:
  - Audited `5.17`-`5.22` (`08307b5`) via `.\scripts\check.ps1` (`[CHECK_OK]`, `0` missing/broken items).
  - Hardened ExifTool `xmp_iptc` & `video_quicktime_xmp`, added `docs/references/exiftool_format_matrix.md` Section 4, added async media semaphores + FFmpeg `-threads 2` + 1-pass video thumbnails (`<= 4` concurrent), raised `workers` `1-100` & item limit `5000`, added `/api/assets/bulk-patch` & `/bulk-reembed-exif`, and added `db_job_id` + collapsed cancellation summaries (`157` pytest, `check.ps1` `[CHECK_OK]`).
- **Sub-Phase 5.24 (`5cd0a5a`)**:
  - Added `frontend/components/pagination.js` (`paginateItems`, `mountPaginationBar`, `Per page` 25/50/100/200) and `chevronLeft`/`chevronsLeft`/`chevronsRight` SVG icons.
  - Enforced `maxConcurrency = 4` / `maxEntries = 400` in `ThumbnailLoader`, added `IntersectionObserver` lazy thumbnails + `#wsPaginationHost` in Workspace, raised Workspace `Workers (1-100)`, switched `#wsDropAddFilesBtn`/`#wsResetBtn` to neutral `btn btn--sm`, removed `<Output Folder>/output_csv` hint, and disabled `Start` when `auto_export_csv && csv_export_platforms.length === 0`.
  - Retained cross-job `db_job_id` WS logs in `AppStore`, added searchable `#logsJobSelectHost` dropdown, and rendered clean `[YYYY-MM-DD HH:MM:SS.XYZ]` + semantic-colored `.log-line-message` rows without `#hash`/`[LEVEL]` clutter.
  - Passed `node --check`, `.\scripts\check.ps1` (`[CHECK_OK]`: Electron `tsc`, `36` frontend `node --test`, `157` backend `pytest`, Ruff clean), and isolated Electron CDP smoke (`[CDP_SMOKE_524_OK]`, `0` errors).
- **Sub-Phase 5.25 (`38c3a0b`)**:
  - Added `bulkPatchAssets()` and `bulkReEmbedAssetsExif()` in `frontend/services/api_bridge.js`, raised `listJobItems` UI ceiling to `limit: 5000` in `frontend/app.js` and `frontend/pages/results.js`.
  - Redesigned Results Gallery Grid cards (`minmax(230px, 1fr)`, `.gallery-thumb-wrap` overlay badges, `.gallery-card-head` + compact/hover `Edit`) and 5-column List rows (`Checkbox | 84x58px Thumb | Filename + Title | Keywords + kw pill | Status + Edit`), docked `#resPaginationHost` across both Gallery and CSV, and added `IntersectionObserver` lazy thumbnails.
  - Refined Results CSV table with leading `.rj-checkbox` column + `#resCsvSelectAll`, left/center alignment (`.csv-col-left` vs `.csv-col-center`), MiriCanvas inline `miricanvas_content_type` `CustomSelect`, Gallery-parity `Ctrl/Shift/Click` row selection + `#resSelectionBar` (`Select All`/`Deselect All`, `Edit (N)`, `Delete (N)`, `Clear`), atomic multi-row propagation via `bulkPatchAssets()`, and `#resVideoCsvNote`.
  - Expanded frontend tests (`37` passing), ran `node --check`, passed `.\scripts\check.ps1` (`[CHECK_OK]`: Electron `tsc`, `37` frontend `node --test`, `157` backend `pytest`, Ruff clean), and verified live isolated Electron + FastAPI CDP (`[CDP_SMOKE_525_OK]`, `0` errors on seeded 210-asset job).
- **Sub-Phase 5.26 (`1eb3516`)**:
  - Refined Single-Item `Metadata Editor` (`frontend/styles/{components,pages}.css`, `frontend/components/item_detail_modal.js`): widened preview pane (`minmax(380px, 44%) minmax(0, 1fr)`), removed `.item-preview-box` `280px` clamp (`flex: 1 1 auto; min-height: 280px; max-height: none; aspect-ratio: auto;`), compacted `.platform-meta-*` padding, and locked `#modalReEmbedBtn` (`margin-left: auto;`).
  - Implemented `openBulkItemDetailModal()` for multi-select Bulk Mode (single-column `.modal-dialog--bulk`, header `Metadata Editor — Multiple Items (N selected)`, info banner, mixed `"Multiple values"` detection with strict pristine/dirty field guard, `All selected items have` / `Some selected items have` + `Raw CSV (Replace all)` keywords, disabled autosave with `Cancel` & `Apply to N Items` via `bulkPatchAssets`, plus batch `Re-embed EXIF (Optional)` via `bulkReEmbedAssetsExif`), and wired Gallery & CSV bulk triggers in `frontend/pages/results.js`.
  - Expanded frontend tests (`38` passing), ran `node --check`, passed `.\scripts\check.ps1` (`[CHECK_OK]`: Electron `tsc`, `38` frontend `node --test`, `157` backend `pytest`, Ruff clean), and verified live Electron + FastAPI CDP (`[CDP_SMOKE_526_OK]`, `0` errors).
- **Sub-Phase 5.27 (`0feb97a`)**:
  - Audited Addendum 7 (`5.23`-`5.26`) test coverage across `tests/backend/` (`157` pytest) and `tests/frontend/` (`38` node tests), adding explicit CSV `Shift+Click` range selection, header `#resCsvSelectAll`, and CSV double-click Bulk Modal trigger coverage in `tests/frontend/pages_and_controls.test.mjs`.
  - Synchronized `DESIGN.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/CURRENT_STATE.md`, and `docs/HANDOFF.md` with Addendum 7 architecture & styling details (`5.23`-`5.27` `[COMPLETE]`, Phase TBD `[DEFERRED]`).
  - Passed full `.\scripts\check.ps1` (`[CHECK_OK]`), ran `.\scripts\build.ps1 -Clean` cleanly (`dist/rj-auto-metadata-installer.exe`, `RJ Auto Metadata-Portable-4.0.0-dev.0-x64.exe`, `releases/v4.0.0-dev.0.zip`), and verified packaged `dist/win-unpacked/RJ Auto Metadata.exe` via isolated CDP smoke (`[CDP_SMOKE_527_DIST_OK]`, `errors: 0`).
- **Sub-Phase 5.28 (`f8b6a34`)**:
  - Replaced Shutterstock `"The Arts"` with canonical `"Arts"` (`data-testid="Arts"` DOM value `11`) across `ai_prompt.py`, `sanitizer.py`, `category_service.py`, `docs/references/platform_csv_schemas.md`, `docs/DECISIONS.md`, and backend tests; added MiriCanvas `"Video"` content type + `.mp4`/non-gif video auto-detection in `csv_service.py`.
  - Unified `custom_instruction` + legacy `hint` fallback into one `AI Guidance` prompt block, wired opt-in `auto_detect_mature_nudity` (`is_mature_content` vs `is_nudity`), added `editorial_content`/`editorial_location`/`editorial_date` (`YYYY-MM-DD`) settings + `EDITORIAL_METADATA_REQUIRED` preflight + deterministic editorial flags, added idempotent locale-independent Shutterstock CSV dateline formatting (`format_shutterstock_editorial_description()`), emitted `platform_meta` on queue `item_update` WS events, humanized EXIF skipped/warning log phrasing (`_humanize_exif_status()`), and added `db_job_id` to `exports.py` `emit_log` calls.
  - Updated & expanded backend unit/integration tests (`161` pytest passing, Ruff clean) and passed `.\scripts\check.ps1` (`[CHECK_OK]`).
- **Sub-Phase 5.29 (`2b7119f`)**:
  - Restructured `.rc-ac-pagination` in `frontend/components/pagination.js` and `frontend/styles/pages.css` (`Per page` + `Showing A-B of C` left, `[<<] [<] Page X of Y [>] [>>]` right) and unified `results.page`/`results.pageSize` across `Gallery` & `CSV` with `confirmDeleteJob()` Workspace sync.
  - Implemented `localStorage` session persistence (`UI_SESSION_STORAGE_KEY = 'rjam.ui.session.v1'`) in `frontend/state.js` for Workspace (`openSections`, `viewMode`, `pageSize`, `sourcePaths`, `lastDisplayedJobId`) and Results prefs, plus `refreshBootstrapData()` startup restoration & silent missing-path pruning in `frontend/app.js`.
  - Aligned `Logs` job dropdown in `frontend/pages/logs.js` to `#N · <shortFolder> (completed/total)` without trash icons and added `formatUiLogMessage()` stripping leading bracketed subsystem prefixes.
  - Expanded `tests/frontend/{state_and_bridge,pages_and_controls}.test.mjs` (`40` frontend tests passing), passed `.\scripts\check.ps1` (`[CHECK_OK]`), and verified live isolated Electron + FastAPI CDP reload persistence & UI (`[CDP_SMOKE_529_OK]`, `errors: 0`).
- **Sub-Phase 5.30 (`5e9a55d`)**:
  - Cleaned Workspace List & Grid queue cards in `frontend/pages/workspace.js` and `frontend/styles/pages.css` (removed media-type, file size, and EXIF badges; retained `File Path` on second line even on `Failed` rows; moved Grid single status pill onto `.gallery-thumb-badges` without double border).
  - Updated `frontend/components/workspace_preview_modal.js` & `.ws-preview-grid` CSS (`align-items: stretch`, bounded image containment so preview box matches `ASSET DETAILS` height cleanly), moved status badge into `ASSET DETAILS` (`Asset Status`, `EXIF Status` via `.status-dot-badge`, `Media Type`, `Media Format`, `File Size`, `File Path`), and deleted `GENERATED TITLE (READ-ONLY)`.
  - Refined Workspace Inspector: added `auto_detect_mature_nudity`, `editorial_content`, `editorial_location`, `editorial_date` to `DEFAULT_SETTINGS`; removed `#wsHintInput`, renamed `#wsCustomInstrInput` to `AI Guidance`, removed `unit: 's'` on `wsDelayStepper`, cleaned `'Move / Delete Source Originals'`, added dark `color-scheme: dark` `<input type="date">` support, added `Auto-Detect Mature / Nudity` and `Editorial Content` switches + location/date fields, and enforced the mandatory Editorial Start guard in both `renderFooter()` and `handleStartBatch()`.
  - Expanded `tests/frontend/{pages_and_controls,ui_contracts_and_lint}.test.mjs` (`41` frontend tests passing), passed `.\scripts\check.ps1` (`[CHECK_OK]`), and verified live isolated Electron + FastAPI CDP checks (`[CDP_SMOKE_530_OK]`, `previewH === cardH === 224`, `errors: 0`).
- **Sub-Phase 5.31 (`389b206`)**:
  - Updated `frontend/services/validators.js`: added `VIDEO_EXTENSIONS` + MiriCanvas `'Video'` content type & `.mp4`/video auto-detection (`detectMiriCanvasContentType`), purged `'The Arts'` -> `'Arts'` in `SHUTTERSTOCK_IMAGE_CATEGORIES` (`26`) & `SHUTTERSTOCK_VIDEO_CATEGORIES` (`19`), added locale-independent Shutterstock editorial dateline helpers (`formatEditorialDateLabel`, `stripShutterstockEditorialPrefix`, `formatShutterstockEditorialDescription`), and wired `shutterstock_editorial_location`/`shutterstock_editorial_date` in `resolveItemPlatformMeta()`.
  - Polished `frontend/pages/results.js` & `frontend/styles/pages.css`: simplified `#resFooterSummary` to `Showing job #N · <shortFolder>`, removed duplicate `'filename'` from `CSV_LEFT_HEADERS`, redesigned Gallery List rows (`[Checkbox] [Thumb] [Filename + Status] [Title + Keywords] [Edit]` without `N kw`/size clutter) and Grid cards (single `.status-dot-badge` directly inside `.gallery-thumb-badges`, removing `.gallery-thumb-pill`), rendered live reversible Shutterstock CSV `Description` datelines, stripped leading datelines before patching raw SQLite `description`, and ensured toggling `Editorial` to `'no'` hides the dateline immediately.
  - Updated `frontend/components/item_detail_modal.js`, `frontend/styles/pages.css`, & `frontend/styles/components.css`: aligned Single-Item left `ASSET DETAILS` card with Preview Modal order, reorganized `buildPlatformMetaSectionHtml()` across Single & Bulk modals (`Row 1`: `.platform-meta-triple` `Adobe Stock`/`Depositphotos`/`MiriCanvas`; `Row 2`: full-width 2-row `Shutterstock` with `City, State / Country` + `Editorial Date` disabled when `Editorial === 'no'`; `Row 3`: `.platform-meta-pair` `123RF`/`Vecteezy`), and wired Bulk mixed-value detection & dirty patching.
  - Updated/expanded `tests/frontend/{pages_and_controls,ui_contracts_and_lint}.test.mjs` (`42` passing), ran `node --check`, passed `.\scripts\check.ps1` (`[CHECK_OK]` — `42` frontend tests, `161` pytest, Ruff & Electron clean), and verified live isolated Electron + FastAPI CDP (`[CDP_SMOKE_531_OK]`, `errors: 0`).
- **Sub-Phase 5.32 (`51ea581`)**:
  - Added strict zero legacy `"The Arts"` source guard across `backend/app/`, `frontend/`, and `electron/src/`, confirmed Addendum 8 test coverage (`43` frontend `node --test`, `161` backend `pytest`), synced docs, passed `.\scripts\check.ps1` + `.\scripts\build.ps1 -Clean`, and verified packaged CDP (`[CDP_SMOKE_532_DIST_OK]`).
- **Sub-Phase 5.33 (`d429f25`)**:
  - Restored physical `vecteezy_export.csv` to 6 columns (`["Filename", "Title", "Description", "Keywords", "License", "Id"]` writing `""` for `Id`, keeping UI preview at 5 data columns) and updated `docs/references/platform_csv_schemas.md`.
  - Parameterized `mark_job_csvs_dirty(job, platforms=...)` in `backend/app/services/csv_service.py`, added canonical `resolve_platform_meta_owner_and_value()`, and refactored `_mutate_item_fields()`, `_apply_item_patch()`, `bulk_patch_assets_endpoint()`, `delete_asset_endpoint()`, and `bulk_delete_assets_endpoint()` in `backend/app/api/jobs.py` to diff actual value changes and target only affected, extension-compatible platforms (preventing false dirty marks on full-payload Modal saves and no-op edits).
  - Exported `redactBridgeLogText()`, `filterBridgeStdoutForDebugLog()`, and `appendDailyDebugLog()` in `electron/src/main.ts`, redacting `?token=`, `Bearer`, `X-Bridge-Token`, `enc:v1:`, and API keys in `attachBridgeLogging()` / `app_debug.log` while deduplicating Python stdlib stdout lines already handled by `_RawDebugLogHandler`.
  - Verified Electron `typecheck` & `build`, `tests/frontend/preload_contract.test.mjs` (`4/4` passing), `pytest tests/backend/` (`163` passing), and Ruff lint (`All checks passed!`).
- **Sub-Phase 5.34 (`d40582f`)**:
  - Separated structural render (`lastQueueStructureKey`) from in-place row patching (`patchQueueRowsInPlace()`, `computeRowPatchSig()`, `createGlowElement()`) in `frontend/pages/workspace.js` so live `pipeline_step` updates during batch runs patch status badges/paths/`.is-running`/`.row-border-glow` without rebuilding `queueHost.innerHTML`, detaching thumbnails, or resetting perimeter sweep animations, with delegated row/checkbox/`dblclick` handlers resolving live records from `store`.
  - Cleaned up Results -> CSV view in `frontend/pages/results.js` and `frontend/styles/pages.css`: removed `#resCsvItemCount`, removed `[data-reveal-csv]` icon buttons from `.platform-toggle-card`, removed footer `N stale CSV` badge from `#resFooterBadges`, updated CSV hint text (`"Inline edits save to SQLite and mark affected CSVs as Needs Re-export"`), widened `.results-csv-layout` right sidebar to `360px`, and restructured `.platform-toggle-card` into clean 3-line non-truncated `.platform-card-left`/`.platform-card-info` + `.platform-card-status` cards.
  - Added `'category'`, `'categories'`, `'country'`, and `'contenttype'` to `CSV_LEFT_HEADERS` + `.csv-col-left` `.custom-select-trigger` alignment, switched `.csv-select-cell` `<td>` elements to `csv-col-left`, tightened `.csv-preview-table th, .csv-preview-table td` padding (`7px 4px`) / header letter-spacing (`0.03em`), and rebalanced Shutterstock `getPlatformColWidths()` to `['4%', '10%', '13%', '13%', '12%', '11%', '16%', '13%', '8%']` so all Shutterstock headers (`Editorial`, `Mature content`, `illustration`, `Action`) render unclipped.
  - Updated/expanded `tests/frontend/{pages_and_controls,ui_contracts_and_lint}.test.mjs` (`45` frontend `node --test` passing), verified `.\scripts\check.ps1` (`[CHECK_OK]`: `45` frontend tests, `163` pytest, Ruff & Electron `tsc` clean), and verified live isolated Electron + FastAPI CDP (`[CDP_SMOKE_534_OK]`, `0` errors).
- **Sub-Phase 5.35 (`ee6720e`)**:
  - Audited/expanded Addendum 9 suites (`tests/frontend/ui_contracts_and_lint.test.mjs` Addendum 9 contract guard + all-6-platform `colgroup` / centered-header assertions in `tests/frontend/pages_and_controls.test.mjs`, totaling `46` frontend `node --test` and `163` backend `pytest`).
  - Synchronized `DESIGN.md`, `docs/ARCHITECTURE.md` (including updated Vecteezy 6-col physical / 5-col UI contract, targeted dirty-CSV invalidation, bridge `?token=` log redaction/deduplication, and `5.34` UI behaviors), `docs/ROADMAP.md` (`Phase 5` `[COMPLETE]`, `Phase TBD` `[DEFERRED]`), `docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, and `docs/agent-logs/2026-12-02.md`.
  - Passed full `.\scripts\check.ps1` (`[CHECK_OK]`), ran `.\scripts\build.ps1 -Clean` cleanly (`dist/setup.exe`, `dist/RJ Auto Metadata-Portable-4.0.0-dev.0-x64.exe`, `dist/win-unpacked/RJ Auto Metadata.exe`, `releases/v4.0.0-dev.0.zip`), and verified packaged `dist/win-unpacked/RJ Auto Metadata.exe` via isolated Chromium CDP smoke (`[CDP_SMOKE_535_DIST_OK]`, `0` console/runtime/CSP errors, `0` unredacted `?token=` leaks, `0` duplicate `[bridge:stdout]` `uvicorn.error` lines).
- **Sub-Phase 5.36 (`8685d94`)**:
  - Added `JobLog` (`job_logs` SQLite table with `ON DELETE CASCADE`), non-blocking daemon writer + `flush_db_log_queue()` in `backend/app/core/logger.py` (hooked into `_shutdown_runtime()` and `delete_job_endpoint()`), `JobLogEntryOut`/`JobLogsResponse` in `schemas.py`, and authenticated `GET /api/logs` + `GET /api/jobs/{job_id}/logs` (`backend/app/api/logs.py`, `jobs.py`, `main.py`) with chronological ordering and legacy disk `*_<uid8>.log` fallback.
  - Added `Settings.cache_dir` (`%LOCALAPPDATA%\.rjautometadata\cache`), migrated thumbnail storage to `cache/thumbs/` immune to `cleanup_stale_temp_dirs()`, standardized canonical `560px` master JPEG caching (`CANONICAL_THUMB_SIZE_PX = 560`) with bounded LRU disk eviction (`THUMB_CACHE_MAX_FILES` / `THUMB_CACHE_MAX_BYTES`), added fast direct-JPEG Ghostscript thumbnail args (`build_ghostscript_thumbnail_args()` + `rasterize_eps_ai_to_thumbnail_jpg()`), added bounded `resvg_py` dimension scaling (`_parse_svg_dimensions()`), and wired `seed_thumbnail_from_preview()` into `pipeline_service.py` for both `source_path` and post-EXIF `output_path`.
  - Expanded backend unit/integration coverage (`165` `pytest` passing, Ruff clean).
- **Sub-Phase 5.37 (`dcbf354`)**:
  - Updated `PLATFORM_SUPPORTED_EXTENSIONS["vecteezy"]` strictly to `{".eps", ".jpg", ".jpeg", ".png", ".psd", ".mov", ".mp4"}` across `csv_service.py`, `validators.js`, `docs/references/platform_csv_schemas.md`, and impacted tests while keeping the 14-extension Depositphotos matrix intact.
  - Added full `.psd` support across `media_prep_service.py` (`IMAGE_EXTENSIONS`, `img.load()` + `PSD_PREP_FAILED`, 16-bit normalization), `exif_service.py` (`psd_xmp` profile, `8BPS` magic header check, `-m` retry, `docs/references/exiftool_format_matrix.md`), `validators.js` (`22` `MEDIA_EXTENSIONS`), and `electron/src/main.ts` (`DEFAULT_MEDIA_EXTENSIONS` + `ALLOWED_OPEN_FILE_EXTENSIONS`).
  - Added `scripts/sync_version.py` (`semver_to_pep440()`, `--check` integrated into `scripts/check.ps1` & `scripts/build.ps1`), dynamic runtime version resolution (`backend/app/core/config.py:resolve_app_version()`, `electron/src/main.ts` `RJ_APP_VERSION` env injection, `frontend/index.html` + `frontend/state.js` + `frontend/app.js`), and updated `docs/GIT_POLICY.md` Section 7.B.
  - Passed full `.\scripts\check.ps1` (`[CHECK_OK]`: `sync_version.py --check`, Electron `tsc` + build, `46` frontend `node --test`, `168` backend `pytest`, Ruff lint, git hygiene clean).
- **Sub-Phase 5.38 (`2fa3038`)**:
  - Added `getLogs()` and `getJobLogs()` in `frontend/services/api_bridge.js`, `mergeLogs()` + chronological deduplication across DB hydration and live WebSocket `log`/`connected` events in `frontend/state.js`, and async hydration on mount / `#logsJobSelectHost` changes in `frontend/pages/logs.js` (with empty-state copy `'No logs match the active filters yet.'`).
  - Exported `CANONICAL_THUMB_SIZE = 560` in `frontend/services/thumbnail_loader.js` and standardized thumbnail requests across `frontend/pages/workspace.js`, `frontend/pages/results.js`, `frontend/components/workspace_preview_modal.js`, and `frontend/components/item_detail_modal.js` to share backend `cache/thumbs/` canonical master entries.
  - Tuned Depositphotos colgroup widths (`['4%', '15%', '27%', '25%', '10%', '11%', '8%']`), relocated `#resVideoCsvNote` into `<aside class="card">` between `#resPlatformList` and `#resSelectedPlatSummary`, removed user-facing `"SQLite"` copy across `frontend/pages/results.js` and `frontend/pages/settings.js`, and centered `.toast` icon/text/close button styling in `frontend/components/toast.js` + `frontend/styles/components.css`.
  - Upgraded `openItemDetailModal()` in `frontend/components/item_detail_modal.js` with `dirtyFields` + `dirtyPlatformMeta` tracking so autosave and `re_embed_exif` PATCH requests send only modified fields and roll back dirty markers cleanly on failure.
  - Expanded `tests/frontend/pages_and_controls.test.mjs`, passed `node --check`, `.\scripts\check.ps1` (`[CHECK_OK]`: `47` frontend `node --test`, `168` backend `pytest`, Ruff & Electron `tsc` clean), and live isolated dev CDP smoke (`[CDP_SMOKE_538_OK]`, `0` errors).
- **Sub-Phase 5.39 *(this commit)***:
  - Expanded Addendum 10 regression suites across `tests/frontend/ui_contracts_and_lint.test.mjs` (zero user-facing `"SQLite"` copy, dynamic SemVer shell, centered toasts, sidebar `#resVideoCsvNote`, `CANONICAL_THUMB_SIZE = 560`, `dirtyFields`, Vecteezy 7 formats + `.psd`), `tests/frontend/state_and_bridge.test.mjs` (`ApiBridge.getLogs`/`getJobLogs`, `AppStore.mergeLogs` chronological dedup, `ThumbnailLoader` `560px` default), and `tests/backend/integration/test_phase5_studio_api.py` (`.psd` `/inspect-sources` + Vecteezy export + single-item `vecteezy_license` PATCH leaving `adobe_stock` and `shutterstock` clean).
  - Synchronized `DESIGN.md` and `docs/{ARCHITECTURE,ROADMAP,CURRENT_STATE,HANDOFF,agent-logs/2026-12-02}.md` (`Phase 5` `[COMPLETE]`, `Phase TBD` `[DEFERRED]`).
  - Passed full `.\scripts\check.ps1` (`[CHECK_OK]`: `[VERSION_OK]`, Electron `tsc` + build, `49` frontend `node --test`, `169` backend `pytest`, Ruff clean), ran `.\scripts\build.ps1 -Clean` cleanly (`dist/setup.exe`, `dist/RJ Auto Metadata-Portable-4.0.0-dev.0-x64.exe`, `dist/win-unpacked/RJ Auto Metadata.exe`, `releases/v4.0.0-dev.0.zip`), and verified packaged binary via isolated Chromium CDP (`[CDP_SMOKE_538_DIST_OK]`, `0` console/runtime/CSP errors).

---

## 7. Immediate Next Step

- Await owner review/merge of `task/electron-vanilla-ui` into `dev`, or explicit instruction to initiate deferred `Phase TBD` (`4.0.0` release prep).

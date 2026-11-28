# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-28*  
*Active Branch: `task/electron-vanilla-ui`*  
*Current Milestone: Phase 6 In Progress — Sub-Phase 6.1 Complete on `task/electron-vanilla-ui` (Scripts, Legacy Removal, PyInstaller & Installer Pipeline)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[COMPLETE]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[COMPLETE]` (`Sub-Phase 1.1` `[COMPLETE]`, `Sub-Phase 1.2` `[COMPLETE]`, `Sub-Phase 1.3` `[COMPLETE]`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[COMPLETE]` (`Sub-Phase 2.1` `[COMPLETE]`, `Sub-Phase 2.2` `[COMPLETE]`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[COMPLETE]` (`Sub-Phase 3.1` `[COMPLETE]`, `Sub-Phase 3.2` `[COMPLETE]`, `Sub-Phase 3.3` `[COMPLETE]`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[COMPLETE]` (`Sub-Phase 4.1` `[COMPLETE]`, `Sub-Phase 4.2` `[COMPLETE]`)
- **Phase 5 — Electron Shell & Zero-Build Vanilla ESM Frontend**: `[COMPLETE]` (`Sub-Phase 5.1` `[COMPLETE]`, `Sub-Phase 5.2` `[COMPLETE]`, `Sub-Phase 5.3` `[COMPLETE]`, `Sub-Phase 5.4` `[COMPLETE]`)
- **Phase 6 — Packaging, Licensing & v4.0.0 Release Readiness**: `[IN_PROGRESS]` (`Sub-Phase 6.1` `[COMPLETE]` on `task/electron-vanilla-ui`, `Sub-Phase 6.2` `[PLANNED]`)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Active Integration (`74549d0`) | Integration branch with Phases 0, 1, 2, 3, and 4 merged `--no-ff` |
| `task/electron-vanilla-ui` | Active | Phase 5: Electron Shell & Zero-Build Vanilla ESM Frontend (branched from `dev`) |
| `legacy` | Archive (`4c9d519`) | Read-only v3.12.3 archive branch (preserves AGPL-3.0 codebase & legacy docs; pending owner push) |

*(Note: 14 merged historical `task/*` branches and local `pr-4`/`pr-5` remain awaiting owner pruning; remote pushes await owner instruction.)*

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `legacy` archived at `4c9d519`; `.gitattributes`, anchored `.gitignore`, `LICENSE` (MIT), `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; `sample_files/`, `licenses/`, and legacy analysis docs removed from v4 branch | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-28.md` (`ADR-001`..`ADR-008` resolved/accepted) | Full English zero-emoji governance suite + formal ADRs + platform CSV & ExifTool specs | `[COMPLETE]` |
| **Baseline Characterization Tests** | `tests/backend/conftest.py` + `tests/backend/unit/{test_categories_baseline,test_csv_schemas_baseline,test_sanitizers_baseline}.py` (`86 passed`) + `tests/api/` (`13 passed`) | Offline golden-master `pytest` suite locking categories, 6 CSV schemas & sanitizers | `[COMPLETE]` |
| **Legacy Runtime (`src/`, `main.py`)** | Superseded `src/`, `main.py`, `requirements.txt`, `run_*`, `setup_*`, `tests/api/`, and `tests/backend/unit/test_*_baseline.py` deleted in `6.1` (preserved read-only on `legacy` `4c9d519`) | Replaced cleanly by `backend/`, `electron/`, `frontend/` and deleted in Sub-Phase `6.1` | `[COMPLETE]` |
| **Packaging, Scripts & Licenses (`scripts/`, `THIRD_PARTY_LICENSES.md`)** | `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`, PyInstaller `--onedir` `backend/run.py`, and `electron-builder` NSIS/Portable/ZIP pipeline verified (`dist/win-unpacked/` CDP smoke passed `0` errors) | Unified v4 dev/app launchers, offline verifier, PyInstaller + NSIS/Portable build, clean `THIRD_PARTY_LICENSES.md` | `[COMPLETE]` |
| **FastAPI Backend (`backend/`)** | `backend/run.py`, `app/{main.py,core/{config,security,logger,errors,provider_presets,ai_client,ai_prompt,sanitizer}.py,data/tools_manifest.json,db/{models,database}.py,schemas/schemas.py,api/{health,settings,providers,system,folders,jobs,exports}.py,services/{dependency_service,provider_service,media_prep_service,exif_service,category_service,csv_service,pipeline_service,queue_service}.py}` implemented (`X-Bridge-Token` auth, strict CORS, SSRF guard, redacted `logs/YYYY-MM-DD/`, SQLite WAL DB, `compute_job_rollup()`, additive `cancelled_items` migration & crash recovery, startup stale temp cleanup, masked settings API + `enc:v1:` + clamped legacy importer, manifest-driven tool discovery & SHA-256 verified installer, universal async OpenAI-compat vision client, 4-tier catalog filter, `Retry-After` key rotator, stateless prompt engine & sanitizer, single-pass `1024px/q82` media prep, declarative ExifTool embedder & pipe-safe `-stay_open` worker, AI-first category resolver & 6-platform CSV exporter, Curator-style `QueueService` + non-destructive `PipelineService`, 3-failure & fatal-auth circuit breaker, Graceful/Force Stop, partial retry, folder/inventory validation, paginated jobs/assets CRUD, CSV export API, and job-scoped `/ws/jobs` + `/ws/jobs/{job_id}` WebSocket streams) | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + universal AI gateway + media/EXIF/CSV/queue | `[COMPLETE]` |
| **Electron & Vanilla ESM UI (`electron/`, `frontend/`)** | `electron/package.json`, `electron/tsconfig.json`, `electron/src/{main,preload}.ts`, `resources/icons/{app.ico,app.png}`, complete `frontend/` SPA (`index.html`, `@layer` CSS, bundled fonts, shared components, `ApiBridge`, `BridgeWsClient`, `AppStore`, `AppRouter`, `Workspace`, `Results`, `Settings`), and `tests/frontend/` (`16 passed` via `node --test`) complete | Hardened Electron shell + Raycast Dark Precision Zero-Build ESM (`Workspace`, `Results`, `Settings`) | `[COMPLETE]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (MIT, `ADR-007`), `README.md` (v3.12.3, refreshed in Phase 6.2), `CHANGELOG.md`, `CONTRIBUTING.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md` (`ADR-001`..`ADR-008` accepted), `references/platform_csv_schemas.md`, `references/exiftool_format_matrix.md`, `agent-logs/2026-11-28.md`.
- **Archived on `legacy` (`4c9d519`)**: `docs/ANALISYS_REFACTORING.md`, `docs/CODEBASE_ANALYSIS.md`, v3.12.3 `AGPL-3.0` snapshot.
- **Backend, Desktop Shell & Test Suites**: `backend/`, `electron/`, `frontend/`, `tests/{backend,frontend}/`, `assets/` (pending `README.md` refresh in `6.2`), `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}`, `THIRD_PARTY_LICENSES.md`.
- **Gitignored Local Folders & Build Outputs (Not Committed)**: `bahan/`, `scratch/`, `tools/`, `installers/`, `dist_nuitka/`, `dist/`, `releases/`, `backend/{build,dist}/`, `setup.iss`, `v3.*/`, `v.3.12.1/`, `*.zip`.

---

## 5. What Does NOT Exist Yet

- `4.0.0` stable version sync across manifests & refreshed `README.md` / `CHANGELOG.md` / `CONTRIBUTING.md` (`Sub-Phase 6.2`).

---

## 6. Testing & Build Verification Status

- **Sub-Phase 0.1 (`8f35c03`)**: `git ls-files -i -c --exclude-standard` empty; `backend/pyproject.toml` (`TOML_OK`) & `package.json` (`JSON_OK`) parsed; `pytest tests/api/ -v` (`13 passed`); `git status -sb` clean.
- **Sub-Phase 0.2 (`d670b7c`)**: `14` governance/spec files verified (`0` broken relative links, `0` native emoji).
- **Sub-Phase 0.3 (`238450d`)**: `pytest tests/backend/unit/ -v` (`86 passed`) and `pytest tests/api/ -v` (`13 passed`); `git ls-files -i -c --exclude-standard` empty; zero native emoji & valid links across all docs and tests (`BROKEN_LINKS: []`, `EMOJI_HITS: []`).
- **Phase 0 Tooling Remediation (`3133584`)**: Provisioned `.venv` via `uv`, aligned `package.json` `test:backend` with `.\\.venv\\Scripts\\pytest`, added `legacy-baseline` optional extra in `backend/pyproject.toml`; `.\.venv\Scripts\pytest tests/backend/ tests/api/ -q` (`99 passed`).
- **Sub-Phase 1.1 (`ff15808`)**: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`132 passed` = `99` baseline + `33` Sub-Phase `1.1`), `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/` (`All checks passed`).
- **Sub-Phase 1.2 (`a99f208`)**: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`138 passed` = `132` + `6` DB/settings/crash-recovery tests), `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/` & `.\.venv\Scripts\ruff check backend/app/` (`All checks passed`).
- **Sub-Phase 1.3 (`5715d07`)**: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`146 passed` = `138` + `8` dependency discovery/SHA-256/Zip-Slip/409 tests), `.\.venv\Scripts\ruff check --config backend/pyproject.toml backend/ tests/backend/` & `.\.venv\Scripts\ruff check backend/app/` (`All checks passed`).
- **Phase 1 Post-Audit Polish (`07e41d1`)**: Added `backend/app/data/tools_manifest.json`, companion `sha256_url` support, Ghostscript Option A silent `.exe` installer (`/S /D=`), legacy numeric import clamping, and single-line `<= 72` char commit policy in `AGENTS.md`/`GIT_POLICY.md` (`149 passed`).
- **Phase 0-1 Audit Fixes (`56c8f2b`)**: Hardened non-secret field preservation, legacy `priority` alias & empty numeric import handling, non-canonical IPv4 SSRF literals, live download DNS rebinding checks, and roadmap sync (`158 passed`).
- **Sub-Phase 2.1 (`073748a`)**: Implemented `errors.py`, `provider_presets.py`, `ai_client.py`, `provider_service.py`, `api/providers.py`, and `tests/backend/unit/test_ai_client.py` (`171 passed`, Ruff `All checks passed`).
- **Sub-Phase 2.2 (`5be72be`)**: Implemented `ai_prompt.py`, `sanitizer.py`, and `tests/backend/unit/test_ai_prompt_and_sanitizer.py`; `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`186 passed`), Ruff `All checks passed`.
- **Phase 0-2 Verification Hardening (`7eac9f3`)**: Hardened cross-origin redirect header stripping and `json_object` HTTP 400 healing in `ai_client.py`, `.staging_install_*` cleanup on installer failure in `dependency_service.py`, and legacy `embedding` boolean/case normalization in `settings.py`; `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`187 passed`), Ruff `All checks passed`.
- **Sub-Phase 3.1 (`7be3214`)**: Implemented `backend/app/services/media_prep_service.py` and `tests/backend/unit/test_media_prep_service.py`; `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`192 passed`), Ruff `All checks passed`.
- **Sub-Phase 3.2 (`0b09e77`)**: Implemented `backend/app/services/exif_service.py` and `tests/backend/unit/test_exif_service.py`; `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`203 passed`), Ruff `All checks passed`.
- **Sub-Phase 3.3 (`534dffd`, merged `dcb0d22`)**: Implemented `category_service.py`, `csv_service.py`, `country_123rf` schema setting, and `tests/backend/unit/test_category_and_csv_service.py`; `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`206 passed`), Ruff `All checks passed`.
- **Phase 0-3 Verification Fixes (`11a5d85`)**: Wired startup `cleanup_stale_temp_dirs()` in `main.py`, added `Job.cancelled_items` + additive SQLite migration + recovery recount, hardened `ExifToolWorker` broken-pipe & `resvg-py` runtime exceptions, and aligned `package.json` `test:backend` with `-c backend/pyproject.toml` (`209 passed`, Ruff `All checks passed`).
- **Sub-Phase 4.1 (`9019545`)**: Implemented `compute_job_rollup()` (`models.py`), `pipeline_service.py`, `queue_service.py`, shutdown wiring in `main.py`, and `tests/backend/unit/test_queue_and_pipeline.py`; `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`214 passed`), Ruff `All checks passed`.
- **Sub-Phase 4.2 (`777d1d3`, merged `74549d0`)**: Implemented Phase 4 schemas (`schemas.py`), routers (`folders.py`, `jobs.py`, `exports.py`, `system/validate-folders`), job-scoped `/ws/jobs` + `/ws/jobs/{job_id}` (`health.py`), app router wiring (`main.py`), and `tests/backend/integration/test_phase4_api_and_ws.py`; `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ tests/api/ -v` (`217 passed`), Ruff `All checks passed`.
- **Phase 0-4 Verification Fixes (`5130d9c`)**: Fixed `QueueService._load_effective_config()` & `run_job()` so `retry-failed` overrides take precedence over stale `job.provider`/`job.model`, synced `model` from `selected_model_by_provider` on partial provider-switch `PUT /api/settings`, updated `docs/ROADMAP.md` Phase 4 status to `[COMPLETE]`, and added regression tests (`218 passed`, Ruff `All checks passed`).
- **Sub-Phase 5.1 (`1fa3427`)**: Scaffolded `electron/{package.json,tsconfig.json,src/{main,preload}.ts}` and `resources/icons/{app.ico,app.png}`, un-ignored `tsconfig.json` in `.gitignore`, installed workspace packages (`pnpm-lock.yaml`); `pnpm --filter @rj-auto-metadata/electron run typecheck` and `build` exited 0.
- **Sub-Phase 5.2 (`607e5f0`)**: Scaffolded `frontend/` (`index.html`, `@layer` CSS `tokens/reset/layout/components/pages`, bundled local `Inter`/`JetBrains Mono`/`Plus Jakarta Sans` fonts + `logo_rj.png`, `icons.js`, `custom_select.js`, `custom_controls.js`, `toast.js`, `item_detail_modal.js`, `validators.js`, `api_bridge.js`, `ws_client.js`, `state.js`, `router.js`, `app.js`, shell `pages/`); `node --check` passed on `14` JS files and Electron CDP smoke launch (`app://rjam/index.html`) passed with `0` console/CSP errors.
- **Sub-Phase 5.3 (`1120a8d`)**: Implemented full `frontend/pages/{workspace,results,settings}.js` (and synchronized bootstrap ordering in `frontend/app.js`); `node --check` passed on `14` JS files and live Electron + FastAPI CDP smoke check verified `9` providers, custom URL preservation across provider switch, `exiftool`/`ghostscript`/`ffmpeg` tool rows, PNG folder preflight inventory, `Priority` bounds toggle, `6` CSV platform rows, and `0` console/CSP errors.
- **Sub-Phase 5.4 (`d21ad7f`)**: Added `tests/frontend/{_dom_shim,state_and_bridge.test,preload_contract.test,pages_and_controls.test,ui_contracts_and_lint.test}.mjs`; complete verification matrix passed (`tsc --noEmit` & Electron build exit 0, `node --test tests/frontend/*.test.mjs` `16 passed`, `pytest` `218 passed`, Ruff `All checks passed`, `git ls-files -i` empty).
- **Sub-Phase 6.1 *(this commit)***: Deleted legacy `src/`, `main.py`, `requirements.txt`, `run_*`, `setup_*`, `tests/api/`, `tests/backend/unit/test_*_baseline.py` and `legacy-baseline` deps; updated `backend/run.py` for PyInstaller; created `scripts/{dev.ps1,app.ps1,app.bat,check.ps1,build.ps1,generate_licenses.py}` and `THIRD_PARTY_LICENSES.md`; verified `scripts/dev.ps1 -SmokeTest` (`[SMOKE_OK]`), `scripts/check.ps1` (`16` frontend + `119` backend + Ruff clean), full `scripts/build.ps1 -Clean` (`dist/setup.exe`, portable exe, `releases/v4.0.0-dev.0.zip`, `0` forbidden tools/secrets), and packaged `dist/win-unpacked/RJ Auto Metadata.exe` CDP smoke test (`0` console/CSP errors).

---

## 7. Immediate Next Step

- Owner UI/UX & behavior testing using `.\scripts\app.ps1`, `scripts\app.bat`, `.\scripts\dev.ps1`, or packaged `dist\win-unpacked\RJ Auto Metadata.exe` on `task/electron-vanilla-ui`, followed by any requested revisions before **Sub-Phase 6.2** (`4.0.0` release sync & docs).

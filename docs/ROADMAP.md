# Project Roadmap — RJ Auto Metadata v4

This document tracks the **v4 Electron + Zero-Build Vanilla ESM + FastAPI + SQLite Rebuild** and post-release maintenance waves across Phases 0-8+, following the mandatory `1 Sub-Phase = 1 Commit` discipline with inline documentation updates.

---

## Milestone Overview

| Phase | Branch (`dev` base) | Scope Summary | Status |
| :---: | :--- | :--- | :---: |
| **Phase 0** | `task/repo-cleanup-governance` | Git hygiene, governance suite, `DESIGN.md`, ADRs, platform specs & golden-master baseline tests | `[COMPLETE]` |
| **Phase 1** | `task/backend-core-foundation` | FastAPI bridge, `X-Bridge-Token`, SSRF guard, secret-redacting logger, SQLite WAL & on-demand tool downloader | `[COMPLETE]` |
| **Phase 2** | `task/ai-gateway-sanitizer` | Universal OpenAI-compat vision client, 4-tier catalog filter, key rotator, prompt engine & sanitizer | `[COMPLETE]` |
| **Phase 3** | `task/media-metadata-pipeline` | Single-pass `1024px/q82` media prep, `resvg-py`, declarative ExifTool embedder, AI-first categories & 6-platform CSV exporter | `[COMPLETE]` |
| **Phase 4** | `task/queue-orchestrator-ws` | Curator-style `QueueService`, non-destructive pipeline, 3-failure circuit breaker, Graceful/Force Stop, REST & `/ws/jobs` | `[COMPLETE]` |
| **Phase 5** | `task/electron-vanilla-ui` | Hardened Electron shell, PyInstaller/electron-builder pipeline (`5.5`), Addendum 4 (`5.6`-`5.10`), Addendum 5 (`5.11`-`5.16`), Addendum 6 (`5.17`-`5.22`), Addendum 7 (`5.23`-`5.27`), Addendum 8 (`5.28`-`5.32`), Addendum 9 (`5.33`-`5.35`), Addendum 10 (`5.36`-`5.39`), and Addendum 11 (`5.40`-`5.42`) | `[COMPLETE]` |
| **Phase 6** | `task/packaging-release` | Pre-release hardening, cleanup & `v4.0.0` release readiness (`6.1`-`6.10`) | `[COMPLETE]` |
| **Phase 7** | `task/hotfix-stability-data-safety` | `v4.0.1` immediate hotfix patch: crash recovery, data safety & confirmed user bugs (`7.1`-`7.6`) | `[COMPLETE]` |
| **Phase 8** | `task/security-electron-hardening` | `v4.0.2` security, Electron lifecycle & active-job locking patch (`8.1`-`8.5`) | `[COMPLETE]` |

---

## Phase Breakdown

### Phase 0: Git Hygiene, Governance & Characterization Baseline (`task/repo-cleanup-governance`) `[COMPLETE]`

#### Sub-Phase 0.1 — `chore(repo): clean baseline, fix gitignore/eol, and scaffold workspace` `[COMPLETE]`
- [x] Create `task/repo-cleanup-governance` from `dev` (`017c2d8`); create local `legacy` archive branch from `main` (`4c9d519`) while leaving remote push/pruning (`origin/task/*`) for owner confirmation.
- [x] Restore `.gitattributes` and replace `.gitignore` (root-anchored `/v[0-9]*/`, `/v.[0-9]*/`, `/tools/`, `/installers/`, `*config*.json`, `safe_storage*.bin`; eliminating unanchored `v*/` match on `src/processing/vector_processing/`).
- [x] Remove bloated tracked `sample_files/` (77 MB) and stale `licenses/` (94 template files) via `git rm -r`.
- [x] Scaffold root `package.json`, `pnpm-workspace.yaml`, and `backend/pyproject.toml`.
- [x] Gate: `git ls-files -i -c --exclude-standard` returns empty; `backend/pyproject.toml` & `package.json` parse cleanly; `pytest tests/api/` passes (`13/13`).

#### Sub-Phase 0.2 — `docs(governance): mirror RJ governance docs, DESIGN.md, and v4 ADRs` `[COMPLETE]`
- [x] Mirror & adapt `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/DOCS_STYLE.md`, `docs/GIT_POLICY.md`, `docs/INDEX.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, and `docs/agent-logs/`.
- [x] Archive legacy `docs/ANALISYS_REFACTORING.md` & `docs/CODEBASE_ANALYSIS.md` onto `legacy` (`git rm` on v4 branch); add `docs/references/platform_csv_schemas.md` and `docs/references/exiftool_format_matrix.md`.
- [x] Switch v4 `LICENSE` to MIT (`ADR-007`), finalize Depositphotos 5-col & Shutterstock `RJ_AIO_Metadata` 26/19 specs (`ADR-006`), and record `ADR-001`..`ADR-008` in `docs/DECISIONS.md`.
- [x] Gate: All internal markdown links valid, zero native emoji across governance docs.

#### Sub-Phase 0.3 — `test(baseline): add golden-master tests for categories, csv schemas, and sanitizers` `[COMPLETE]`
- [x] Build initial `tests/backend/unit/` characterization `pytest` suites locking Adobe Stock 21 categories, Shutterstock 26/20 image & 19 video categories, all 6 platform CSV schemas/headers/caps, and keyword/title sanitization invariants before rewriting backend modules.
- [x] Gate: `pytest tests/backend/unit/` passes with 0 failures + inline docs updated & committed.

---

### Phase 1: Backend Core, Security, Persistence & On-Demand Tools (`task/backend-core-foundation`) `[COMPLETE]`

#### Sub-Phase 1.1 — `feat(core): add FastAPI app, bridge auth, SSRF guard, and date logger` `[COMPLETE]`
- [x] Implement `backend/app/main.py`, unauthenticated `GET /health`, per-launch `X-Bridge-Token` middleware + WebSocket token validation, `core/security.py` with `validate_ai_base_url` SSRF/redirect/private-IP guard, and date-foldered secret-redacting `core/logger.py` (`logs/YYYY-MM-DD/`); omit GA4 telemetry completely.
- [x] Gate: `pytest` passes for `/health`, `401`/`403` bridge auth, SSRF blocked hosts/ports/redirects, and log secret redaction + inline docs updated & committed.

#### Sub-Phase 1.2 — `feat(db): add SQLite WAL persistence, masked settings API, and crash recovery` `[COMPLETE]`
- [x] Implement SQLite WAL models (`jobs`, `job_items`, `settings`) in `backend/app/db/`, startup crash recovery resetting stale `running` jobs/items to `interrupted`/`failed`, `GET/PUT /api/settings` with `safeStorage` `enc:v1:...` opaque ciphertext support + masked key responses + opt-in legacy `config.json` importer, dropping dead `processed_cache.json`, `completion_counter`, and cwd fallback writes.
- [x] Gate: `pytest` passes for schema creation, WAL mode, key masking, settings round-trip, and stale-job crash recovery + inline docs updated & committed.

#### Sub-Phase 1.3 — `feat(tools): add on-demand runtime downloader for ExifTool, Ghostscript, and FFmpeg` `[COMPLETE]`
- [x] Implement `services/dependency_service.py` + `GET /api/system/dependencies`, `GET /api/system/downloads/status`, `POST /api/system/tools/{tool}/download` (`409 Conflict` lock, SHA-256 verification, install into `%LOCALAPPDATA%/RJ Auto Metadata/tools/`, `PATH`-first discovery, zero bundled CLI binaries).
- [x] Gate: `pytest` passes for `PATH`/AppData tool detection, mocked download + SHA-256 verification, and `409` lock conflict + inline docs updated & committed.

---

### Phase 2: Universal AI Gateway, Prompt Engine & Sanitizer (`task/ai-gateway-sanitizer`) `[COMPLETE]`

#### Sub-Phase 2.1 — `feat(ai): build universal OpenAI-compat vision client, catalog filter, and key rotator` `[COMPLETE]`
- [x] Implement single async vision gateway `core/ai_client.py` + `services/provider_service.py` (`GET /api/providers`, `POST /api/providers/models`, `POST /api/providers/verify-keys`) replacing all 8 `*_api.py` modules and `provider_manager.py`: 8 built-in presets + `Custom`, zero hardcoded fallback model IDs (`MODEL_SELECTION_REQUIRED`), multi-image frame payloads for video, self-healing HTTP `400` parameter retry, `429`/`5xx` `Retry-After` per-key cooldown rotation, fast-fail `401`/`402`/`403`/`404`, 4-tier vision model filter, OpenRouter attribution headers, and unified HTTP-code key checker.
- [x] Gate: Mock-transport `pytest` passes for 400 self-heal, 429 key rotation, 401/404 fast-fail, multi-frame video payload, async key verification, and 4-tier `/models` filtering + inline docs updated & committed.

#### Sub-Phase 2.2 — `feat(ai): port AIO prompt engine, sanitizer, and case-insensitive JSON normalizer` `[COMPLETE]`
- [x] Port prompt engine and sanitizer into `core/ai_prompt.py` & `core/sanitizer.py`: wire all Advanced prompt controls end-to-end (`hint`, `custom_instruction`, `inject_keywords`, `title_min_words`, `title_max_chars`, `desc_min_words`, `desc_max_chars`, `keyword_count`), fix `'Sports/Recreaction'` typo, add case-insensitive JSON key normalization + fence/reasoning/partial-JSON salvage, word-boundary `smartClamp` (fixing early-period truncation), trademark/spam/Vecteezy-only keyword filters, case-insensitive tag dedup, and Unicode+Windows-reserved-name filename sanitizer.
- [x] Gate: `pytest` passes for prompt override wiring, malformed/capitalized JSON parsing, `smartClamp`, trademark/Vecteezy filters, and reserved Windows filenames (`CON`/`NUL`) + inline docs updated & committed.

---

### Phase 3: Media Prep, ExifTool Embedding, Categories & CSV Export (`task/media-metadata-pipeline`) `[COMPLETE]`

#### Sub-Phase 3.1 — `feat(media): build single-pass media prep with 1024px vision resize, resvg-py, and video frames` `[COMPLETE]`
- [x] Implement `services/media_prep_service.py`: raise vision preview from `300px/q20` to `1024px/q82` single-pass (no double compression), replace `CairoSVG + svglib + GTK3` with `resvg-py` (no external URI fetches), enforce `-dSAFER`, `--`, and bounded timeout on Ghostscript `.eps`/`.ai` rasterization, implement multi-frame video sampling via FFmpeg (or OpenCV fallback), and use per-job scoped `temp_dir` with `try/finally` cleanup.
- [x] Gate: `pytest` with tiny synthetic `.jpg`, `.png`, `.svg`, `.eps`, `.mp4` fixtures verifies output dimensions/quality, `-dSAFER`/`--` args, SVG external-URL blocking, and temp cleanup + inline docs updated & committed.

#### Sub-Phase 3.2 — `feat(metadata): rebuild declarative ExifTool embedder with bounded worker` `[COMPLETE]`
- [x] Implement `services/exif_service.py` with declarative `EMBED_PROFILES` matrix (`.jpg/.jpeg` XMP+IPTC, `.png` optional XMP or CSV-only per setting, `.ai` XMP, `.eps` PostScript/XMP without JPEG EXIF tags, `.mp4/.mov` QuickTime/XMP, `.svg/.mkv/.avi/.flv/.wmv` explicit `skipped_unsupported`), persistent `-stay_open True -@ -` worker (or bounded `asyncio` subprocess with `--` + timeout + process-tree kill), and zero `sqlalchemy`/`gemini_api` imports.
- [x] Gate: `pytest` verifies exact ExifTool arg lists per extension, unsupported-format skip without spawning process, timeout/cancel kill, and IPTC char caps + inline docs updated & committed.

#### Sub-Phase 3.3 — `feat(export): rebuild 6-platform CSV exporter and AI-first category resolver` `[COMPLETE]`
- [x] Port Adobe Stock (`1..21` CSV IDs) and Shutterstock (image/video allowlists) into `services/category_service.py` using AI-predicted category first with weighted-keyword fallback; build `services/csv_service.py` using `csv.writer` for all 6 platforms (`Adobe Stock`, `Shutterstock`, `123RF`, `Vecteezy`, `Depositphotos`, `Miri Canvas`), surfaced write/lock errors, atomic write/export from SQLite `job_items`, and CSV `Title` decoupled from filesystem rename.
- [x] Gate: `pytest` verifies all 6 platform CSV headers, quoting, limits, vector `illustration="yes"`, AI-first category fallback, and surfaced `PermissionError` + inline docs updated & committed.

---

### Phase 4: Queue Service, Orchestrator, Stop & WebSocket API (`task/queue-orchestrator-ws`) `[COMPLETE]`

#### Sub-Phase 4.1 — `feat(queue): implement Curator-style job queue, non-destructive pipeline, and circuit breaker` `[COMPLETE]`
- [x] Implement `services/queue_service.py` + `services/pipeline_service.py` replacing `batch_processing.py` and `stop_flag.py`: typed `ItemStatus` enum (`pending`/`running`/`completed`/`failed`/`skipped`/`cancelled`), non-destructive copy default (opt-in `"Move/Delete originals"` only after verified file + DB + CSV commit), 3-consecutive-failure & fatal-auth circuit breaker, two-stage Graceful/Force Stop cancelling `asyncio` tasks + child processes cleanly, and partial retry of failed items.
- [x] Gate: `pytest` verifies circuit breaker trip after 3 consecutive/fatal errors, graceful vs force stop status accounting, non-destructive default, and partial retry + inline docs updated & committed.

#### Sub-Phase 4.2 — `feat(api): wire jobs, assets, folder validation, and WebSocket progress stream` `[COMPLETE]`
- [x] Implement FastAPI routers (`jobs`, `assets`, `exports`, `system/validate-folders` with output writability + media inventory preflight) and `WS /ws/jobs` streaming structured per-file state transitions, progress counts, logs, and circuit-breaker alerts; add end-to-end mocked backend integration tests.
- [x] Gate: Full `pytest tests/backend/` (unit + integration) passes 0 failures with 0 live network calls + inline docs updated & committed.

---

### Phase 5: Electron Shell, Zero-Build Vanilla ESM & Addendum 4/5/6/7/8/9/10/11 Studio UI (`task/electron-vanilla-ui`) `[COMPLETE]`

#### Sub-Phase 5.1 — `feat(electron): scaffold secure Electron shell, safeStorage IPC, and backend lifecycle` `[COMPLETE]`
- [x] Implement `electron/src/{main,preload}.ts` and `electron/package.json`: per-launch `RJ_BRIDGE_TOKEN`, `contextIsolation: true`, `sandbox: true`, strict offline CSP, `app://rjam/` protocol, `safeStorage` encrypt/decrypt IPC, native folder picker + allowlisted `open-path`, and Windows `taskkill /pid <pid> /T /F` clean teardown on `before-quit`.
- [x] Gate: `pnpm --filter @rj-auto-metadata/electron exec tsc --noEmit` exits 0 + security IPC checklist verified + inline docs updated & committed.

#### Sub-Phase 5.2 — `feat(ui): build Raycast dark shell, sidebar, API bridge, WS client, and shared components` `[COMPLETE]`
- [x] Scaffold zero-build Vanilla HTML/CSS/ESM `frontend/` (`index.html`, `@layer` CSS tokens/reset/layout/components/pages, bundled fonts, zero native emojis / Lucide SVGs, `CustomSelect`, `toast`, `api_bridge.js`, `ws_client.js`, `state.js`, `router.js`) following `DESIGN.md`.
- [x] Gate: Electron dev launch renders dark shell cleanly with 0 console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.3 — `feat(ui): implement Workspace, Results/CSV Inspector, and Settings pages` `[COMPLETE]`
- [x] Build `frontend/pages/workspace.js`, `frontend/pages/results.js`, and `frontend/pages/settings.js` initial v4 pages with live WS progress, SQLite editing, CSV export, and on-demand tool downloader.
- [x] Gate: Interactive dev smoke check passes across Workspace, Results, and Settings + inline docs updated & committed.

#### Sub-Phase 5.4 — `test(frontend): add node --test suites for state, bridge, UI flows, and preload contract` `[COMPLETE]`
- [x] Add `tests/frontend/*.test.mjs` validating `state.js`, `api_bridge.js`, `ws_client.js`, `CustomSelect`, Workspace/Results/Settings state flows, and `preload.ts` bridge contract.
- [x] Gate: `node --test tests/frontend/*.test.mjs` exits 0 with all assertions passing + inline docs updated & committed.

#### Sub-Phase 5.5 — `build(release): add dev/app/build scripts, PyInstaller backend, and electron-builder pipeline` `[COMPLETE]`
- [x] Add `scripts/{dev.ps1,app.ps1,app.bat,build.ps1,check.ps1,generate_licenses.py}` (PyInstaller `--onedir` backend + `electron-builder` installer with zero bundled ExifTool/Ghostscript/FFmpeg/GTK3); delete superseded legacy `src/`, `main.py`, `requirements.txt`, `run_*`, `setup_*`, `tests/api/`; auto-generate clean `THIRD_PARTY_LICENSES.md` from real installed Python + JS packages.
- [x] Gate: `scripts/build.ps1 -Clean` produces clean installer without heavy bundled tools or plaintext leaks + packaged app boots cleanly + inline docs updated & committed.

#### Sub-Phase 5.6 — `feat(api): add multi-source, CSV lock, thumbnail, and EXIF re-embed` `[COMPLETE]`
- [x] Extend backend & Electron preload for Addendum 4 Studio redesign: multi-source `source_paths` discovery (`POST /api/folders/inspect-sources`, backward-compatible `input_dir`), `auto_export_csv` + synced `csv_export_platforms`, OS CSV file-lock pre-check (`423 CSV_FILE_LOCKED`) + stale `needs_reexport` tracking, optional post-edit EXIF re-embed (`re_embed_exif` + `POST /api/assets/{item_id}/re-embed`), cached thumbnail service/endpoints (`GET /api/assets/{item_id}/thumbnail` & allowlisted `GET /api/folders/thumbnail`), and Electron `selectFiles`/`selectFolders`/`webUtils.getPathForFile`.
- [x] Gate: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v` (`122 passed`), Ruff clean, Electron `typecheck` & `build` exit 0 + inline docs updated & committed.

#### Sub-Phase 5.7 — `feat(ui): upgrade RJ Suite shell, design tokens, autosave, and nav` `[COMPLETE]`
- [x] Upgrade `@layer` CSS tokens/chrome (`--rc-border-subtle`, `#242728` controls + teal focus halo, `#ffffff` primary ink, `36px` titlebar + full-height `40px` controls, `48px` 4-route activity bar with centered `36x36px` rounded buttons across `Workspace`/`Results`/`Logs`/`Settings` with `Ctrl+1`..`Ctrl+4` tooltips, consistent `46px` `.hud-footer`), and add `settings_autosave.js`, `thumbnail_loader.js`, and `dialog_modal.js`.
- [x] Gate: `node --check` passes on all frontend ESM modules; Electron dev launch renders 4-route shell with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.8 — `feat(ui): rebuild Workspace studio, AI inspector, and footer state` `[COMPLETE]`
- [x] Rebuild `frontend/pages/workspace.js` + `frontend/components/workspace_preview_modal.js`: multi-source Dropzone/toolbar, List/Grid toggle, single-click multi-select vs double-click read-only Preview Modal (`Show in Gallery` gated on `completed`), right `360px` global Inspector (with AI Engine moved from Settings + Output & Auto-Export + Pipeline + Prompt bounds) using full debounced autosave, and exact `.hud-footer` state machine (`Idle Start` -> `Running Stop` -> `Stopping + Force Stop` -> `Post-Run Clear/Reset`).
- [x] Gate: Live Electron + FastAPI CDP smoke check passes across all Workspace Studio interactions with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.9 — `feat(ui): rebuild Results Gallery/CSV, Logs page, and 2-tab Settings` `[COMPLETE]`
- [x] Rebuild `frontend/pages/results.js` (`Gallery | CSV` topbar, bidirectional SQLite sync, Metadata Studio Modal with keyword chips + `Save & Re-embed EXIF`, emerald platform toggle cards synced with Workspace, `Needs Re-export` badge, `423 CSV_FILE_LOCKED` modal), add dedicated `frontend/pages/logs.js` live stream, and rebuild 2-tab `frontend/pages/settings.js` (`Vision & Defaults` | `External Tools & Runtime` + Open Logs Folder).
- [x] Gate: Live Electron + FastAPI CDP smoke check passes across Results, Logs, and 2-tab Settings with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.10 — `test(ui): update test suites and verify rebuilt dev and dist builds` `[COMPLETE]`
- [x] Update `tests/frontend/*.test.mjs` covering all Addendum 4 behaviors, sync `DESIGN.md` & `docs/ARCHITECTURE.md`, run full `scripts/check.ps1`, and rebuild/verify packaged `scripts/build.ps1 -Clean` via CDP smoke test.
- [x] Gate: `scripts/check.ps1` exits 0 and packaged `dist/win-unpacked/RJ Auto Metadata.exe` CDP smoke test passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.11 — `fix(backend): resolve ExifTool timeout, pipeline steps, and item API` `[COMPLETE]`
- [x] Filter standalone `"--"` lines inside `ExifToolWorker.execute()` (`-stay_open` stdin mode) to resolve the `30.0s` timeout while preserving `"--"` in one-shot `_run_exiftool_argfile`.
- [x] Expand supported extensions across `media_prep_service.py` and `exif_service.py`: `.tiff`/`.tif` (`IMAGE_EXTENSIONS` + `xmp_iptc`), and `.mpg`/`.m2ts`/`.asf`/`.dv`/`.gif` (`VIDEO_EXTENSIONS` with Pillow GIF fallback and CSV-only EXIF skip).
- [x] Add `JobItem.platform_meta_json` + additive SQLite startup migration in `database.py`, expose `platform_meta` and real `size_bytes` on `JobItemOut` & `JobItemPatchRequest`, emit granular `pipeline_step` (`prepare_media`, `ai_completion`, `sanitize`, `copy_output`, `embed_exif`) over WebSocket `item_update`, and add `DELETE /api/assets/{item_id}` + `POST /api/assets/bulk-delete` with active-job `409` guard, rollup recomputation, and stale-CSV marking.
- [x] Gate: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v` (`130 passed`), Ruff clean, and `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 5.12 — `feat(export): align 6-platform CSV schemas, filters, and output_csv` `[COMPLETE]`
- [x] Add `resolve_csv_output_dir()` resolving default CSV exports to `<Output Folder>/output_csv` across `csv_service.py`, `queue_service.py`, and `exports.py`.
- [x] Align all 6 platform CSV schemas (Adobe Stock `Releases`, Shutterstock `Editorial`/`Mature content`/`illustration`, 123RF per-item `country`, Vecteezy 5-col without `Id`, Depositphotos 5-col flags, MiriCanvas 6-col `uniqueId=""` and `", "` keywords + `tier`/`contentType`) and add `PLATFORM_SUPPORTED_EXTENSIONS` format filtering + zero-compatible CSV skip.
- [x] Gate: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v` passes (`134 passed`) + Ruff clean + inline docs updated & committed.

#### Sub-Phase 5.13 — `fix(ui): upgrade CustomSelect, shell icons, validators, and state` `[COMPLETE]`
- [x] Upgrade `CustomSelect` (single-open registry + `.dropup`/`.align-right`), align sidebar SVG icons, sync `validators.js`/`electron/src/main.ts` extensions & metadata helpers, update `state.js` dual selection & 5-accordion defaults, and add Addendum 5 shared CSS tokens/rules.
- [x] Gate: `node --check`, Electron `typecheck` + `build`, and `node --test tests/frontend/*.test.mjs` pass + inline docs updated & committed.

#### Sub-Phase 5.14 — `feat(ui): refine Workspace toolbar, selection, glow, and inspector` `[COMPLETE]`
- [x] Remove `#wsProgressStrip` & `#wsRecursiveSwitch`, fix pixel-space `.row-border-glow`, align Curator `.toolbar-left`/`.toolbar-right` + `+ Add` popover + dual selection checkboxes, render live `pipeline_step` badges, and reorder/redesign 5 Inspector accordions (`Output Setting`, `AI Engine`, `Prompt & Length Bounds`, `Pipeline & Concurrency`, `CSV Settings`).
- [x] Gate: Isolated Electron + FastAPI CDP smoke check passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.15 — `feat(ui): upgrade Results Gallery/CSV, split Studio modal, and Settings` `[COMPLETE]`
- [x] Refine Results Gallery (`Grid | List` icons, horizontal `.rc-clip-card` `.view-list`, dual selection + `Delete (N)` vs `Delete Job`), Results CSV preview (`Action` header, filtered 6-platform schemas, `output_csv` default), split scrollable autosave Metadata Studio Modal (`Re-embed EXIF (Optional)`, 6-platform controls + searchable ISO 3166-1 alpha-2 country picker), and remove `123RF Country Code` from Settings.
- [x] Gate: Isolated Electron + FastAPI CDP smoke check passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.16 — `test(ui): expand Addendum 5 suites and verify dev and dist builds` `[COMPLETE]`
- [x] Expand `tests/frontend/*.test.mjs` & `tests/backend/`, sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`, run `scripts/check.ps1`, and rebuild/verify packaged `scripts/build.ps1 -Clean` via CDP smoke test.
- [x] Gate: `scripts/check.ps1` exits 0 and packaged `dist/win-unpacked/RJ Auto Metadata.exe` CDP smoke test passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.17 — `fix(backend): add key reveal API, prompt/CSV fixes, and EXIF checks` `[COMPLETE]`
- [x] Keep `GET/PUT /api/settings` masked and add authenticated on-demand `POST /api/settings/reveal-keys` (`X-Bridge-Token`, `Cache-Control: no-store`, scoped to `provider`, zero secret logging).
- [x] Fix `Custom` priority stale bounds override race across `ai_prompt.py`, `pipeline_service.py`, `queue_service.py`, `api/jobs.py`, and `api/settings.py` via `sync_custom_bounds_override()` so explicit `title_*`/`desc_*` overrides synchronize with `custom_*`.
- [x] Fix silent auto-export CSV skip in `queue_service.py` when `auto_export_csv=True` and `csv_export_platforms=[]` (emit `WARNING` log and `csv_export` WS event with `reason="NO_PLATFORMS_SELECTED"`).
- [x] Add magic-byte format mismatch detection (`detect_magic_format` / `detect_format_mismatch`), automatic ExifTool `-m` retry for `.jpg`/`.jpeg`/`.tiff`/`.tif`/`.eps`/`.ai`, and diagnostic `classify_exif_error()` categories in `exif_service.py` + `jobs.py`/`queue_service.py`.
- [x] Gate: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v` passes (`151 passed`), Ruff clean, and `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 5.18 — `feat(ui): polish Workspace controls, AI Engine, and preview modal` `[COMPLETE]`
- [x] Polish Workspace `#wsAddMenuBtn`, remove footer `Open Output`, fix active footer counter (`1/x`), auto-hide subtle `.autosave-pill`, wire AI Engine eye toggle to `POST /api/settings/reveal-keys` + compact Verify summary bar + `API Keys (x)` + trash Clear + `Showing X of Y models` + auto-dismiss banner + `custom_*` `override` + 0-platform CSV warning hint, and polish `WorkspacePreviewModal`.
- [x] Gate: Isolated Electron + FastAPI CDP smoke check passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.19 — `feat(ui): upgrade Results Gallery popovers, job delete, and cards` `[COMPLETE]`
- [x] Add `CustomSelect` per-option hover action button & viewport-safe CSV cell positioning; embed inline `Delete Job` inside Job dropdown; align Gallery single-row toolbar & Curator selection; add `Sort by`, icon-only Media Filter, and Status `rc-explorer-menu` popovers; remove EXIF badges from Gallery cards and remove footer `Completed` pill.
- [x] Gate: Isolated Electron + FastAPI CDP smoke check passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.20 — `feat(ui): compact Metadata Editor modal and refine Results CSV table` `[COMPLETE]`
- [x] Rename modal header to `Metadata Editor — ...`, widen left preview column (~34%-36%), pair right-pane platform cards into compact 2-column grids, dirty-gate `Re-embed EXIF (Optional)`, auto-hide `#modalAutosavePill`, fix CSV table widths (`table-layout: fixed`) with inline Category/Country dropdowns, hide `123rf_filename` in UI, show uniform extensionless UI stems, remove `Export Directory` sidebar block, and refresh exports on `csv_export`/`job_finished` WS events.
- [x] Gate: Isolated Electron + FastAPI CDP smoke check passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.21 — `feat(ui): polish Settings dependency states and Logs viewer layout` `[COMPLETE]`
- [x] Reorder Settings External Tools table (`Tool | Path | Version | Status | Action`), implement 4-state download/disabled `Installed` button lock, auto-hide `#setAutosavePill`, remove `#setViewLiveLogsBtn`, clean Logs footer (`#logsWsBadge`, `#logsOpenSettingsToolsBtn`), center Logs empty state, and sharpen level color hierarchy.
- [x] Gate: Isolated Electron + FastAPI CDP smoke check passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.22 — `test(ui): expand Addendum 6 suites and verify dev and dist builds` `[COMPLETE]`
- [x] Expand `tests/frontend/*.test.mjs` and `tests/backend/` covering all Addendum 6 behaviors; sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`; run `scripts/check.ps1` and rebuild/verify packaged `scripts/build.ps1 -Clean` via CDP smoke test.
- [x] Gate: `scripts/check.ps1` exits 0 and packaged `dist/win-unpacked/RJ Auto Metadata.exe` CDP smoke test passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.23 — `fix(backend): harden EXIF tags, add bulk asset APIs, speed video thumbs` `[COMPLETE]`
- [x] Harden EXIF `xmp_iptc` (`Headline`/`ImageDescription`/`XPComment`/`IPTCDigest=new`) & `video_quicktime_xmp` (`ItemList`/`Keys`/`Microsoft:Category`, removing conflicting comma-joined subject/keyword writes); add verified platform x format support matrix in `docs/references/exiftool_format_matrix.md`.
- [x] Add per-event-loop async semaphores & FFmpeg `-threads 2` in `media_prep_service.py`; switch video thumbnails to 1-pass `0.500s`/`0.000s` FFmpeg extraction (`<= 4` concurrent); raise `workers` max `1-100` & item pagination `limit` `le=5000`; add `POST /api/assets/bulk-patch` and `/bulk-reembed-exif`; emit `db_job_id` on WS `log` events & collapse cancelled item spam.
- [x] Gate: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v` (`157 passed`), Ruff clean, and `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 5.24 — `feat(ui): add pagination, lazy thumbs, Workspace guards, Logs filter` `[COMPLETE]`
- [x] Add reusable `pagination.js` (`25/50/100/200`), 4-slot / 400-entry `ThumbnailLoader` + `IntersectionObserver` lazy hydration, Workspace `Workers (1-100)` / neutral dark secondary buttons / disabled Start guard when 0-platform CSV auto-export is enabled / `<Output Folder>/output_csv` hint removal, and `Logs` page `db_job_id` job selector + clean timestamp/message rows.
- [x] Gate: `node --check`, `.\scripts\check.ps1` (`[CHECK_OK]`), and isolated Electron + FastAPI CDP smoke check (`[CDP_SMOKE_524_OK]`, `0` console/CSP errors) + inline docs updated & committed.

#### Sub-Phase 5.25 — `feat(ui): redesign Results Gallery, CSV checkboxes, and bulk inline edit` `[COMPLETE]`
- [x] Raise `listJobItems` UI fetch `limit` to `5000`, wire `bulkPatchAssets`/`bulkReEmbedAssetsExif`, redesign Results Gallery Grid/List cards + docked pagination, and upgrade Results CSV table (header alignment, leading `.rj-checkbox` column, inline MiriCanvas `CustomSelect`, `Ctrl`/`Shift` selection, multi-row bulk inline edit, video CSV note).
- [x] Gate: `node --check`, `.\scripts\check.ps1` (`[CHECK_OK]`), and isolated Electron + FastAPI CDP smoke check (`[CDP_SMOKE_525_OK]`, `0` console/CSP errors) + inline docs updated & committed.

#### Sub-Phase 5.26 — `feat(ui): refine Metadata Editor modal and add multi-select bulk mode` `[COMPLETE]`
- [x] Polish Single-Item Metadata Editor split layout (wider 44% preview + flexible container, compact platform groups, right-aligned `Re-embed EXIF`) and implement Multi-Select Bulk Metadata Editor (`openBulkItemDetailModal()` with pristine/dirty fields, All/Some keyword pills + Raw CSV, explicit `Apply to N Items` & optional batch EXIF re-embed).
- [x] Gate: `node --check`, `.\scripts\check.ps1` (`[CHECK_OK]`), and isolated Electron + FastAPI CDP smoke check (`[CDP_SMOKE_526_OK]`, `0` console/CSP errors) + inline docs updated & committed.

#### Sub-Phase 5.27 — `test(ui): expand Addendum 7 suites and verify dev and dist builds` `[COMPLETE]`
- [x] Expand backend/frontend Addendum 7 suites, sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`, pass `.\scripts\check.ps1` & `.\scripts\build.ps1 -Clean`, and verify packaged `dist/win-unpacked/RJ Auto Metadata.exe` via CDP (`[CDP_SMOKE_527_DIST_OK]`, `0` console/CSP errors).
- [x] Gate: `.\scripts\check.ps1` exits 0, `.\scripts\build.ps1 -Clean` exits 0, packaged CDP passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.28 — `feat(backend): add mature/editorial flags, MiriCanvas video, and Arts` `[COMPLETE]`
- [x] Replace `"The Arts"` -> `"Arts"` across `ai_prompt.py`, `sanitizer.py`, `category_service.py`, `docs/references/platform_csv_schemas.md`, `docs/DECISIONS.md`, and backend tests; add MiriCanvas `"Video"` content type + `.mp4`/non-gif video auto-detect in `csv_service.py`.
- [x] Unify `AI Guidance` (`custom_instruction` + legacy `hint` fallback) and add `auto_detect_mature_nudity` independent `is_mature_content`/`is_nudity` prompt/sanitizer wiring, `editorial_content`/`editorial_location`/`editorial_date` schema & `EDITORIAL_METADATA_REQUIRED` preflight, deterministic `platform_meta`, idempotent Shutterstock CSV dateline formatting, `_humanize_exif_status()` logs in `queue_service.py`, and `db_job_id` on `exports.py` logs.
- [x] Gate: `.\scripts\check.ps1` exits 0 (`161` pytest, Ruff clean, `38` frontend tests, Electron `tsc` clean) + inline docs updated & committed.

#### Sub-Phase 5.29 — `feat(ui): unify pagination, persist session state, and polish Logs` `[COMPLETE]`
- [x] Restructure `.rc-ac-pagination` clusters (`pagination.js`), unify `results.page`/`results.pageSize` with safe auto-clamp, persist UI & Workspace `Ready`/`lastDisplayedJobId` session state via `localStorage`, and align `Logs` job dropdown (`#N · <shortFolder> (done/total)`) + bracket stripping.
- [x] Gate: `node --check`, `.\scripts\check.ps1` (`40` frontend tests, `161` pytest, Ruff clean), and isolated Electron + FastAPI CDP smoke test (`[CDP_SMOKE_529_OK]`, `0` errors) + inline docs updated & committed.

#### Sub-Phase 5.30 — `feat(ui): clean Workspace cards, Inspector controls, and preview modal` `[COMPLETE]`
- [x] Clean Workspace List/Grid cards (strip media-type/size/EXIF pills, keep `File Path`, top-right Grid badge without double border), align Workspace Preview Modal `ASSET DETAILS` (removing header status & `GENERATED TITLE` + matching preview box height cleanly), add dark `<input type="date">`, simplify `AI Guidance`/`Delay`/`Move / Delete Source Originals`, and add `Auto-Detect Mature / Nudity` + `Editorial Content` + mandatory Start guard.
- [x] Gate: `node --check`, `.\scripts\check.ps1` (`41` frontend tests, `161` pytest, Ruff clean), and isolated Electron + FastAPI CDP smoke test (`[CDP_SMOKE_530_OK]`, `0` errors) + inline docs updated & committed.

#### Sub-Phase 5.31 — `feat(ui): polish Results cards, CSV dateline, and Metadata modal` `[COMPLETE]`
- [x] Simplify `#resFooterSummary`, clean Gallery List/Grid cards & duplicate `CSV_LEFT_HEADERS` `'filename'`, render reversible live Shutterstock CSV dateline prefix w/ prefix stripping on edit, add MiriCanvas `'Video'` + strict `'Arts'` in `validators.js`, align Single-Item `ASSET DETAILS`, and reorganize `buildPlatformMetaSectionHtml()` 3-row layout across Single & Bulk modals.
- [x] Gate: `node --check`, `.\scripts\check.ps1`, and isolated Electron + FastAPI CDP smoke test (`0` errors) + inline docs updated & committed.

#### Sub-Phase 5.32 — `test(ui): expand Addendum 8 suites and verify dev and dist builds` `[COMPLETE]`
- [x] Audit/expand backend & frontend Addendum 8 suites (including strict zero `"The Arts"` guard), sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`, pass `.\scripts\check.ps1` + `.\scripts\build.ps1 -Clean`, and verify packaged `dist/win-unpacked/RJ Auto Metadata.exe` via isolated CDP smoke check (`0` console/runtime/CSP errors).
- [x] Gate: `.\scripts\check.ps1` exits 0, `.\scripts\build.ps1 -Clean` exits 0, packaged CDP passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.33 — `fix(core): restore Vecteezy Id, targeted CSV stale, and log redaction` `[COMPLETE]`
- [x] Restore physical `vecteezy_export.csv` to 6 columns (`["Filename", "Title", "Description", "Keywords", "License", "Id"]` writing `""` for `Id`, while keeping in-app Results CSV preview at 5 data columns) and update `docs/references/platform_csv_schemas.md`.
- [x] Parameterize `mark_job_csvs_dirty(job, platforms=...)` in `csv_service.py` and compute exact value-diff `affected_platforms` filtered by `is_extension_supported_for_platform()` across `_mutate_item_fields()`, `_apply_item_patch()`, `bulk_patch_assets_endpoint()`, `delete_asset_endpoint()`, and `bulk_delete_assets_endpoint()`.
- [x] Sanitize/redact `?token=`, `Bearer`, and `X-Bridge-Token` values inside `redactBridgeLogText()`, `appendDailyDebugLog()`, and `attachBridgeLogging()` in `electron/src/main.ts`, and deduplicate redundant Python stdlib stdout forwarding to `app_debug.log` while keeping genuine tracebacks.
- [x] Gate: Electron `typecheck` & `build`, `preload_contract.test.mjs`, `pytest tests/backend/` (`163 passed`), and Ruff lint clean + inline docs updated & committed.

#### Sub-Phase 5.34 — `fix(ui): stop Workspace batch flicker and polish Results CSV layout` `[COMPLETE]`
- [x] Separate structural render vs in-place row patching in `frontend/pages/workspace.js` (`renderQueueStage`) so live `pipeline_step` transitions patch status badges/paths/glow without tearing down thumbnails or resetting `.row-border-glow`.
- [x] Clean up Results -> CSV topbar/sidebar/footer (`frontend/pages/results.js`, `frontend/styles/pages.css`: remove `#resCsvItemCount`, `[data-reveal-csv]`, footer `N stale CSV`, update hint copy, widen sidebar to `360px`, and build 3-line non-truncated `.platform-toggle-card` cards).
- [x] Left-align and tighten CSV inline dropdown columns (`Category`, `Categories`, `country`, `contentType`) and rebalance `getPlatformColWidths()` so Shutterstock `Editorial`, `Mature content`, and `illustration` headers render unclipped.
- [x] Gate: `.\scripts\check.ps1` exits 0 and live isolated Electron + FastAPI CDP smoke check passes with `0` console/CSP errors + inline docs updated & committed.

#### Sub-Phase 5.35 — `test(ui): expand Addendum 9 suites and verify dev and dist builds` `[COMPLETE]`
- [x] Expand/audit Addendum 9 backend & frontend test coverage, sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`, pass `.\scripts\check.ps1` + `.\scripts\build.ps1 -Clean`, and verify packaged `dist/win-unpacked/RJ Auto Metadata.exe` via isolated CDP smoke check (`0` console/runtime/CSP errors).
- [x] Gate: `.\scripts\check.ps1` exits 0, `.\scripts\build.ps1 -Clean` exits 0, packaged CDP passes with `0` console/CSP errors and zero unredacted tokens in `app_debug.log` + inline docs updated & committed.

#### Sub-Phase 5.36 — `feat(backend): persist job_logs in SQLite and optimize disk thumbnails` `[COMPLETE]`
- [x] Add `JobLog` (`job_logs` table w/ `ON DELETE CASCADE`), non-blocking queue writer + `flush_db_log_queue()` in `logger.py`, and authenticated `GET /api/logs` + `GET /api/jobs/{job_id}/logs` endpoints with chronological ordering and legacy disk `.log` fallback.
- [x] Move thumbnail storage to persistent `%LOCALAPPDATA%\.rjautometadata\cache\thumbs\` (`cache_dir / "thumbs"`, immune to `cleanup_stale_temp_dirs()`), standardize onto canonical `560px` master JPEGs with bounded LRU disk eviction, add fast direct-JPEG Ghostscript thumbnail args, add dimension-bounded `resvg_py` SVG scaling, and seed thumbnail cache from batch vision prep + post-EXIF output.
- [x] Gate: `.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v` (`165 passed`) + Ruff clean + inline docs updated & committed.

#### Sub-Phase 5.37 — `feat(media): update Vecteezy formats with PSD and unify SemVer sync` `[COMPLETE]`
- [x] Update Vecteezy compatible extensions strictly to `{".eps", ".jpg", ".jpeg", ".png", ".psd", ".mov", ".mp4"}` across `csv_service.py`, `validators.js`, `docs/references/platform_csv_schemas.md`; add full `.psd` Pillow composite prep + ExifTool `psd_xmp` / `8BPS` magic check / `-m` retry + `docs/references/exiftool_format_matrix.md` + Electron picker/allowlist support (`22` media extensions).
- [x] Establish root `package.json` as single canonical SemVer source of truth with `scripts/sync_version.py` (`--check` integrated into `scripts/check.ps1` & `scripts/build.ps1`), dynamic runtime resolution (`electron/src/main.ts` -> `RJ_APP_VERSION`, `backend/app/core/config.py:resolve_app_version()`, `frontend/index.html` + `frontend/app.js`), and updated `docs/GIT_POLICY.md` Section 7.B.
- [x] Gate: `.\.venv\Scripts\python.exe scripts\sync_version.py --check` exits 0 + full `.\scripts\check.ps1` (`[CHECK_OK]`: Electron `tsc`, `46` frontend tests, `168` backend `pytest`, Ruff clean) + inline docs updated & committed.

#### Sub-Phase 5.38 — `fix(ui): hydrate Logs history, clean toasts, and guard modal diffs` `[COMPLETE]`
- [x] Hydrate Logs view from `/api/logs` with WS deduplication, standardize UI thumbnail requests to `560px`, widen Depositphotos `EDITORIAL` column, relocate `#resVideoCsvNote` into `Export Platforms` sidebar, remove `"SQLite"` user-facing copy, vertically center toasts, and add `dirtyFields` payload guard to Single-Item modal.
- [x] Gate: `node --check`, `.\scripts\check.ps1` (`[CHECK_OK]`: `47` frontend `node --test`, `168` backend `pytest`, Ruff & Electron `tsc` clean), and live dev CDP smoke (`[CDP_SMOKE_538_OK]`, `0` errors) + inline docs updated & committed.

#### Sub-Phase 5.39 — `test(ui): expand Addendum 10 suites and verify dev and dist builds` `[COMPLETE]`
- [x] Expand Addendum 10 backend/frontend suites, sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`, pass `.\scripts\check.ps1` (with `sync_version.py --check`), rebuild via `.\scripts\build.ps1 -Clean`, and verify packaged binary via CDP smoke check.
- [x] Gate: `.\scripts\check.ps1` exits 0 (`49` frontend `node --test`, `169` backend `pytest`, `sync_version.py --check`, Ruff & Electron `tsc` clean), `.\scripts\build.ps1 -Clean` exits 0, and packaged `dist/win-unpacked/RJ Auto Metadata.exe` passes isolated CDP smoke (`[CDP_SMOKE_538_DIST_OK]`, `0` console/CSP errors) + inline docs updated & committed.

#### Sub-Phase 5.40 — `feat(providers): update AI presets, add Aivene, and unify Settings` `[COMPLETE]`
- [x] Update `backend/app/core/provider_presets.py` to 6 canonical presets (`Gemini`, `OpenAI`, `OpenRouter`, `KoboiLLM` `https://api.koboillm.com/v1`, `Aivene` `https://api.aivene.com/v1`, `Custom`), removing `Groq`/`Mistral`/`Blackbox`/`iLabs`, with graceful legacy normalization in `backend/app/api/settings.py` and `backend/app/services/pipeline_service.py` plus non-sensitive `api_key_lengths_by_provider` on `GET`/`PUT /api/settings`.
- [x] Consolidate `frontend/pages/settings.js` into a single scrollable page (removing top tabs & `Workspace Studio & Migration`), include `PSD` in ExifTool description, and change `installed` Action button to a clean check-only icon (`title="Installed"`, `aria-label="Installed"`).
- [x] Gate: `.\scripts\check.ps1` exits 0 (`170` backend `pytest`, `49` frontend `node --test`, Ruff & Electron `tsc` clean) and live isolated CDP smoke (`[CDP_SMOKE_540_OK]`, `0` console/CSP errors) + inline docs updated & committed.

#### Sub-Phase 5.41 — `feat(ui): sync Logs/Results jobs, add popups, donation CTA, and motion` `[COMPLETE]`
- [x] Sync Results & Logs job dropdown (remove `All Jobs`, default to latest job / `No jobs yet`, embed hover trash delete in Logs), add full-length hidden API key bullets with 1:1 placeholder save mapping, add Workspace rotating donation CTA (`https://s.id/rjsupport`) beside `Stop` -> `Force Stop`, add 2-button Workspace `Job Finished` (+ offline Web Audio SFX) and Results `Export Complete` popups, and add restrained `120ms-180ms` CSS motion + `prefers-reduced-motion` guards.
- [x] Gate: `.\scripts\check.ps1` exits 0 (`49` frontend `node --test`, `170` backend `pytest`, Ruff & Electron `tsc` clean) and live isolated CDP smoke (`[CDP_SMOKE_541_OK]`, `0` console/CSP errors) + inline docs updated & committed.

#### Sub-Phase 5.42 — `test(ui): expand Addendum 11 suites and verify dev and dist builds` `[COMPLETE]`
- [x] Expand Addendum 11 backend/frontend suites (`52` frontend `node --test`, `171` backend `pytest`), sync `DESIGN.md`/`docs/ARCHITECTURE.md`/`docs/ROADMAP.md`, pass `.\scripts\check.ps1` (with `sync_version.py --check`), rebuild via `.\scripts\build.ps1 -Clean`, and verify packaged binary via isolated CDP smoke check.
- [x] Gate: `.\scripts\check.ps1` exits 0 (`52` frontend `node --test`, `171` backend `pytest`, `[VERSION_OK]`, Ruff & Electron `tsc` clean), `.\scripts\build.ps1 -Clean` exits 0, and packaged `dist/win-unpacked/RJ Auto Metadata.exe` passes isolated CDP smoke (`[CDP_SMOKE_541_DIST_OK]`, `0` console/CSP errors) + inline docs updated & committed.

---

### Phase 6: Pre-Release Hardening, Cleanup & v4.0.0 Release Readiness (`task/packaging-release`) `[COMPLETE]`

#### Sub-Phase 6.1 — `fix(queue): harden source cleanup and item-fatal circuit breaker` `[COMPLETE]`
- [x] Track per-item CSV export membership (`CsvExportItem.item_id`, `PlatformCsvOutcome.exported_item_ids`, `CsvExportResult.exported_item_ids`) in `backend/app/services/csv_service.py` and verify per-item on-disk CSV export membership in `QueueService._cleanup_verified_originals()` so unexported formats in mixed batches are preserved; suppress destructive source cleanup completely on Force Stop or `force_cancel_event`.
- [x] Split `FATAL_AI_ERROR_CODES` in `backend/app/core/errors.py` into `JOB_FATAL_AI_ERROR_CODES` (`FATAL_AI_ERROR_CODES` alias) vs `ITEM_FATAL_AI_ERROR_CODES` (`MODEL_REFUSAL`, `IMAGE_NOT_FOUND`, `UNSUPPORTED_IMAGE_FORMAT`), propagate `is_item_fatal` and catch `build_vision_messages()` `AiClientError` in `pipeline_service.py`, isolate item-fatal errors from auto-retry and batch-wide circuit breaking in `queue_service.py`, and pass `active=True` on mid-run `recompute_job_rollup()` calls so single-worker runs do not flash terminal statuses between items.
- [x] Move `format_mismatch`, `read_only_or_locked`, and `corrupted_container` out of `_EXIF_STATUS_LABELS` into `_EXIF_ERROR_CATEGORY_LABELS`, propagate `exif_error_category` on `PipelineItemResult`, and render humanized category details in `_humanize_exif_status()`.
- [x] Gate: `.\.venv\Scripts\pytest.exe -c backend/pyproject.toml tests/backend/ -v` (`176 passed`), Ruff lint clean, and `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 6.2 — `fix(metadata): preserve manual keywords and exact EXIF re-embed` `[COMPLETE]`
- [x] Separate AI-output keyword sanitization from explicit manual edits (`sanitize_manual_keywords()` in `backend/app/core/sanitizer.py`) and wire it into `backend/app/api/jobs.py` (`PATCH /api/assets/{id}`, `POST /api/assets/bulk-patch`), `backend/app/services/exif_service.py` (`preserve_manual_keywords=True`), and `backend/app/services/csv_service.py` (with Vecteezy `strip_filetype_keywords=True`) so manual stock/Editorial keywords (`"apple"`, `"white background"`, `"copy space"`, Editorial brands, and multi-word phrases) survive end-to-end across SQLite, EXIF re-embed, and CSV export.
- [x] Update `_re_embed_item_exif()` and `bulk_reembed_exif_endpoint()` in `backend/app/api/jobs.py` to pass `inject_keywords=""`, `keyword_count=50`, and `preserve_manual_keywords=True` so manual and bulk EXIF re-embed writes persisted `item.keywords_json` verbatim without global-settings drift.
- [x] Update stale backend user-facing navigation error/warning strings (`ai_client.py`, `jobs.py`, `queue_service.py`, `folders.py`, `exif_service.py`, `media_prep_service.py`) to reference `Workspace -> AI Engine` and `Settings -> External CLI Dependencies`.
- [x] Gate: `.\.venv\Scripts\pytest.exe -c backend/pyproject.toml tests/backend/ -v` (`180 passed`), Ruff lint clean, and `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 6.3 — `fix(electron): upgrade runtime, align shutdown, and harden secrets` `[COMPLETE]`
- [x] Run `pnpm audit`, upgrade `electron` in `electron/package.json` off EOL `30.x` (`30.5.1`) to supported stable `45.6.1` (`^45.6.1`, 0 Electron advisories remaining), and verify `sandbox: true`, `contextIsolation: true`, `safeStorage`, `webUtils.getPathForFile`, and `app://rjam/` behavior via live CDP smoke.
- [x] Raise `BRIDGE_SHUTDOWN_TIMEOUT_MS` in `electron/src/main.ts` to `9_000` ms (`BRIDGE_CLEAN_EXIT_WAIT_MS = 500`) and wait cleanly via `waitForProcessExit()` before `taskkill /T /F` fallback.
- [x] Unify `getSafeStorageMasterKeyPath()` onto shared `safe_storage.bin` (with seamless legacy `safe_storage-dev.bin` migration via `resolveSafeStorageKeyWithStatus()`), track/expose non-sensitive `app:getSafeStorageStatus`, `GET /api/system/security-status`, `/health` `safe_storage_ok`, and `settings.safe_storage_status`, and fail closed in `backend/app/core/security.py` (`SafeStorageUnavailableError` -> HTTP `503 SAFE_STORAGE_UNAVAILABLE`) when `RJ_SAFE_STORAGE_KEY` is missing outside explicit `RJ_ALLOW_PLAINTEXT_SECRETS=1`.
- [x] Remove unused privileged IPC handlers (`safeStorage`, `encryptSecret`, `decryptSecret`, `readImageDataUrl`) from `electron/src/preload.ts` and `electron/src/main.ts`, update `tests/frontend/preload_contract.test.mjs` and `tests/backend/unit/test_core_security_logger.py`, and pass `.\scripts\check.ps1` (`[CHECK_OK]`: `56` frontend `node --test`, `181` backend `pytest`, Ruff & Electron `tsc`/build clean) + live Electron `45.6.1` CDP smoke (`0` errors).

#### Sub-Phase 6.4 — `fix(ui): fix bulk EXIF, sort persistence, offline UX, and races` `[COMPLETE]`
- [x] Remove `.png` from `CSV_ONLY_EXIF_EXTENSIONS` (gating `.png` exclusively via `settings.embed_png_xmp`) and guard `bulkModalReEmbedBtn` (`hasPendingBulkEdits()` + explanatory `title`) in `frontend/components/item_detail_modal.js`.
- [x] Align `VALID_RESULT_SORTS` in `frontend/state.js` (`order`, `filename`, `title_len`, `kw_count`, `size`) with `SORT_FIELD_OPTIONS` and fix `AppStore.applyWsEvent()` `item_update` `null` error clearing via `Object.prototype.hasOwnProperty.call`.
- [x] Replace dead `#bridgeStatusPill` lookups in `frontend/app.js` with `#appSystemBanners` (`frontend/index.html`, `frontend/styles/layout.css`) rendering `#bridgeOfflineBanner` (`app_debug.log` hint + `Retry Connection`) and dismissible `#safeStorageWarningBanner` (`available === false`, `key_reset === true`, `decrypt_failures > 0`).
- [x] Add monotonic request-sequence and disposal guards to `loadJobData()`/`refreshExportsOnly()`/`refreshJobItemsAndExports()` (`frontend/pages/results.js`), `wsVerifyKeysBtn` (disabled while in-flight) and `fetchModelsBtn` (`frontend/pages/workspace.js`), and `triggerDownload()`/`pollDownloadProgress()` (`frontend/pages/settings.js`); remove `#modalRoot` backdrop listener leaks (`onBackdropClick`) in `frontend/components/dialog_modal.js`.
- [x] Expand `tests/frontend/{_dom_shim,state_and_bridge,pages_and_controls,ui_contracts_and_lint}.test.mjs` (`61` passing), pass `.\scripts\check.ps1` (`[CHECK_OK]`), and verify live Electron `45.6.1` dev CDP smoke (`0` console/runtime errors) + inline docs updated & committed.

#### Sub-Phase 6.5 — `feat(workspace): add post-run retry-failed and destructive confirm` `[COMPLETE]`
- [x] Add `onCancel` lifecycle callback to `openConfirmDialog()` (`frontend/components/dialog_modal.js`) and wire `confirmDestructiveRun()` in `frontend/pages/workspace.js` before enabling `Move / Delete Source Originals` or starting/retrying a batch when `move_processed_originals` is enabled (including when persisted while `Pipeline & Concurrency` is collapsed).
- [x] Add selective post-run `#wsRetryFailedBtn` (`handleRetryFailed()`) to the Workspace `.hud-footer` wired to `POST /api/jobs/{id}/retry-failed` (`apiBridge.retryFailed`) so failed/cancelled items reset to `pending` while preserving completed assets.
- [x] Remove intentionally dropped v3 legacy config import dead code (`POST /api/settings/import-legacy` in `backend/app/api/settings.py`, `LegacyImportRequest`/`LegacyImportResponse` in `backend/app/schemas/{schemas,__init__}.py`, `apiBridge.importLegacySettings()` in `frontend/services/api_bridge.js`, legacy endpoint doc in `docs/ARCHITECTURE.md`, and `test_opt_in_legacy_config_importer`).
- [x] Expand backend & frontend tests (`tests/backend/unit/test_db_and_settings.py`, `tests/backend/integration/test_phase4_api_and_ws.py`, `tests/frontend/{pages_and_controls,state_and_bridge,ui_contracts_and_lint}.test.mjs`), pass `.\scripts\check.ps1` (`[CHECK_OK]`: `64` frontend `node --test`, `181` backend `pytest`, Ruff & Electron `tsc`/build clean) + inline docs updated & committed.

#### Sub-Phase 6.6 — `fix(ui): polish format copy, IPC toasts, hotkeys, WS replay, and a11y` `[COMPLETE]`
- [x] Migrated Electron `safeStorage` master-key startup & migration flow (`electron/src/main.ts`) to async `isAsyncEncryptionAvailable()` / `encryptStringAsync()` / `decryptStringAsync()` (handling `shouldReEncrypt` re-sealing with sync-only mock fallback) and restyled `#wsRetryFailedBtn` (`frontend/pages/workspace.js`) to `btn--teal`.
- [x] Removed unsupported `WebP`/`WebM` references from `frontend/pages/about.js` and `.webm` from `VIDEO_EXTENSIONS` (`frontend/services/validators.js`) and `CSV_ONLY_EXIF_EXTENSIONS` (`frontend/components/item_detail_modal.js`); awaited `openPath()`/`showItemInFolder()` boolean results across `workspace.js`, `results.js`, and `item_detail_modal.js` with warning toasts on `false`.
- [x] Guarded global `Ctrl+1..5` hotkeys when `#modalRoot` is open (`frontend/app.js`), added CSV inline input `aria-label`s (`frontend/pages/results.js`), synced accordion `aria-expanded` (`frontend/pages/workspace.js`), and added lightweight modal focus-trap/restore (`frontend/components/modal_focus.js`) across all modal dialogs.
- [x] Replayed matching non-log `recent_events` on WS `connected` (`frontend/state.js`) + triggered active-job `getJob`/`listJobItems` resync on WS reconnect (`frontend/app.js`), confirmed true variable-font `fvar` tables while pruning 4 duplicate `.woff2` files and legacy `assets/`, expanded `tests/frontend/*.test.mjs` (`67` passing), and passed `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 6.7 — `perf(backend): optimize rollups, DNS checks, pooling, and queues` `[COMPLETE]`
- [x] Replaced full ORM `JobItem` loads in `recompute_job_rollup()` (`backend/app/services/queue_service.py`), `recover_interrupted_jobs()` (`backend/app/db/database.py`), and `_job_to_out()`/`list_jobs_endpoint()` (`backend/app/api/jobs.py`) with SQL `GROUP BY status` aggregations (`compute_job_rollup_from_counts()` in `backend/app/db/models.py`, eliminating N+1 queries).
- [x] Added persisted `JobItem.size_bytes` (`backend/app/db/models.py`, additive column migration in `database.py`, populated in `create_job()`, `process_single_asset()`, and EXIF re-embed) so `_compute_item_size_bytes()` avoids synchronous disk `stat()` calls, and surfaced `#resTruncationNotice` in `frontend/pages/results.js` whenever `total > items.length`.
- [x] Throttled and offloaded `evict_thumbnail_cache_if_needed()` off the asyncio event loop (`backend/app/services/thumbnail_service.py`) and replaced FFmpeg `scale={safe_size}:-2` with `scale='min({safe_size},iw)':'min({safe_size},ih)':force_original_aspect_ratio=decrease` bounding-box scaling without upscaling portrait or small clips.
- [x] Pooled `httpx.AsyncClient` across batch completions (`AsyncAiClient.__aenter__`/`__aexit__`/`aclose()` wired in `QueueService.run_job()`), offloaded SSRF DNS validation (`validate_ai_base_url_async()`, `assert_safe_redirect_async()`, `resolve_*_endpoint` via `asyncio.to_thread()`), and bounded WS subscriber queues (`WS_SUBSCRIBER_QUEUE_MAXSIZE = 1000` with drop-oldest on `queue.Full` in `backend/app/core/logger.py`).
- [x] Delivered owner-confirmed Sub-Phase `6.7` UX/maintenance/path enhancements: `"Don't show this dialog again"` (`skip_move_originals_confirm`) on destructive source cleanup dialogs (`dialog_modal.js`, `workspace.js`, `schemas.py`, `validators.js`), `Maintenance & Reset` section in `frontend/pages/settings.js` with `POST /api/settings/reset` (`backend/app/api/settings.py`) and Windows-safe `POST /api/system/factory-reset` (`backend/app/api/system.py`), and consolidated `%LOCALAPPDATA%\.rjautometadata\tools\` path (`config.py`, `main.ts`, `dependency_service.py`, `tests/backend/conftest.py`, `AGENTS.md`, `docs/ARCHITECTURE.md`) with legacy tools migration.
- [x] Expanded backend & frontend regression suites (`70` frontend `node --test`, `186` backend `pytest`) and passed `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 6.8 — `build(tools): pin FFmpeg hash, add lockfile, CI, and dev safety` `[COMPLETE]`
- [x] Pin FFmpeg in `backend/app/data/tools_manifest.json` (`9.1`, `https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip`, hardcoded `expected_sha256`, `sha256_url: null`), verify live upstream SHA-256 digests for ExifTool `13.64`, Ghostscript `10.08.0`, and FFmpeg `9.1`, and enforce fail-closed SHA-256 validation in `backend/app/services/dependency_service.py` (`load_tool_manifest()` & pre-stream `download_tool()`).
- [x] Update `backend/app/core/ai_client.py` model filtering, token limit extraction (`max_input_tokens`, `architecture.context_window`/`max_completion_tokens`), structural Tier 2C `output_modalities` / KoboiLLM `mode` / `shutdown_date` / `expiration_date` checks, updated `MODEL_DENYLIST_REGEX`/`MODEL_ALLOWLIST_REGEX` (allowing `gemma-4-*`, keeping `gemini-2.5-flash-lite` & `gemini-3.5-flash-lite`), and `_supports_low_reasoning_effort()` per owner-confirmed rules.
- [x] Switch `electron/package.json` `pack` from `npx --yes` to `pnpm exec electron-builder --win`, remove undeclared `--collect-data tzdata` from `scripts/build.ps1`, commit `backend/uv.lock`, add `.github/workflows/ci.yml` (`windows-latest` running `scripts/check.ps1`), harden `scripts/dev.ps1` listening-port PID command-line inspection, fix `backend/app/api/providers.py` docstring (`6` presets), and add `scripts/cdp_smoke.mjs`.
- [x] Expand unit/contract tests (`tests/backend/unit/{test_dependency_service,test_ai_client}.py`, `tests/frontend/ui_contracts_and_lint.test.mjs`), pass `.\scripts\check.ps1` (`[CHECK_OK]`: `71` frontend `node --test`, `188` backend `pytest`), and pass `node scripts/cdp_smoke.mjs --mode dev` (`[CDP_SMOKE_OK]`, `0` errors) + inline docs updated & committed.

#### Sub-Phase 6.9 — `build(licenses): complete third-party notices and bundle in dist` `[COMPLETE]`
- [x] Traverse declared runtime extras (`uvicorn[standard]` -> `websockets`, `httptools`, `PyYAML`, `watchfiles`, `python-dotenv`, skipping non-win32 `uvloop`) via `packaging.requirements.Requirement` + fallback parser and detect `resvg_py` license from `License-File` / `dist-info/licenses/LICENSE` (`_detect_license_from_text()`, `_extract_license_from_files()`) in `scripts/generate_licenses.py`, regenerating `THIRD_PARTY_LICENSES.md` (`newline="\n"`) with zero `See package metadata` placeholders and synced `electron` `45.6.1`.
- [x] Bundle `../LICENSE` -> `LICENSE` and `../THIRD_PARTY_LICENSES.md` -> `THIRD_PARTY_LICENSES.md` in `electron/package.json` `build.extraResources` for NSIS and Portable builds.
- [x] Resolve carryover fixes: fixed `get_legacy_windows_tools_dir()` and per-tool fallback in `migrate_legacy_tools_dir()` (`backend/app/core/config.py`) so default `RJ_APP_DATA_DIR` / `RJ_TOOLS_DIR` injected by Electron still migrate remaining legacy tools (`tests/backend/unit/test_db_and_settings.py`), added mid-flight `submitting` lock to `openConfirmDialog()` (`frontend/components/dialog_modal.js`, `tests/frontend/pages_and_controls.test.mjs`), and removed leftover `'.webp'` from `ALLOWED_OPEN_FILE_EXTENSIONS` (`electron/src/main.ts`).
- [x] Add `tests/backend/unit/test_generate_licenses.py` and `Sub-Phase 6.9` contracts in `tests/frontend/ui_contracts_and_lint.test.mjs`; verify `.\.venv\Scripts\python.exe scripts\generate_licenses.py`, Ruff clean on `scripts/generate_licenses.py`, and `.\scripts\check.ps1` (`[CHECK_OK]`: `73` frontend `node --test`, `192` backend `pytest`) + inline docs updated & committed.

#### Sub-Phase 6.10 — `chore(release): prepare v4.0.0 docs, changelog, and manifests` `[COMPLETE]`
- [x] Rewrite `README.md` (`v4.0.0`, MIT License, 6 AI providers, 22 media formats, on-demand CLI tools, 6 CSV platforms, zero native emoji) and `CONTRIBUTING.md` (fixing broken `Section 13` reference), author `CHANGELOG.md` `[4.0.0]` (including MIT transition, fresh v4 setup, and unsigned Windows SmartScreen notes while removing historical dingbat symbols), and synchronize stale governance/architecture docs (`AGENTS.md`, `DESIGN.md`, `docs/INDEX.md`, `docs/GIT_POLICY.md`, `docs/ARCHITECTURE.md`).
- [x] Bump canonical root `package.json` to `4.0.0`, synchronize `electron/package.json` and `backend/pyproject.toml` via `scripts/sync_version.py`, refresh `backend/uv.lock` (`4.0.0`), sync `.venv` (`--extra dev --extra build --frozen`), and regenerate `THIRD_PARTY_LICENSES.md`.
- [x] Clean up 17 untracked/ignored local v3 remnants (`v3.11.*`/`v3.12.*` folders/zips, `dist_nuitka/`, `installers/`, `tools/`, `setup.iss`), copy `SC.url` + `SUPPORT ME.url` to root and bundle them in `scripts/build.ps1` `releases/v4.0.0.zip`, and add `Sub-Phase 6.10` hygiene contracts to `tests/frontend/ui_contracts_and_lint.test.mjs`.
- [x] Pass full `.\scripts\check.ps1` (`[VERSION_OK] 4.0.0`, Electron `tsc` + build, `74` frontend `node --test`, `192` backend `pytest`, Ruff & git hygiene clean), `.\scripts\build.ps1 -Clean` (`dist/setup.exe`, `dist/RJ Auto Metadata-Portable-4.0.0-x64.exe`, `releases/v4.0.0.zip` w/ 7 verified entries), and `node scripts/cdp_smoke.mjs --mode dist` (`[CDP_SMOKE_OK] mode=dist version=4.0.0 routes=5 errors=0`); awaiting owner approval for `Section 7.C` merge, tag, and push.

---

### Phase 7: v4.0.1 Immediate Hotfix Patch (`task/hotfix-stability-data-safety`) `[COMPLETE]`

#### Sub-Phase 7.1 — `fix(queue): guard DecompressionBombError and run_job crash wedge` `[COMPLETE]`
- [x] Catch `PIL.Image.DecompressionBombError` across all Pillow open paths in `backend/app/services/media_prep_service.py` (`prepare_image_for_vision`, `rasterize_svg_to_vision_jpg`, `rasterize_eps_ai_to_thumbnail_jpg`, `_extract_gif_frames_pillow_sync`) and `backend/app/services/thumbnail_service.py` (`seed_thumbnail_from_preview`, `get_or_create_thumbnail`), mapping to item-fatal `MediaPrepError(code="IMAGE_TOO_LARGE", is_item_fatal=True)` (propagated via `pipeline_service.py`) and HTTP `422` `ThumbnailError(code="IMAGE_TOO_LARGE", status_code=422)`.
- [x] Harden `QueueService` (`backend/app/services/queue_service.py`): guard `out_path.stat()`/`is_file()`/`resolve()` in `_cleanup_verified_originals()`; cancel/await orphaned `asset_task` and sibling workers on worker crash or cancellation; wrap `run_job()` in `except BaseException:` to persist terminal `FAILED`/`INTERRUPTED` DB state and emit `job_finished` before clearing `_active_runtime`; attach a `runner_task` done-callback consuming exceptions cleanly; and reconcile stale DB `RUNNING`/`STOPPING` jobs in `stop_job()` when no live in-memory runner exists.
- [x] Add unit and integration regression tests (`tests/backend/unit/{test_media_prep_service,test_queue_and_pipeline}.py`, `tests/backend/integration/test_phase4_api_and_ws.py`); pass `.\.venv\Scripts\pytest.exe -c backend/pyproject.toml tests/backend/ -v` (`198 passed`), Ruff clean, and `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 7.2 — `fix(export): preserve manual categories, inject_keywords, and shortcuts` `[COMPLETE]`
- [x] Update `resolve_adobe_stock_category()` and `resolve_shutterstock_category()` (`backend/app/services/category_service.py`) so explicit/persisted Adobe Stock and Shutterstock categories are honored even when `auto_category=False` (skipping only keyword-scoring and video `"Nature"` fallback), while gating AI-hallucinated category persistence in `backend/app/services/pipeline_service.py` when `config.auto_category` is `False`.
- [x] Update `sanitize_keywords()` (`backend/app/core/sanitizer.py`) so `inject_keywords` undergo lightweight structural normalization (`_normalize_single_manual_keyword`) without AI trademark/general blocklists or the 2-word cap and prepend ahead of sanitized AI keywords (trimming trailing AI tags under `target_count`, keeping Vecteezy `strip_filetype_keywords=True` strictly at CSV export), and pass `preserve_manual_keywords=True` + `inject_keywords=""` to `embed_metadata()` in `backend/app/services/pipeline_service.py`.
- [x] Prefix explicit `URL=https://...` schemes with `[InternetShortcut]` headers in `SC.url` (`https://github.com/riiicil`) and `SUPPORT ME.url` (`https://s.id/rjsupport`), reconcile `docs/INDEX.md:43` (`GitHub profile shortcut`), add unit and contract regression tests, and pass `pytest tests/backend/` (`201 passed`), `node --test tests/frontend/ui_contracts_and_lint.test.mjs`, Ruff clean, and `.\scripts\check.ps1` (`[CHECK_OK]`) + inline docs updated & committed.

#### Sub-Phase 7.3 — `fix(secrets): block enc:v1 leaks, string bypass, and hidden key edits` `[COMPLETE]`
- [x] Reject undecrypted `enc:v1:...` tokens locally with `AiClientError(..., code="SAFE_STORAGE_UNAVAILABLE", status=503)` inside `backend/app/core/ai_client.py:build_provider_headers()`, `backend/app/services/provider_service.py:resolve_effective_keys()`, `backend/app/services/pipeline_service.py:_resolve_provider_keys()`, and `backend/app/services/queue_service.py:_preflight_runtime_config()`, registering `"SAFE_STORAGE_UNAVAILABLE"` in `JOB_FATAL_AI_ERROR_CODES` (`errors.py`) and HTTP `503` mappings (`providers.py`, `jobs.py`).
- [x] Normalize string key pools via `normalize_provider_key_map()` before `unmask_preserved_secrets()` in `backend/app/api/{settings,jobs}.py`, match provider dict keys case-insensitively, remove ambiguous bullet-index guesswork, and reject incoming key fragments containing `\u2022` (`MaskedSecretInputError` -> HTTP `400 API_KEY_INVALID`) across `security.py`, `settings.py`, `jobs.py`, and `provider_service.py`.
- [x] Update `#wsApiKeysInput` in `frontend/pages/workspace.js` and `frontend/styles/components.css` (`.textarea-control.is-keys-masked`) to remain password-style directly editable while masked (`readOnly = false`, `-webkit-text-security: disc`, `copy`/`cut` blocked while masked) backed by real decrypted keys hydrated on demand via `revealProviderKeys`, eliminating literal `\u2022` editing corruption.
- [x] Fix `scripts/dev.ps1` (Electron owns backend spawning & OS `safeStorage` in normal dev mode; quoted `@("`"$backendEntry`"")` under `-SmokeTest`; unconditional `-Port` propagation) and `electron/src/main.ts` (`parseConfiguredBridgePort()`, `probeBridgeHealth()`, `buildExternalBridgeSafeStorageStatus()` honoring loopback `RJ_BRIDGE_PORT`/`RJ_META_BRIDGE_URL` and syncing `/health` `safe_storage_ok`); add regression tests and pass `.\scripts\check.ps1` (`203` pytest, `78` frontend `node --test`, Electron `tsc`/build, Ruff clean) and `.\scripts\dev.ps1 -SmokeTest -Port 8779` (`[SMOKE_OK]`) + inline docs updated & committed.

#### Sub-Phase 7.4 — `fix(tools): fix msiexec space quoting and Factory Reset WAL unlink` `[COMPLETE]`
- [x] Fix `_resolve_7z_extractor()` in `backend/app/services/dependency_service.py` with `_build_msiexec_admin_command()` (Windows inner `TARGETDIR="..."` value quoting, `shell=False`, no trailing backslash, rejecting quotes/`%`/control chars and drive-root targets) and `_format_msiexec_failure()` (handling MSI exit codes `1639`/`1618`/`1603` cleanly with sanitized, truncated stderr diagnostics), plus spaced-path and exit-code regression tests.
- [x] Fix `factory_reset_endpoint()` in `backend/app/api/system.py` (`_wipe_sqlite_database()`) to run `PRAGMA wal_checkpoint(TRUNCATE)` before disposing the engine, unlink `metadata.sqlite3` strictly before `-wal` and `-shm`, and return HTTP `500` (`X-Error-Code: FACTORY_RESET_DB_FAILED`) when sidecar removal or fallback `DELETE`/`VACUUM` fails; add regression tests and pass `.\scripts\check.ps1` (`209` backend `pytest`, `78` frontend `node --test`, Electron `tsc`/build, Ruff clean) + inline docs updated & committed.

#### Sub-Phase 7.5 — `fix(ui): fix Logs eviction, item_update ID match, and modal edit loss` `[COMPLETE]`
- [x] Separate per-job hydrated log storage (`state.logsByJobId`, `setJobLogs()`, `getJobLogs()`, bounded to `12` LRU job buckets of `500` entries each) from the live 500-entry `state.logs` ring buffer across `frontend/state.js` and `frontend/pages/logs.js` so switching to older jobs never evicts their logs.
- [x] Fix `AppStore.applyWsEvent('item_update')` (`frontend/state.js`) to match strictly by `evt.item_id` when present (falling back to `evt.filename` only when `evt.item_id` is absent) so multi-folder batches sharing filenames never corrupt sibling items.
- [x] Guard Single and Bulk Metadata Editor modals (`frontend/components/item_detail_modal.js`, `frontend/styles/components.css`) against silent unsaved-edit loss: keep Single Edit open with `#modalUnsavedGuardHost` (`Retry & Close` / `Discard & Close`) if `flushAutosave()` rejects, prompt via in-modal `#bulkModalConfirmHost` before discarding dirty Bulk edits (`Escape`/backdrop/`Close`/`Cancel`, with second-`Escape` safely dismissing the confirm prompt), and warn before clearing unsaved `Chips` <-> `Raw CSV` keyword edits on tab switch; add frontend regression tests and pass `.\scripts\check.ps1` (`81` frontend `node --test`, `209` backend `pytest`, Electron `tsc`/build, Ruff clean) + inline docs updated & committed.

#### Sub-Phase 7.6 — `chore(release): prepare v4.0.1 hotfix docs, changelog, and build` `[COMPLETE]`
- [x] Bump canonical root `package.json` to `4.0.1`, synchronize `electron/package.json` (`4.0.1`) and `backend/pyproject.toml` (`4.0.1`) via `scripts/sync_version.py`, refresh `backend/uv.lock` (`4.0.1`) and `.venv` (`--extra dev --extra build --frozen`), update `README.md`, `CHANGELOG.md` `[4.0.1]`, and `tests/frontend/ui_contracts_and_lint.test.mjs`, and verify Sub-Phase `7.5` (`09ed4da`, `0` findings).
- [x] Pass full `.\scripts\check.ps1` (`[VERSION_OK] 4.0.1`, Electron `tsc` + build, `81` frontend `node --test`, `209` backend `pytest`, Ruff & git hygiene clean), `.\scripts\build.ps1 -Clean` (`dist/setup.exe`, `dist/RJ Auto Metadata-Portable-4.0.1-x64.exe`, `releases/v4.0.1.zip` with 7 verified entries and `dist/win-unpacked/resources/{LICENSE,THIRD_PARTY_LICENSES.md}`), and `node scripts/cdp_smoke.mjs --mode dist` (`[CDP_SMOKE_OK] mode=dist version=4.0.1 bridge=http://127.0.0.1:8765 routes=5 errors=0`); merged to `dev` (`b192b83`) and released as `v4.0.1` (`fb2c94e`).

---

### Phase 8: v4.0.2 Security, Electron Lifecycle & Active-Job Locking Patch (`task/security-electron-hardening`) `[COMPLETE]`

#### Sub-Phase 8.1 — `fix(security): harden SSRF redirects, IDNA, IP pinning, and redaction` `[COMPLETE]`
- [x] Harden `_send_with_safe_redirects()` (`backend/app/core/ai_client.py`) to propagate `initial_is_local = is_allowed_local_llm_url(url)` (`hop_allow_local`) into `validate_ai_base_url_async()` and `assert_safe_redirect_async()` on every hop so remote servers cannot redirect into local LLM ports (`11434`/`1234`), and wrap transport `SSRFBlockedError` into `AiClientError(code="SSRF_BLOCKED")`.
- [x] Normalize hostnames through IDNA ASCII and `httpx.URL` (`raw_host`) with `urllib.parse.urlparse()` differential checks inside `backend/app/core/security.py` (`_normalize_hostname_ascii()`, `is_blocked_hostname()`, `validate_ai_base_url()`), blocking Unicode fullwidth-dot/digit bypasses (`U+3002`, `U+FF0E`, `U+FF61`) even when `allow_local_llm=True`.
- [x] Implement resolved-IP pinning via `resolve_and_validate_host_ips()`, `PinnedSafeAsyncNetworkBackend(httpcore.AsyncNetworkBackend)`, and `SafePinnedAsyncHTTPTransport(httpx.AsyncHTTPTransport)` (`backend/app/core/security.py`, wired into `_build_async_client()` in `ai_client.py`) preserving TLS SNI and `Host` headers while eliminating DNS-rebinding TOCTOU and duplicate pre-connect `getaddrinfo` lookups.
- [x] Disable `/openapi.json` when `debug=False` (`backend/app/main.py`), remove CWD `env_file=".env"` loading (`backend/app/core/config.py`), redact `_EPHEMERAL_BRIDGE_TOKEN` and JSON-quoted secret keys in `redact_secrets()`, and raise the `mask_secret_value()` 4+4 edge reveal threshold to `len >= 14` (`backend/app/core/security.py`).
- [x] Add regression tests in `tests/backend/unit/{test_core_security_logger,test_ai_client}.py` (`67 passed`) and pass full `.\scripts\check.ps1` (`[CHECK_OK]`: `[VERSION_OK] 4.0.1`, Electron `tsc` + build, `81` frontend `node --test`, `214` backend `pytest`, Ruff & git hygiene clean) + inline docs updated & committed.

#### Sub-Phase 8.2 — `fix(electron): harden IPC scope, app protocol, CSP, and Fuses` `[COMPLETE]`
- [x] Add `isAllowedAppNavigationUrl()`, `isTrustedIpcSender()`, and `assertTrustedIpcSender(event)` across all 15 `ipcMain.handle()` handlers in `electron/src/main.ts`, split exact-file allowlists (`dynamicAllowedFiles` for `select-file`/`read-text-file`, `dynamicAllowedOpenFiles` for `select-files`) from `dynamicAllowedRoots`, reject drive roots and UNC/device paths in `extractAllowedJobRoots()`/`isAllowedOpenPath()` via `isUncOrDevicePath()`/`isFilesystemRootPath()`/`isSafeAllowedRootPath()`, and canonicalize `open-path`/`show-item-in-folder` via `fs.realpathSync`.
- [x] Enforce `stats.isFile()` and `fs.realpathSync` containment in `resolveAppProtocolPath()` and `protocol.handle('app', ...)`, add `will-attach-webview` and `will-redirect` guards, wrap `shell.openExternal` in `try/catch`, replace direct `safe_storage.bin` writes with `writeFileAtomicallySync()`, throw explicit port-exhaustion errors in `pickAvailableBridgePort()`, pin HTTP CSP headers dynamically to `activeBridgePort` and `app://rjam` (registering protocol/CSP after bridge port selection), and align `<meta>` CSP in `frontend/index.html`.
- [x] Enable hardened `build.electronFuses` in `electron/package.json`, add `scripts/verify_electron_fuses.mjs` wired into `scripts/build.ps1`, expand behavioral and contract regression tests in `tests/frontend/{preload_contract,ui_contracts_and_lint}.test.mjs`, and pass `.\scripts\check.ps1` (`[CHECK_OK]`: `82` frontend `node --test`, `214` backend `pytest`, Electron `tsc` + build, Ruff clean), `node scripts/cdp_smoke.mjs --mode dev` (`[CDP_SMOKE_OK]`, `0` errors), `.\scripts\build.ps1 -SkipTests` (`[FUSES_OK]`), and `node scripts/cdp_smoke.mjs --mode dist` (`[CDP_SMOKE_OK]`, `0` errors) + inline docs updated & committed.

#### Sub-Phase 8.3 — `fix(electron): add bridge crash recovery, clean exit, and userData lock` `[COMPLETE]`
- [x] Signal `uvicorn.Server.should_exit = True` on `POST /api/system/shutdown` (`backend/app/api/health.py`, `backend/run.py`) via `create_uvicorn_server()` (`timeout_graceful_shutdown=1`) + `parse_bridge_port()`, close tracked active WebSockets (`_active_websockets`), and set `Connection: close` with `_server_exit_delay_seconds = 0.01` (suppressed when `PYTEST_CURRENT_TEST` is set).
- [x] Unify `userData` and `sessionData` under `getElectronUserDataDir()` (`<appDataRoot>/electron-session`) via `prepareUnifiedElectronUserDataDir()` (migrating valid `os_crypt` `Local State` from `electron-session-dev` or default-mode roaming `%APPDATA%` without overwriting existing state) before `app.requestSingleInstanceLock()`, fix unreachable `taskkill` `spawnSync` fallback (`!res || res.error || res.status !== 0`), gate `second-instance`/`activate`/`showAndFocusMainWindow()` behind `shouldHandleWindowActivation({ startupComplete, isQuitting })` + `pendingSecondInstanceFocus`, kill hung backend processes on `waitForBridgeHealth()` timeout, add global `uncaughtException`/`unhandledRejection` cleanup, and add bounded 3-in-60s mid-session auto-restart (`evaluateBridgeAutoRestartBudget()`), `restartManagedBridge()`, `bridge:restart` IPC (`16` handlers), `window.rjMeta.restartBridge()`, and `window.rjMeta.onBridgeStatus(cb)` (`electron/src/main.ts`, `electron/src/preload.ts`).
- [x] Add backend and Electron regression tests (`tests/backend/unit/test_core_security_logger.py`, `tests/frontend/preload_contract.test.mjs`), pass `.\scripts\check.ps1` (`[CHECK_OK]`: `83` frontend tests, `215` pytest), `.\scripts\build.ps1 -SkipTests` (`[FUSES_OK]`), `cdp_smoke.mjs --mode dev/dist` (`[CDP_SMOKE_OK]`, `0` errors), and live isolated packaged <-> dev <-> packaged DPAPI continuity, zero-`taskkill` exit, and crash recovery (`[SUBPHASE_83_LIVE_OK]`) + inline docs updated & committed.

#### Sub-Phase 8.4 — `fix(ui): add API timeouts, WS watchdog, and active-job locks` `[COMPLETE]`
- [x] Add `ApiBridge` `AbortController` timeouts + `401` token cache invalidation, `#bridgeOfflineBanner` on `BRIDGE_UNREACHABLE`/WS failures, `ws_client.js` pong deadline watchdog + reconnect full resync, `key_reset`/decrypt-failure `#wsApiKeysInput` handling, active-job locking across Workspace/Settings/Results + `409` guards on `PUT /api/settings`, `POST /api/system/tools/{tool}/download`, and Reset lock coordination, passing `.\scripts\check.ps1` (`[CHECK_OK]`: `89` frontend `node --test`, `216` backend `pytest`) and `node scripts/cdp_smoke.mjs --mode dev` (`[CDP_SMOKE_OK]`, `0` errors) + inline docs updated & committed.

#### Sub-Phase 8.5 — `chore(release): prepare v4.0.2 security patch docs and build` `[COMPLETE]`
- [x] Bump canonical root `package.json` to `4.0.2`, synchronize `electron/package.json` (`4.0.2`) and `backend/pyproject.toml` (`4.0.2`) via `scripts/sync_version.py`, refresh `backend/uv.lock` (`4.0.2`) and `.venv` (`--extra dev --extra build --frozen`), update `README.md`, author `CHANGELOG.md` `[4.0.2]`, update release contract assertions in `tests/frontend/ui_contracts_and_lint.test.mjs`, and verify Sub-Phase `8.4` (`89f079d`, `0` findings).
- [x] Pass full `.\scripts\check.ps1` (`[VERSION_OK] 4.0.2`, Electron `tsc` + build, `89` frontend `node --test`, `216` backend `pytest`, Ruff & git hygiene clean), `.\scripts\build.ps1 -Clean` (`dist/setup.exe` `141.42 MB`, `dist/RJ Auto Metadata-Portable-4.0.2-x64.exe` `129.36 MB`, `[FUSES_OK]`, `dist/win-unpacked/resources/{LICENSE,THIRD_PARTY_LICENSES.md}`, `releases/v4.0.2.zip` `141.45 MB` with `7` verified entries), and `node scripts/cdp_smoke.mjs --mode dist` (`[CDP_SMOKE_OK] mode=dist version=4.0.2 bridge=http://127.0.0.1:8765 routes=5 errors=0`); pause cleanly at the `v4.0.2` Owner Checkpoint before `dev`/`main` merge, tagging, or GitHub push.

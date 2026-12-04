# Architecture Specification — RJ Auto Metadata

## 1. System Overview

**RJ Auto Metadata** (`v4.0.0` architecture) is a local-first, AI-powered microstock metadata generator, ExifTool embedder, and 6-platform CSV exporter. It replaces the legacy v3.12.3 single-process CustomTkinter monolith (archived read-only on `legacy`) with a hardened **Electron (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `X-Bridge-Token`, `app://rjam/`) + Zero-Build Vanilla HTML/CSS/ESM + FastAPI (Python 3.11+) + SQLModel/SQLite WAL** stack styled via **Raycast Dark Precision** ([`DESIGN.md`](../DESIGN.md)).

```mermaid
flowchart LR
  subgraph Shell["Electron Shell (sandbox: true, offline CSP)"]
    Main["electron/src/main.ts (X-Bridge-Token, safeStorage, RJ_APP_VERSION, RJ_TOOLS_DIR, 9s graceful teardown)"]
    Preload["electron/src/preload.ts (contextBridge window.rjMeta)"]
    UI["Zero-Build Vanilla ESM UI (app://rjam/ - Workspace / Results / Logs / Settings / About)"]
  end

  subgraph Backend["FastAPI Local Bridge (127.0.0.1 via backend/run.py)"]
    Sec["BridgeAuthMiddleware (X-Bridge-Token HTTP + WS)"]
    API["REST and WS Routers (/health, /api/settings, /providers, /folders, /jobs, /logs, /exports, /system, /ws/jobs)"]
    Queue["QueueService + Circuit Breaker (SQL GROUP BY Rollups, Graceful/Force Stop, Partial Retry)"]
    AI["Universal Async AI Gateway (Pooled httpx, 4-Tier Filter, Async SSRF Guard, Sanitizer)"]
    Media["MediaPrepService + ThumbnailService (1024px/q82 + .psd, cache/thumbs 560px, resvg-py, Ghostscript -dSAFER, Video Frames)"]
    Meta["ExifService + CategoryService + CsvService (Declarative Profiles, 6 Platforms)"]
    DB["SQLite WAL (%LOCALAPPDATA%/.rjautometadata/metadata.sqlite3 — jobs, job_items, job_logs, settings)"]
    Tools["On-Demand Tools (%LOCALAPPDATA%/.rjautometadata/tools/ via dependency_service.py)"]
    Logs["Date-Foldered Logs (logs/YYYY-MM-DD/ with secret redaction)"]
  end

  Main -->|"spawns & injects token/key/paths"| Backend
  Main -->|"loads app://rjam/"| UI
  UI -->|"REST + WS + X-Bridge-Token"| Sec
  Sec --> API
  API --> Queue
  API --> AI
  API --> Tools
  Queue --> DB
  Queue --> Logs
  Queue --> Media
  Queue --> AI
  Queue --> Meta
```

---

## 2. Repository Layout (`v4.0.0`)

```text
RJ_Auto_Metadata/
├── AGENTS.md, CLAUDE.md, DESIGN.md, README.md, CHANGELOG.md, CONTRIBUTING.md, LICENSE, THIRD_PARTY_LICENSES.md
├── package.json, pnpm-lock.yaml, pnpm-workspace.yaml, .gitattributes, .gitignore, .github/workflows/ci.yml
├── resources/icons/{app.ico,app.png}
├── docs/
│   ├── INDEX.md, DOCS_STYLE.md, ARCHITECTURE.md, GIT_POLICY.md
│   ├── CURRENT_STATE.md, HANDOFF.md, ROADMAP.md, DECISIONS.md
│   ├── references/{platform_csv_schemas,exiftool_format_matrix}.md
│   └── agent-logs/YYYY-MM-DD.md
├── electron/
│   ├── package.json, tsconfig.json
│   └── src/{main.ts,preload.ts}
├── frontend/
│   ├── index.html, app.js, router.js, state.js
│   ├── assets/{logo_rj.png,fonts/}
│   ├── styles/{tokens,reset,layout,components,pages}.css
│   ├── components/{icons,donation,custom_select,custom_controls,toast,tooltip,pagination,modal_focus,dialog_modal,workspace_preview_modal,item_detail_modal}.js
│   ├── services/{api_bridge,ws_client,settings_autosave,thumbnail_loader,sound,validators}.js
│   └── pages/{workspace,results,logs,settings,about}.js
├── backend/
│   ├── pyproject.toml, uv.lock, run.py
│   └── app/
│       ├── main.py
│       ├── core/{config,security,logger,ai_client,ai_prompt,provider_presets,sanitizer,errors}.py
│       ├── data/tools_manifest.json
│       ├── db/{models,database}.py
│       ├── schemas/{__init__,schemas}.py
│       ├── api/{health,settings,providers,folders,jobs,logs,exports,system}.py
│       └── services/{dependency_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,queue_service,pipeline_service}.py
├── tests/
│   ├── backend/{conftest.py,fixtures/,unit/,integration/}
│   └── frontend/{_dom_shim.mjs,*.test.mjs}
└── scripts/{dev,app,build,check}.ps1, scripts/app.bat, scripts/{generate_licenses,sync_version}.py, scripts/cdp_smoke.mjs
```

---

## 3. End-to-End Processing Pipeline

1. **Stage 1 — Pre-Flight Validation & Job Materialization (`api/folders.py`, `queue_service.py`):**
   - Validates `source_paths[]` or `input_dir` inventory (`recursive=False` by default across all 22 supported extensions: `.jpg`, `.jpeg`, `.png`, `.tiff`, `.tif`, `.psd`, `.ai`, `.eps`, `.svg`, `.mp4`, `.mov`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, `.3gp`), verifies `output_dir` writability, and enforces mandatory `editorial_location` + `YYYY-MM-DD` `editorial_date` preflight (`EDITORIAL_METADATA_REQUIRED`) when `editorial_content` is enabled **before** dispatching any AI call.
   - Creates a `Job` row and 1 `JobItem` row per asset (`status=pending`), storing effective snapshot settings and `JobItem.size_bytes` in SQLite WAL.
2. **Stage 2 — Single-Pass Media Prep & Persistent Canonical `560px` Thumbnail Cache (`services/media_prep_service.py`, `services/thumbnail_service.py`):**
   - Allocates a per-job scratch directory inside `%LOCALAPPDATA%\.rjautometadata\temp\<job_id>` cleaned up in `try/finally` and startup recovery, bounded by per-event-loop `WeakKeyDictionary` semaphores (`compute_heavy_subprocess_limit` `2..4` for FFmpeg/Ghostscript + `compute_light_media_limit` `<=6` for Pillow/resvg) so high AI `workers` (`1-100`) never saturate host CPU/RAM.
   - **Images & Photoshop PSD (`.jpg`/`.jpeg`/`.png`/`.tiff`/`.tif`/`.psd`)**: Single-pass context-managed resize (`1024px` longest edge, JPEG quality `82`, configurable) using atomic temp replace; `.psd` reads Photoshop composite preview via Pillow (`img.load()` + 16-bit normalization, raising `PSD_PREP_FAILED` when saved without *Maximize Compatibility*).
   - **Vectors (`.svg`, `.eps`, `.ai`)**: `.svg` via `resvg-py` with external URI fetches disabled and bounded dimension scaling (`_parse_svg_dimensions()`), zero GTK3/CairoSVG; `.eps`/`.ai` via Ghostscript strictly with `-dSAFER` and `--` (using fast direct-JPEG `build_ghostscript_thumbnail_args()` `-sDEVICE=jpeg -dJPEGQ=80 -r96` for thumbnails).
   - **Videos & Motion (`.mp4`, `.mov`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, etc.)**: Extracts 3 representative frames via FFmpeg (`-threads 2`, or OpenCV fallback; Pillow static-GIF fallback for single-frame `.gif`) normalized uniformly as `list[Path]`; `thumbnail_service.py` stores canonical `CANONICAL_THUMB_SIZE_PX = 560` master JPEGs under persistent `%LOCALAPPDATA%\.rjautometadata\cache\thumbs\` (immune to `cleanup_stale_temp_dirs()`, with throttled off-loop LRU eviction via `asyncio.to_thread()`, FFmpeg bounding-box `scale='min({safe_size},iw)':'min({safe_size},ih)':force_original_aspect_ratio=decrease` `<= 4` concurrent without upscaling portrait or small clips, and `seed_thumbnail_from_preview()` pre-warming both source and post-EXIF output caches).
3. **Stage 3 — Universal OpenAI-Compat Vision Gateway (`core/ai_client.py`, `core/ai_prompt.py`, `core/sanitizer.py`):**
   - Dispatches multimodal Chat Completions payloads using a batch-pooled `httpx.AsyncClient` (`AsyncAiClient.__aenter__`/`__aexit__`, `max_retries=0`, `workers` `1-100`) with `asyncio.to_thread()` SSRF DNS validation (`validate_ai_base_url_async()`, `assert_safe_redirect_async()`) across 6 canonical presets (`Gemini`, `OpenAI`, `OpenRouter`, `KoboiLLM` `https://api.koboillm.com/v1`, `Aivene` `https://api.aivene.com/v1`, or `Custom`; removed legacy providers `Groq`/`Mistral`/`Blackbox`/`iLabs` normalize gracefully via `normalize_legacy_provider()` to `Gemini` or `Custom`), requiring a user-selected model (`MODEL_SELECTION_REQUIRED` if empty; zero hardcoded fallback models).
   - Filters live `/models` catalogs via the 4-tier filter + `Show all` toggle (`output_modalities` text/non-image check, KoboiLLM `"chat"` mode check, 30-day `shutdown_date`/`expiration_date` exclusion, `max_input_tokens`/`context_window`/`max_completion_tokens` extraction, and updated `_supports_low_reasoning_effort()`).
   - Wires prompt controls (`AI Guidance` unifying `custom_instruction` + legacy `hint` fallback, `inject_keywords`, `title_min_words`, `title_max_chars`, `desc_min_words`, `desc_max_chars`, `keyword_count`, presets `Detailed`/`Balanced`/`Less`/`Custom`, opt-in `auto_detect_mature_nudity`, and `editorial_content` deterministic metadata).
   - Performs HTTP `400` parameter self-healing (`response_format`, `temperature`, `max_tokens`/`max_completion_tokens`), `Retry-After` key cooldown rotation on `429`/`5xx`, dead-key failover on `401`/`402`/`403`, case-insensitive JSON repair, word-boundary `smartClamp`, AI blocklist/trademark filtering, and separate `sanitize_manual_keywords()` preserving explicit user-entered stock/Editorial keywords and multi-word phrases across edits, EXIF re-embed, and CSV export.
4. **Stage 4 — Non-Destructive Copy, Rename & Declarative ExifTool Embedding (`services/exif_service.py`):**
   - Copies asset to output (optional auto-foldering into `Images/` / `Vectors/` / `Videos/` and collision-safe Unicode + Windows-reserved-name-safe filename sanitization while keeping CSV `Title` decoupled). Original input files are **never deleted by default**. Opt-in `move_processed_originals` cleanup runs only after copy, EXIF write, SQLite DB commit, and CSV export verification, checking per-item `exported_item_ids` so unexported formats in mixed batches are preserved, and skipping cleanup completely on Force Stop / `force_cancel_event`.
   - Applies declarative `EMBED_PROFILES` rules (`xmp_iptc`, `psd_xmp`, `video_quicktime_xmp`) via persistent `ExifToolWorker` (`-stay_open True -@ -`, filtering standalone `"--"` lines in stdin mode while retaining `"--"` in one-shot argfile mode, bounded timeout + process-tree kill on cancel), performs pre-spawn magic-byte format mismatch checks (`detect_format_mismatch`, including `8BPS` for `.psd`), retries minor EXIF/MakerNote errors with `-m` for `.jpg`/`.jpeg`/`.tiff`/`.tif`/`.eps`/`.ai`/`.psd`, classifies diagnostic failures (`format_mismatch`, `read_only_or_locked`, `corrupted_container`), preserves `item.keywords_json` verbatim on single/bulk EXIF re-embed (`inject_keywords=""`, `keyword_count=50`, `preserve_manual_keywords=True`), and emits `_humanize_exif_status(exif_status, error_category)` logs.
5. **Stage 5 — AI-First Category Resolution & 6-Platform CSV Export (`services/category_service.py`, `services/csv_service.py`):**
   - Validates AI-returned `adobe_stock_category` (`1..21`) and canonical `shutterstock_category` (`26` Image / `19` Video, strictly `"Arts"`) first, falling back to weighted keyword scoring when invalid or missing.
   - Resolves default CSV exports to `<Output Folder>/output_csv` via `resolve_csv_output_dir()`, enforces per-platform `PLATFORM_SUPPORTED_EXTENSIONS` filtering (skipping CSV writes when `0` compatible completed assets exist), invalidates only affected exported CSVs via `mark_job_csvs_dirty(job, platforms=...)`, exports via `csv.writer` across all 6 aligned platform schemas (`Adobe Stock` 5-col, `Shutterstock` 7-col w/ idempotent `format_shutterstock_editorial_description()`, `123RF` 5-col, `Vecteezy` 6-col physical w/ trailing empty `Id=""` while UI preview shows 5 data columns, `Depositphotos` 5-col, `Miri Canvas` 6-col w/ `"Video"` auto-detect), tracks per-item `exported_item_ids`, and surfaces `PermissionError` / `423 CSV_FILE_LOCKED`.
6. **Stage 6 — Circuit Breaker, SQL Rollups, Stop Control & Crash Recovery (`queue_service.py`, `models.py`, `database.py`):**
   - Splits `JOB_FATAL_AI_ERROR_CODES` (auth/billing/config/SSRF -> immediate batch trip) from `ITEM_FATAL_AI_ERROR_CODES` (`MODEL_REFUSAL`, `IMAGE_NOT_FOUND`, `UNSUPPORTED_IMAGE_FORMAT` -> fails only the affected item without auto-retry or batch circuit breaking), while tripping the circuit breaker after 3 consecutive transient errors.
   - Computes job rollups and batched job-list counts via SQL `SELECT status, COUNT(*) ... GROUP BY status` (`compute_job_rollup_from_counts()`, `active=True` mid-run protection) and serves persisted `JobItem.size_bytes` without disk `stat()` syscalls.
   - Supports two-stage **Graceful Stop** and **Force Stop**, partial `retry-failed` recovery, and startup recovery marking stale `running` jobs/items `interrupted`/`failed`.

---

## 4. REST, WebSocket & Security Boundaries

- **Per-Launch `X-Bridge-Token`**: Required on all `/api/*` and `/ws/*` routes (`401`/`403` otherwise); `GET /health` remains unauthenticated (`safe_storage_ok` included). CORS exposes `X-Total-Count` and `X-Error-Code`.
- **Fail-Closed `safeStorage` & Secret Redaction**: Encrypting secrets without `RJ_SAFE_STORAGE_KEY` fails closed with `SafeStorageUnavailableError` (`503 SAFE_STORAGE_UNAVAILABLE`, unless `RJ_ALLOW_PLAINTEXT_SECRETS=1` in tests). Non-sensitive `safe_storage` diagnostics (`available`, `key_reset`, `decrypt_failures`, `reason`) are exposed via `/health`, `GET /api/system/security-status`, and `GET /api/settings`.
- **Core Endpoints**:
  - `GET /health`
  - `POST /api/system/shutdown`, `GET /api/system/security-status`, `POST /api/system/open-logs`, `POST /api/system/factory-reset`, `GET /api/system/dependencies`, `GET /api/system/downloads/status`, `POST /api/system/tools/{tool}/download`
  - `POST /api/folders/validate`, `POST /api/folders/inspect-sources`, `GET /api/folders/thumbnail`
  - `GET /api/settings`, `PUT /api/settings`, `POST /api/settings/reset`, `POST /api/settings/reveal-keys` (`Cache-Control: no-store`, zero log emission)
  - `GET /api/providers`, `POST /api/providers/models` (4-tier filter + `Show all`), `POST /api/providers/verify-keys`
  - `POST /api/jobs`, `GET /api/jobs`, `GET /api/jobs/{id}`, `GET /api/jobs/{id}/items` (`limit` up to `5000`), `GET /api/jobs/{id}/logs`, `PATCH /api/jobs/{id}/items/{item_id}`, `POST /api/jobs/{id}/stop`, `POST /api/jobs/{id}/retry-failed`, `DELETE /api/jobs/{id}`
  - `GET /api/logs` (chronological SQLite `job_logs` w/ legacy `*_<uid8>.log` fallback & secret redaction)
  - `GET /api/assets`, `GET /api/assets/{item_id}`, `PATCH /api/assets/{item_id}`, `POST /api/assets/bulk-patch`, `POST /api/assets/{item_id}/re-embed`, `POST /api/assets/bulk-reembed-exif`, `GET /api/assets/{item_id}/thumbnail`, `DELETE /api/assets/{item_id}`, `POST /api/assets/bulk-delete`
  - `GET /api/exports/{job_id}`, `POST /api/exports/{job_id}` (`423 CSV_FILE_LOCKED` pre-check)
  - `WS /ws/jobs` (bounded `WS_SUBSCRIBER_QUEUE_MAXSIZE = 1000` drop-oldest queues streaming `pipeline_step`, `item_update`, `log` w/ `db_job_id`, `circuit_breaker`, `csv_export`, and `job_finished`)
- **On-Demand Tools & Electron Lifecycle**: `tools_manifest.json` pins SHA-256 checksums for `ExifTool 13.64`, `Ghostscript 10.08.0`, and `FFmpeg 9.1` with fail-closed checksum enforcement and strictly monotonic progress (`connecting` `0%` -> `downloading` `0..95%` -> `extracting` `96%` -> `installed` `100%`) in `dependency_service.py` under `%LOCALAPPDATA%\.rjautometadata\tools\`; Ghostscript extracts unelevated via system `7z.exe` or SHA-256-verified `7z2409-x64.msi` (`msiexec /a`) without UAC prompts. Electron `45.6.1` (`sandbox: true`, `contextIsolation: true`) unifies shared `safe_storage.bin` w/ async `safeStorage`, sets `BRIDGE_SHUTDOWN_TIMEOUT_MS = 9_000` + `waitForProcessExit()` before `taskkill /T /F`, minimizes renderer IPC (no exposed DPAPI encrypt/decrypt or arbitrary `readImageDataUrl`), and bundles `LICENSE` + `THIRD_PARTY_LICENSES.md` via `extraResources`.

---

## 5. UI Architecture & Verification Strategy

### UI Architecture (`frontend/` + `electron/`)
- **Shell**: `36px` frameless titlebar with dynamic `#appVersionTag` pill & `40px` window controls + `48px` fixed 5-route activity bar (`Workspace #/` `Ctrl+1`, `Results #/results` `Ctrl+2`, `Logs #/logs` `Ctrl+3`, `Settings #/settings` `Ctrl+4`, and `About #/about` `Ctrl+5` anchored in `.sidebar-footer`) + `#appSystemBanners` (`#bridgeOfflineBanner` w/ `Retry Connection` & `#safeStorageWarningBanner`) + balanced `.rc-ac-pagination` + docked `46px` `.hud-footer` + centered `.toast` alerts + `modal_focus.js` focus-trap/restore + `Ctrl+1..5` open-modal guard + WS reconnect non-log replay & active-job resync.
- **Pages & Modals**:
  - **Workspace (`#/`)**: Multi-source staging, Curator `.rc-studio-selection-bar`, `IntersectionObserver` lazy `560px` thumbs, structural-vs-in-place `patchQueueRowsInPlace()` rendering, double-click `WorkspacePreviewModal`, `360px` collapsible Inspector (5 smooth accordions w/ `aria-expanded` sync, `SettingsAutosave`, full-length hidden API key bullets, `AI Guidance`, `Auto-Detect Mature / Nudity`, `Editorial Content` w/ Start guard, destructive `Move / Delete Source Originals` confirm w/ `skip_move_originals_confirm`), `.hud-footer` (`Start` -> rotating donation CTA + `Stop` -> `Stopping + Force Stop` -> `Retry Failed` + `Clear` + `Reset`), and 2-button `Job Finished` popup + Web Audio chime.
  - **Results (`#/results`)**: `Gallery | CSV` switcher, synced job dropdown w/ inline delete, `5` sort keys (`order`, `filename`, `title_len`, `kw_count`, `size`), truncation notice (`#resTruncationNotice`) above `5000` items, `Grid | List` cards, Single-Item (`dirtyFields` sparse PATCH diff) & Bulk Metadata Editors (honoring `embed_png_xmp` for PNG EXIF + disabling bulk re-embed while dirty), inline CSV table (`aria-label` inputs, reversible Shutterstock datelines, MiriCanvas `Video` auto-detect), `360px` platform toggle cards, `423` lock retry, and `Export Complete` popup.
  - **Logs (`#/logs`)**: Persisted + live WebSocket session stream synced with Results job selection, level/search filters, inline job delete, and `Open Logs Folder`.
  - **Settings (`#/settings`)**: Single-scroll autosave layout with `Vision Media Prep & Global Defaults`, `External CLI Dependencies` (4-column `Tool | Version | Status | Action` table with centered `Status`/`Action`, 4-state download/lock machine & check-only `Installed` action), and `Maintenance & Reset` (`Open Logs Folder`, `Reset Settings`, `Factory Reset`).
  - **About (`#/about`)**: App identity (`MIT License · Zero Telemetry`), `Open Repository` / `Report Issue` actions, 5 social links, capability overview (22 formats, 6 platforms), keyboard shortcuts, rotating support CTA, and secret-free `Copy System Info`.

### 3-Layer + Live CDP Verification Strategy
1. **Layer 1 — Unit & Characterization Tests (`pytest tests/backend/unit/`)**: Offline suites locking categories, 6 CSV schemas, sanitizers, ExifTool profiles, prompt engine, SSRF/auth/fail-closed secret security, license generation, and SQLite recovery.
2. **Layer 2 — Mocked Backend Integration Tests (`pytest tests/backend/integration/`)**: End-to-end FastAPI + `QueueService` + `httpx` MockTransport tests with zero live network calls.
3. **Layer 3 — Frontend, Electron & Release Checks (`node --test tests/frontend/*.test.mjs`, `tsc --noEmit`, `scripts/check.ps1`, `scripts/cdp_smoke.mjs`)**: DOM-shimmed ESM tests, CSS `@layer` / zero-nested-comment / zero-emoji / release contract lint, Electron `preload.ts` / `main.ts` contract tests, and live headless Chromium CDP smoke tests (`--mode dev` and `--mode dist`) verifying boot, `/health`, `401` bridge enforcement, staging, 5-route navigation, settings round-trip, log token redaction, and zero-orphan teardown.

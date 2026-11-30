# Architecture Specification — RJ Auto Metadata

## 1. System Overview

**RJ Auto Metadata** (v4 target architecture) is a local-first, AI-powered microstock metadata generator, ExifTool embedder, and 6-platform CSV exporter. It replaces the legacy v3.12.3 single-process CustomTkinter monolith (`src/ui/app.py` + 9 `src/api/*_api.py` modules) with a hardened **Electron (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `X-Bridge-Token`, `app://rjam/`) + Zero-Build Vanilla HTML/CSS/ESM + FastAPI (Python 3.11+) + SQLModel/SQLite WAL** stack styled via **Raycast Dark Precision** ([`DESIGN.md`](../DESIGN.md)).

```mermaid
flowchart LR
  subgraph Shell["Electron Shell (sandbox: true, offline CSP)"]
    Main["electron/src/main.ts (X-Bridge-Token, safeStorage, RJ_TOOLS_DIR, taskkill /T /F)"]
    Preload["electron/src/preload.ts (contextBridge window.rjMeta)"]
    UI["Zero-Build Vanilla ESM UI (app://rjam/ - Workspace / Results / Logs / Settings)"]
  end

  subgraph Backend["FastAPI Local Bridge (127.0.0.1 via backend/run.py)"]
    Sec["BridgeAuthMiddleware (X-Bridge-Token HTTP + WS)"]
    API["REST and WS Routers (/health, /api/settings, /providers, /folders, /jobs, /exports, /system, /ws/jobs)"]
    Queue["QueueService + Circuit Breaker (Per-Transition SQLite Sessions, Graceful/Force Stop, Partial Retry)"]
    AI["Universal Async AI Gateway (httpx max_retries=0, 4-Tier Filter, SSRF Guard, Sanitizer)"]
    Media["MediaPrepService (1024px/q82 single-pass, resvg-py, Ghostscript -dSAFER, Video Frames)"]
    Meta["ExifService + CategoryService + CsvService (Declarative Profiles, 6 Platforms)"]
    DB["SQLite WAL (%LOCALAPPDATA%/.rjautometadata/metadata.sqlite3)"]
    Tools["On-Demand Tools (%LOCALAPPDATA%/RJ Auto Metadata/tools/ via dependency_service.py)"]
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

## 2. Repository Layout (v4 Architecture)

```text
RJ_Auto_Metadata/
├── AGENTS.md, CLAUDE.md, DESIGN.md, README.md, CHANGELOG.md, LICENSE, THIRD_PARTY_LICENSES.md
├── package.json, pnpm-workspace.yaml, .gitattributes, .gitignore
├── resources/icons/{app.ico,app.png}
├── docs/
│   ├── INDEX.md, DOCS_STYLE.md, ARCHITECTURE.md, GIT_POLICY.md
│   ├── CURRENT_STATE.md, HANDOFF.md, ROADMAP.md, DECISIONS.md
│   ├── references/{platform_csv_schemas,exiftool_format_matrix}.md
│   └── agent-logs/YYYY-MM-DD.md
├── electron/src/{main.ts,preload.ts}
├── frontend/
│   ├── index.html, app.js, router.js, state.js
│   ├── assets/{logo_rj.png,fonts/}
│   ├── styles/{tokens,reset,layout,components,pages}.css
│   ├── components/{icons,custom_select,custom_controls,toast,dialog_modal,workspace_preview_modal,item_detail_modal}.js
│   ├── services/{api_bridge,ws_client,settings_autosave,thumbnail_loader,validators}.js
│   └── pages/{workspace,results,logs,settings}.js
├── backend/
│   ├── pyproject.toml, run.py
│   └── app/
│       ├── main.py
│       ├── core/{config,security,logger,ai_client,ai_prompt,provider_presets,sanitizer,errors}.py
│       ├── data/tools_manifest.json
│       ├── db/{models,database}.py
│       ├── schemas/schemas.py
│       ├── api/{health,settings,providers,folders,jobs,exports,system}.py
│       └── services/{dependency_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,queue_service,pipeline_service}.py
├── tests/
│   ├── backend/{conftest.py,fixtures/,unit/,integration/}
│   └── frontend/{_dom_shim.mjs,*.test.mjs}
└── scripts/{dev,app,build,check}.ps1, scripts/app.bat, scripts/generate_licenses.py
```

---

## 3. End-to-End Processing Pipeline (v4 Target)

1. **Stage 1 — Pre-Flight Validation & Job Materialization (`api/folders.py`, `queue_service.py`):**
   - Validates `source_paths[]` or `input_dir` inventory (`recursive=False` by default across all 21 supported extensions: `.jpg`, `.jpeg`, `.png`, `.tiff`, `.tif`, `.ai`, `.eps`, `.svg`, `.mp4`, `.mov`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, `.3gp`) and verifies `output_dir` writability **before** dispatching any AI call.
   - Creates a `Job` row and 1 `JobItem` row per asset (`status=pending`), storing effective snapshot settings and `size_bytes` in SQLite WAL.
2. **Stage 2 — Single-Pass Media Prep (`services/media_prep_service.py`):**
   - Allocates a per-job scratch directory inside `%LOCALAPPDATA%\.rjautometadata\temp\<job_id>` cleaned up in `try/finally` and startup recovery.
   - **Images (`.jpg`/`.jpeg`/`.png`/`.tiff`/`.tif`)**: Single-pass context-managed resize (`1024px` longest edge, JPEG quality `82`, configurable) using atomic temp replace.
   - **Vectors (`.svg`, `.eps`, `.ai`)**: `.svg` via `resvg-py` with external URI fetches disabled (no GTK3/CairoSVG); `.eps`/`.ai` via Ghostscript strictly with `-dSAFER`, `--`, and bounded timeout, followed by single-pass resize.
   - **Videos & Motion (`.mp4`, `.mov`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, etc.)**: Extracts 3 representative frames via FFmpeg (or OpenCV fallback; Pillow static-GIF fallback for single-frame `.gif`) normalized uniformly as `list[Path]`.
3. **Stage 3 — Universal OpenAI-Compat Vision Gateway (`core/ai_client.py`, `core/ai_prompt.py`, `core/sanitizer.py`):**
   - Dispatches multimodal Chat Completions payloads (`httpx`, `max_retries=0`) to the selected provider (`Gemini`, `OpenAI`, `OpenRouter`, `Groq`, `Mistral`, `Blackbox`, `KoboiLLM`, `iLabs`, or SSRF-guarded `Custom`), requiring a user-selected model (`MODEL_SELECTION_REQUIRED` if empty; zero hardcoded fallback models).
   - Wires all prompt controls (`hint`, `custom_instruction`, `inject_keywords`, `title_min_words`, `title_max_chars`, `desc_min_words`, `desc_max_chars`, `keyword_count`, quality presets `Detailed`/`Balanced`/`Less`/`Custom`).
   - Performs HTTP `400` parameter self-healing (`response_format`, `temperature`, `max_tokens`/`max_completion_tokens`), `Retry-After` key cooldown rotation on `429`/`5xx`, fast-fail on `401`/`402`/`403`/`404`, case-insensitive JSON repair, word-boundary `smartClamp`, trademark/spam/Vecteezy-only keyword filtering, and pre-EXIF `inject_keywords` merging.
4. **Stage 4 — Non-Destructive Copy, Rename & Declarative ExifTool Embedding (`services/exif_service.py`):**
   - Copies asset to output (optional auto-foldering into `Images/` / `Vectors/` / `Videos/` and collision-safe Unicode + Windows-reserved-name-safe filename sanitization while keeping CSV `Title` decoupled). Original input files are **never deleted by default**.
   - Applies declarative `EMBED_PROFILES` rules (including `.tiff`/`.tif` `xmp_iptc`) via persistent `ExifToolWorker` (`-stay_open True -@ -`, filtering standalone `"--"` lines in stdin mode while retaining `"--"` in one-shot argfile mode, bounded timeout + process-tree kill on cancel), performs pre-spawn magic-byte format mismatch checks (`detect_format_mismatch`), retries minor EXIF/MakerNote errors with `-m` for `.jpg`/`.jpeg`/`.tiff`/`.tif`/`.eps`/`.ai`, classifies diagnostic failures (`format_mismatch`, `read_only_or_locked`, `corrupted_container`), and returns `skipped_unsupported` cleanly for `.svg`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, and `.3gp`.
5. **Stage 5 — AI-First Category Resolution & 6-Platform CSV Export (`services/category_service.py`, `services/csv_service.py`):**
   - Validates AI-returned `adobe_stock_category` (`1..21`) and `shutterstock_category` first, falling back to weighted keyword scoring when invalid or missing, and honors `auto_category` consistently across both platforms.
   - Resolves default CSV exports to `<Output Folder>/output_csv` via `resolve_csv_output_dir()` (preserving explicit custom directory overrides), persists finalized metadata + `JobItem.platform_meta_json` overrides in SQLite `job_items`, enforces per-platform `PLATFORM_SUPPORTED_EXTENSIONS` format filtering (skipping CSV writes when `0` compatible completed assets exist), and exports via `csv.writer` across all 6 aligned platform schemas (`Adobe Stock` 5-col, `Shutterstock` 7-col with vector `illustration` auto-`"yes"`, `123RF` 5-col with per-item ISO alpha-2 `country`, `Vecteezy` 5-col without `Id`, `Depositphotos` 5-col, `Miri Canvas` 6-col `uniqueId=""` and `", "` keywords + `contentType` extension detection), surfacing `PermissionError` / write failures directly to the job item and UI.
6. **Stage 6 — Circuit Breaker, Stop Control & Crash Recovery (`queue_service.py`):**
   - Trips circuit breaker after 3 consecutive transient errors or immediately on fatal auth/config errors (`401`/`403`/`MODEL_SELECTION_REQUIRED`).
   - Supports two-stage **Graceful Stop** (drain active files + flush exports) and **Force Stop** (cooperative cancel + child process termination), partial retry of `failed` items only, and startup recovery marking stale `running` jobs/items `interrupted`/`failed`.

---

## 4. REST, WebSocket & Security Boundaries

- **Per-Launch `X-Bridge-Token`**: Required on all `/api/*` and `/ws/*` routes (`401`/`403` otherwise); `GET /health` stays unauthenticated for readiness probes. CORS exposes `X-Total-Count` and `X-Error-Code`.
- **Core Endpoints**:
  - `GET /health`
  - `POST /api/system/shutdown`, `POST /api/system/open-logs`, `GET /api/system/dependencies`, `GET /api/system/downloads/status`, `POST /api/system/tools/{tool}/download`
  - `POST /api/folders/validate`, `POST /api/folders/inspect-sources` (multi-file + multi-folder inventory), `GET /api/folders/thumbnail` (allowlisted cached JPEG thumbnails via `thumbnail_service.py`)
  - `GET /api/settings`, `PUT /api/settings`, `POST /api/settings/reveal-keys` (authenticated on-demand per-provider key unmask with `Cache-Control: no-store` and zero log emission), `POST /api/settings/import-legacy` (with `safeStorage` `enc:v1:...` + masked responses)
  - `GET /api/providers`, `POST /api/providers/models` (4-tier filter + `Show all`), `POST /api/providers/verify-keys`
  - `POST /api/jobs` (supports `source_paths[]` & `input_dir`, persists `Job.source_paths_json` & `Job.csv_export_state_json`), `GET /api/jobs`, `GET /api/jobs/{id}`, `GET /api/jobs/{id}/items`, `PATCH /api/jobs/{id}/items/{item_id}`, `POST /api/jobs/{id}/stop`, `POST /api/jobs/{id}/retry-failed`, `DELETE /api/jobs/{id}`
  - `GET /api/assets`, `GET /api/assets/{item_id}`, `PATCH /api/assets/{item_id}` (with `platform_meta` + optional `re_embed_exif`), `POST /api/assets/{item_id}/re-embed`, `GET /api/assets/{item_id}/thumbnail`, `DELETE /api/assets/{item_id}`, `POST /api/assets/bulk-delete` (exposing real `size_bytes` and `platform_meta` on `JobItemOut` with active-job `409` guard and CSV dirtying)
  - `GET /api/exports/{job_id}` (returns `output_dir`, `needs_reexport`, `compatible_count`, and `total_completed`), `POST /api/exports/{job_id}` (OS CSV lock pre-check failing fast with HTTP `423` + `X-Error-Code: CSV_FILE_LOCKED`, plus `PLATFORM_SUPPORTED_EXTENSIONS` filtering and zero-compatible skip)
  - `WS /ws/jobs` (per-file state transitions, granular `pipeline_step` updates, progress counts, structured logs, circuit-breaker alerts, and `csv_export` including `reason="NO_PLATFORMS_SELECTED"` skip/warning + `job_finished` reactive refresh events)
- **SSRF, IPC & Secret Safety**: `validate_ai_base_url()` and `is_blocked_hostname()` guard every HTTP probe/completion; Electron exposes sandboxed multi-source dialogs (`selectFiles`, `selectFolders`) and `webUtils.getPathForFile`; zero GA4/Firebase telemetry; zero secret suffixes in stdout or date-foldered logs (`logs/YYYY-MM-DD/`).

---

## 5. UI Architecture & 3-Layer Offline Testing Strategy

### UI Architecture (`frontend/` + `electron/`)
- **Shell**: `36px` frameless titlebar with flush `40px` window controls + `48px` fixed 4-route icon-only activity bar (`Workspace #/` `Ctrl+1` Bento SVG, `Results #/results` `Ctrl+2` stacked gallery frame SVG, `Logs #/logs` `Ctrl+3` Terminal SVG, `Settings #/settings` `Ctrl+4` Gear/Cog SVG) + docked `46px` `.hud-footer` action bar across all 4 routes; `CustomSelect` single-open registry with viewport/modal `.is-dropup`, `.is-align-right`, and `.is-viewport-overlay` collision positioning plus optional per-option hover action buttons (`actionIcon`/`onAction`).
- **Pages & Modals**:
  - **Workspace (`#/`)**: Multi-source Dropzone (`selectFiles`/`selectFolders`/drag-and-drop, `recursive=False` without progress strip or recursive switch), Curator `.toolbar-left` `.rc-studio-selection-bar` (`Select All`/`Deselect All`, `Delete (N)`, `Clear`) + `.toolbar-right` search, `List | Grid` icons, and flush-right neutral `btn btn--sm` `+ Add` popover (no footer `Open Output`); dual `selectedIds` highlight vs `checkedIds` checkbox multi-selection on List rows and Grid cards; pixel-space SVG `.row-border-glow`, live `pipeline_step` badges (`Preparing`, `Generating`, `Formatting`, `Saving`, `Embedding`), and `1/x` active footer counter (`Math.min(total, done + running)`); double-click read-only tightened `WorkspacePreviewModal` (`btn--teal` `Show in Gallery` gated on `completed`, no footer `Close`); `360px` collapsible right Inspector with 5 accordions (`Output Setting`, `AI Engine` side-by-side preset/URL + clean single-line Provider dropdown + `API Keys (x)` + `spellcheck="false"` + live `POST /api/settings/reveal-keys` Eye reveal + icon-only trash Clear + compact Verify summary bar with `Remove Invalid` & scrollable `Details` + `Select Model` `Showing X of Y models` + `.rj-btn-link` toggle + spinning refresh + `3.5s` auto-dismiss success banner, `Prompt & Length Bounds` syncing `custom_*` `override` on `Start`, `Pipeline & Concurrency`, `CSV Settings` w/ `<Output Folder>/output_csv` hint, mixed-format notice, and 0-platform warning hint) wired to auto-hiding `SettingsAutosave`; exact `.hud-footer` state machine (`Start` -> `Stop` -> `Stopping + Force Stop` -> `Clear + Reset`).
  - **Results (`#/results`)**: Centered `Gallery | CSV` switcher; single-row `.res-studio-toolbar` (`Job` dropdown with embedded hover `Delete Job` trash action, search, `RJ_Auto_Clipper`-style `Sort by`, icon-only Media Filter, and Status `rc-explorer-menu` popovers, icon-only `Grid | List`, `Output` + contextual `.rc-studio-selection-bar` `Delete (N)` deleting SQLite `JobItem` rows), horizontal `.rc-clip-card.is-list` list cards and Grid cards showcasing Filename, Title, Keywords preview + count, Status, and `Edit` (zero EXIF badges on cards; no `Completed` pill in `#resFooterBadges`), and split scrollable autosave `Metadata Editor — ...` modal (`minmax(300px, 35%)` preview pane, `x/y chars` counters, zero raw filepath, dual-mode Keyword Chips / Raw CSV, compact `.platform-meta-pair` 2-col 6-platform controls + searchable 249-country ISO 3166-1 alpha-2 123RF dropdown, debounced autosave + auto-hiding `#modalAutosavePill` + close flush, dynamic `#modalErrorBannerHost`, and dirty-gated `btn--teal` `Re-embed EXIF (Optional)` enabled on edit or prior `exif_failed`/`exif_timeout`); `CSV` inline fixed-layout table (`table-layout: fixed` + `<colgroup>`, `Action` header, extension-filtered 6-platform schemas omitting MiriCanvas `uniqueId` and `123rf_filename` in UI, uniform extensionless stems w/ full-filename hover tooltips, inline searchable Category/Country `CustomSelect` `.is-viewport-overlay` dropdowns, `X / Y compatible` + `0 compatible` pills, `<Output Folder>/output_csv` default without right-sidebar `Export Directory` block, emerald `.platform-toggle-card` switches synced with Workspace, `Needs Re-export` dirty tracking, reactive `csv_export`/`job_finished` WS refresh, and `openCsvLockModal` `Retry Export` on HTTP `423 CSV_FILE_LOCKED`).
  - **Logs (`#/logs`)**: Dedicated live WebSocket session stream isolated from Workspace (`ALL | INFO | WARNING | ERROR` normalized filter matching `INFO`/`SUCCESS`, `WARNING`/`WARN`, `ERROR`/`CRITICAL`, search, auto-scroll, Copy, Clear, centered `.logs-viewport.is-empty` / `.logs-empty-state`, distinct `.log-line-level` vs `.log-line-message` color hierarchy, and clean footer with `Open Logs Folder` only — no `WS` badge or Settings shortcut; disk logs under `logs/YYYY-MM-DD/` remain unfiltered across all levels).
  - **Settings (`#/settings`)**: Centered 2-tab autosave layout (`Vision & Defaults` without `123RF Country Code` | `External Tools & Runtime` `.rc-dep-table` ordered `Tool | Path | Version | Status | Action` without `/ Source`, 4-state dependency download/lock state machine with disabled subtle `.btn--dep-installed` `Installed` button + `.btn--dep-progress` progress/phase indicator + `Open Logs Folder` + opt-in legacy import), auto-hiding `#setAutosavePill`, zero AI provider cards, zero footer `Live Logs` button, and zero manual Save button.

### 3-Layer Offline Testing Strategy
1. **Layer 1 — Golden-Master & Backend Unit Tests (`pytest tests/backend/unit/`)**: Offline characterization tests locking categories, 6 CSV schemas, sanitizers, ExifTool arg lists, prompt engine, SSRF/auth security, and SQLite recovery.
2. **Layer 2 — Mocked Backend Integration Tests (`pytest tests/backend/integration/`)**: End-to-end FastAPI + `QueueService` + `httpx` MockTransport tests with zero live network calls.
3. **Layer 3 — Frontend & Preload Contract Tests (`node --test tests/frontend/*.test.mjs` + `tsc --noEmit`)**: DOM-shimmed ESM tests, CSS `@layer` / zero-nested-comment lint, zero-emoji audit, and Electron `preload.ts` / `main.ts` contract assertions.

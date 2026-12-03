# Architecture Specification — RJ Auto Metadata

## 1. System Overview

**RJ Auto Metadata** (v4 target architecture) is a local-first, AI-powered microstock metadata generator, ExifTool embedder, and 6-platform CSV exporter. It replaces the legacy v3.12.3 single-process CustomTkinter monolith (`src/ui/app.py` + 9 `src/api/*_api.py` modules) with a hardened **Electron (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `X-Bridge-Token`, `app://rjam/`) + Zero-Build Vanilla HTML/CSS/ESM + FastAPI (Python 3.11+) + SQLModel/SQLite WAL** stack styled via **Raycast Dark Precision** ([`DESIGN.md`](../DESIGN.md)).

```mermaid
flowchart LR
  subgraph Shell["Electron Shell (sandbox: true, offline CSP)"]
    Main["electron/src/main.ts (X-Bridge-Token, safeStorage, RJ_APP_VERSION, RJ_TOOLS_DIR, taskkill /T /F)"]
    Preload["electron/src/preload.ts (contextBridge window.rjMeta)"]
    UI["Zero-Build Vanilla ESM UI (app://rjam/ - Workspace / Results / Logs / Settings)"]
  end

  subgraph Backend["FastAPI Local Bridge (127.0.0.1 via backend/run.py)"]
    Sec["BridgeAuthMiddleware (X-Bridge-Token HTTP + WS)"]
    API["REST and WS Routers (/health, /api/settings, /providers, /folders, /jobs, /logs, /exports, /system, /ws/jobs)"]
    Queue["QueueService + Circuit Breaker (Per-Transition SQLite Sessions, Graceful/Force Stop, Partial Retry)"]
    AI["Universal Async AI Gateway (httpx max_retries=0, 4-Tier Filter, SSRF Guard, Sanitizer)"]
    Media["MediaPrepService + ThumbnailService (1024px/q82 + .psd, cache/thumbs 560px, resvg-py, Ghostscript -dSAFER, Video Frames)"]
    Meta["ExifService + CategoryService + CsvService (Declarative Profiles, 6 Platforms)"]
    DB["SQLite WAL (%LOCALAPPDATA%/.rjautometadata/metadata.sqlite3 — jobs, job_items, job_logs, settings)"]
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
│   ├── components/{icons,donation,custom_select,custom_controls,toast,dialog_modal,workspace_preview_modal,item_detail_modal}.js
│   ├── services/{api_bridge,ws_client,settings_autosave,thumbnail_loader,sound,validators}.js
│   └── pages/{workspace,results,logs,settings}.js
├── backend/
│   ├── pyproject.toml, run.py
│   └── app/
│       ├── main.py
│       ├── core/{config,security,logger,ai_client,ai_prompt,provider_presets,sanitizer,errors}.py
│       ├── data/tools_manifest.json
│       ├── db/{models,database}.py
│       ├── schemas/schemas.py
│       ├── api/{health,settings,providers,folders,jobs,logs,exports,system}.py
│       └── services/{dependency_service,media_prep_service,thumbnail_service,exif_service,category_service,csv_service,queue_service,pipeline_service}.py
├── tests/
│   ├── backend/{conftest.py,fixtures/,unit/,integration/}
│   └── frontend/{_dom_shim.mjs,*.test.mjs}
└── scripts/{dev,app,build,check}.ps1, scripts/app.bat, scripts/{generate_licenses,sync_version}.py
```

---

## 3. End-to-End Processing Pipeline (v4 Target)

1. **Stage 1 — Pre-Flight Validation & Job Materialization (`api/folders.py`, `queue_service.py`):**
   - Validates `source_paths[]` or `input_dir` inventory (`recursive=False` by default across all 22 supported extensions: `.jpg`, `.jpeg`, `.png`, `.tiff`, `.tif`, `.psd`, `.ai`, `.eps`, `.svg`, `.mp4`, `.mov`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, `.3gp`), verifies `output_dir` writability, and enforces mandatory `editorial_location` + `YYYY-MM-DD` `editorial_date` preflight (`EDITORIAL_METADATA_REQUIRED`) when `editorial_content` is enabled **before** dispatching any AI call.
   - Creates a `Job` row and 1 `JobItem` row per asset (`status=pending`), storing effective snapshot settings and `size_bytes` in SQLite WAL.
2. **Stage 2 — Single-Pass Media Prep & Persistent Canonical `560px` Thumbnail Cache (`services/media_prep_service.py`, `services/thumbnail_service.py`):**
   - Allocates a per-job scratch directory inside `%LOCALAPPDATA%\.rjautometadata\temp\<job_id>` cleaned up in `try/finally` and startup recovery, bounded by per-event-loop `WeakKeyDictionary` semaphores (`compute_heavy_subprocess_limit` `2..4` for FFmpeg/Ghostscript + `compute_light_media_limit` `<=6` for Pillow/resvg) so high AI `workers` (`1-100`) never saturate host CPU/RAM.
   - **Images & Photoshop PSD (`.jpg`/`.jpeg`/`.png`/`.tiff`/`.tif`/`.psd`)**: Single-pass context-managed resize (`1024px` longest edge, JPEG quality `82`, configurable) using atomic temp replace; `.psd` reads Photoshop composite preview via Pillow (`img.load()` + 16-bit normalization, raising `PSD_PREP_FAILED` when saved without *Maximize Compatibility*).
   - **Vectors (`.svg`, `.eps`, `.ai`)**: `.svg` via `resvg-py` with external URI fetches disabled and bounded dimension scaling (`_parse_svg_dimensions()`), zero GTK3/CairoSVG; `.eps`/`.ai` via Ghostscript strictly with `-dSAFER` and `--` (using fast direct-JPEG `build_ghostscript_thumbnail_args()` `-sDEVICE=jpeg -dJPEGQ=80 -r96` for thumbnails).
   - **Videos & Motion (`.mp4`, `.mov`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, etc.)**: Extracts 3 representative frames via FFmpeg (`-threads 2`, or OpenCV fallback; Pillow static-GIF fallback for single-frame `.gif`) normalized uniformly as `list[Path]`; `thumbnail_service.py` stores canonical `CANONICAL_THUMB_SIZE_PX = 560` master JPEGs under persistent `%LOCALAPPDATA%\.rjautometadata\cache\thumbs\` (immune to `cleanup_stale_temp_dirs()`, with bounded LRU disk eviction `1500` files / `150 MB`, FFmpeg direct-to-JPEG `build_ffmpeg_thumbnail_args()` `<= 4` concurrent, and `seed_thumbnail_from_preview()` pre-warming both source and post-EXIF output caches during batch runs).
3. **Stage 3 — Universal OpenAI-Compat Vision Gateway (`core/ai_client.py`, `core/ai_prompt.py`, `core/sanitizer.py`):**
   - Dispatches multimodal Chat Completions payloads (`httpx`, `max_retries=0`, `workers` `1-100`) to the selected provider across the 6 canonical presets (`Gemini`, `OpenAI`, `OpenRouter`, `KoboiLLM` `https://api.koboillm.com/v1`, `Aivene` `https://api.aivene.com/v1`, or SSRF-guarded `Custom`; removed legacy providers `Groq`/`Mistral`/`Blackbox`/`iLabs` normalize gracefully via `normalize_legacy_provider()` to `Gemini` or `Custom`), requiring a user-selected model (`MODEL_SELECTION_REQUIRED` if empty; zero hardcoded fallback models).
   - Wires prompt controls (`AI Guidance` unifying `custom_instruction` + legacy `hint` fallback, `inject_keywords`, `title_min_words`, `title_max_chars`, `desc_min_words`, `desc_max_chars`, `keyword_count`, quality presets `Detailed`/`Balanced`/`Less`/`Custom`, plus opt-in `auto_detect_mature_nudity` classifying independent `is_mature_content` -> `shutterstock_mature` and strict `is_nudity` -> `depositphotos_nudity` booleans; when `editorial_content` is enabled, deterministically flags `shutterstock_editorial="yes"`, `depositphotos_editorial="yes"`, `vecteezy_license="editorial"`, and stores `shutterstock_editorial_location`/`shutterstock_editorial_date`).
   - Performs HTTP `400` parameter self-healing (`response_format`, `temperature`, `max_tokens`/`max_completion_tokens`), `Retry-After` key cooldown rotation on `429`/`5xx`, fast-fail on `401`/`402`/`403`/`404`, case-insensitive JSON repair, word-boundary `smartClamp`, trademark/spam/Vecteezy-only keyword filtering, and pre-EXIF `inject_keywords` merging.
4. **Stage 4 — Non-Destructive Copy, Rename & Declarative ExifTool Embedding (`services/exif_service.py`):**
   - Copies asset to output (optional auto-foldering into `Images/` / `Vectors/` / `Videos/` and collision-safe Unicode + Windows-reserved-name-safe filename sanitization while keeping CSV `Title` decoupled). Original input files are **never deleted by default**.
   - Applies declarative `EMBED_PROFILES` rules (`xmp_iptc` for JPEG/TIFF writing `-IPTC:Headline`, `-XMP-photoshop:Headline`, `-EXIF:ImageDescription`, synced `-EXIF:XPComment`, clearing stale `XP*`, and computing `-Photoshop:IPTCDigest=new`; `psd_xmp` for `.psd` writing XMP + IPTC natively; `video_quicktime_xmp` for `.mp4`/`.mov` writing multi-value `-XMP-dc:Subject+=`, `-ItemList:Title`/`Comment`/`Keywords+=`, `-Keys:Title`/`Description`/`Keywords+=`, and semicolon-joined `-Microsoft:Category`) via persistent `ExifToolWorker` (`-stay_open True -@ -`, filtering standalone `"--"` lines in stdin mode while retaining `"--"` in one-shot argfile mode, bounded timeout + process-tree kill on cancel), performs pre-spawn magic-byte format mismatch checks (`detect_format_mismatch`, including `8BPS` for `.psd`), retries minor EXIF/MakerNote errors with `-m` for `.jpg`/`.jpeg`/`.tiff`/`.tif`/`.eps`/`.ai`/`.psd`, classifies diagnostic failures (`format_mismatch`, `read_only_or_locked`, `corrupted_container`), returns `skipped_unsupported` cleanly for `.svg`/`.mkv`/`.avi`/`.flv`/`.wmv`/`.mpeg`/`.mpg`/`.m2ts`/`.asf`/`.dv`/`.gif`/`.3gp`, and emits humanized `_humanize_exif_status()` messages in `queue_service.py` logs.
5. **Stage 5 — AI-First Category Resolution & 6-Platform CSV Export (`services/category_service.py`, `services/csv_service.py`):**
   - Validates AI-returned `adobe_stock_category` (`1..21`) and canonical `shutterstock_category` (`26` Image / `19` Video, strictly `"Arts"` without legacy `"The Arts"` aliases) first, falling back to weighted keyword scoring when invalid or missing, and honors `auto_category` consistently across both platforms.
   - Resolves default CSV exports to `<Output Folder>/output_csv` via `resolve_csv_output_dir()` (preserving explicit custom directory overrides), persists finalized metadata + `JobItem.platform_meta_json` overrides in SQLite `job_items`, enforces per-platform `PLATFORM_SUPPORTED_EXTENSIONS` format filtering (including Vecteezy strictly 7 formats `{".eps", ".jpg", ".jpeg", ".png", ".psd", ".mov", ".mp4"}`, skipping CSV writes when `0` compatible completed assets exist), invalidates only affected exported CSVs via targeted `mark_job_csvs_dirty(job, platforms=...)` across single/bulk edits and extension-filtered deletes, exports via `csv.writer` across all 6 aligned platform schemas (`Adobe Stock` 5-col, `Shutterstock` 7-col with vector `illustration` auto-`"yes"` + idempotent locale-independent `format_shutterstock_editorial_description()` dateline prefix when `Editorial="yes"` with valid location/date, `123RF` 5-col with per-item ISO alpha-2 `country`, `Vecteezy` 6-col physical export with trailing empty `Id=""` while keeping `Results -> CSV` preview at 5 data columns, `Depositphotos` 5-col, `Miri Canvas` 6-col `uniqueId=""`, `", "` keywords, and `"Video"` `.mp4`/video auto-detection in `detect_miricanvas_content_type()`), tags export logs with `db_job_id`, and surfaces `PermissionError` / write failures directly to the job item and UI.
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
  - `GET /api/settings`, `PUT /api/settings` (exposing compact masked `api_keys_by_provider` paired with non-sensitive `api_key_lengths_by_provider` character lengths for full-length bullet rendering), `POST /api/settings/reveal-keys` (authenticated on-demand per-provider key unmask with `Cache-Control: no-store` and zero log emission), `POST /api/settings/import-legacy` (with `safeStorage` `enc:v1:...` + masked responses)
  - `GET /api/providers`, `POST /api/providers/models` (4-tier filter + `Show all`), `POST /api/providers/verify-keys`
  - `POST /api/jobs` (supports `source_paths[]` & `input_dir`, persists `Job.source_paths_json` & `Job.csv_export_state_json`), `GET /api/jobs`, `GET /api/jobs/{id}`, `GET /api/jobs/{id}/items` (`limit` up to `5000`), `GET /api/jobs/{id}/logs`, `PATCH /api/jobs/{id}/items/{item_id}`, `POST /api/jobs/{id}/stop`, `POST /api/jobs/{id}/retry-failed`, `DELETE /api/jobs/{id}`
  - `GET /api/logs` (chronological SQLite `job_logs` persistence across restarts w/ legacy disk `*_<uid8>.log` fallback & secret redaction)
  - `GET /api/assets`, `GET /api/assets/{item_id}`, `PATCH /api/assets/{item_id}`, `POST /api/assets/bulk-patch` (atomic scalar + partial `platform_meta` + `add_keywords`/`remove_keywords`/`replace_keywords` + targeted per-platform extension-filtered dirty-CSV invalidation), `POST /api/assets/{item_id}/re-embed`, `POST /api/assets/bulk-reembed-exif` (`{ total, embedded, skipped, failed, items }` via single shared `ExifToolWorker`), `GET /api/assets/{item_id}/thumbnail` (`CANONICAL_THUMB_SIZE_PX = 560` canonical master cache), `DELETE /api/assets/{item_id}`, `POST /api/assets/bulk-delete`
  - `GET /api/exports/{job_id}` (returns `output_dir`, `needs_reexport`, `compatible_count`, and `total_completed`), `POST /api/exports/{job_id}` (OS CSV lock pre-check failing fast with HTTP `423` + `X-Error-Code: CSV_FILE_LOCKED`, plus `PLATFORM_SUPPORTED_EXTENSIONS` filtering and zero-compatible skip)
  - `WS /ws/jobs` (per-file state transitions, granular `pipeline_step` updates, progress counts, structured `log` events carrying `db_job_id` alongside `job_id`, circuit-breaker alerts, and `csv_export` including `reason="NO_PLATFORMS_SELECTED"` skip/warning + `job_finished` reactive refresh events)
- **SSRF, IPC & Secret Safety**: `validate_ai_base_url()` and `is_blocked_hostname()` guard every HTTP probe/completion; Electron exposes sandboxed multi-source dialogs (`selectFiles`, `selectFolders`) and `webUtils.getPathForFile`, injects canonical `RJ_APP_VERSION` resolved dynamically from root `package.json` (`"version"`, enforced by `scripts/sync_version.py --check`), redacts `?token=`/`Bearer`/`X-Bridge-Token`/API-key patterns via `redactBridgeLogText()`/`filterBridgeStdoutForDebugLog()` in `electron/src/main.ts`, and suppresses duplicate Python stdlib stdout forwarding into `app_debug.log`; zero GA4/Firebase telemetry; zero secret suffixes in stdout or date-foldered logs (`logs/YYYY-MM-DD/`).

---

## 5. UI Architecture & 3-Layer Offline Testing Strategy

### UI Architecture (`frontend/` + `electron/`)
- **Shell**: `36px` frameless titlebar with dynamic `#appVersionTag` pill & flush `40px` window controls + `48px` fixed 4-route icon-only activity bar (`Workspace #/` `Ctrl+1` Bento SVG, `Results #/results` `Ctrl+2` stacked gallery frame SVG, `Logs #/logs` `Ctrl+3` Terminal SVG, `Settings #/settings` `Ctrl+4` Gear/Cog SVG) + balanced `.rc-ac-pagination` (`Per page` 25/50/100/200 + `Showing A-B of C` left; `Page X of Y` between `<` & `>` right) + docked `46px` `.hud-footer` action bar + vertically centered `.toast` alerts across all 4 routes; `CustomSelect` single-open registry with viewport/modal `.is-dropup`, `.is-align-right`, and `.is-viewport-overlay` collision positioning plus optional per-option hover action buttons (`actionIcon`/`onAction`); `ThumbnailLoader` defaults to `CANONICAL_THUMB_SIZE = 560` and caps concurrent HTTP fetches at `4` with `400`-entry LRU eviction; `AppStore` (`frontend/state.js`) persists UI view prefs and active/staged Workspace session (`UI_SESSION_STORAGE_KEY = 'rjam.ui.session.v1'`) in `localStorage` for startup re-inspection/job restoration in `frontend/app.js` and deduplicates persisted + live WebSocket logs via `mergeLogs()`.
- **Pages & Modals**:
  - **Workspace (`#/`)**: Multi-source Dropzone (`selectFiles`/`selectFolders`/drag-and-drop, neutral dark `Choose Files` & `Reset`), Curator `.toolbar-left` `.rc-studio-selection-bar` (`Select All`/`Deselect All`, `Delete (N)`, `Clear`) + `.toolbar-right` search, `List | Grid` icons, flush-right `+ Add` popover, docked `#wsPaginationHost`, and `IntersectionObserver` lazy `560px` thumbnails; structural render (`lastQueueStructureKey`) separated from in-place row patching (`patchQueueRowsInPlace()`) so live `pipeline_step` updates mutate badges/paths/`.is-running`/`.row-border-glow` without rebuilding DOM or detaching thumbnails; cleaned List & Grid cards (zero media-type/size/EXIF pill clutter, retaining `File Path` even on `Failed` rows, single top-right Grid badge), dual `selectedIds` highlight vs `checkedIds` checkbox multi-selection, pixel-space `.row-border-glow`, live `pipeline_step` badges, and `1/x` active footer counter; double-click `WorkspacePreviewModal` (`btn--teal` `Show in Gallery`, stretched preview box, unified `ASSET DETAILS` card without `GENERATED TITLE`); `360px` collapsible right Inspector with 5 smooth `.hud-section-collapse` accordions (6 canonical providers incl. `Aivene` & updated `KoboiLLM`, full-length hidden API key bullets mapped 1:1 back to canonical placeholders on save, `AI Guidance` w/ legacy `hint` fallback, `Workers (1-100)`, unitless `Delay (s)` stepper, clean `Move / Delete Source Originals`, `Auto-Detect Mature / Nudity`, `Editorial Content` w/ location + dark `<input type="date">` & disabled `Start` guard alongside 0-platform CSV guard) wired to auto-hiding `SettingsAutosave`; exact `.hud-footer` state machine (`Start` -> rotating donation-only CTA `https://s.id/rjsupport` + `Stop` -> `Stopping + Force Stop` -> `Clear + Reset`), plus once-per-finish 2-button `Job Finished` popup (`Donation` + `View in Results`) paired with offline Web Audio API chime (`frontend/services/sound.js`).
  - **Results (`#/results`)**: Centered `Gallery | CSV` switcher; single-row `.res-studio-toolbar` (`Job` dropdown synced with Logs w/ inline `Delete Job`, search, `Sort by`, Media Filter, Status popovers, `Grid | List`, `Output`, plus synced `.rc-studio-selection-bar` `Select All`, `Edit (N)`, `Delete (N)`, `Clear` across both Gallery and CSV), docked `#resPaginationHost` with unified `results.page`/`results.pageSize` across both tabs (`limit: 5000` fetch ceiling, `IntersectionObserver` lazy `560px` thumbs, `#resFooterSummary` formatted `Showing job #N · <shortFolder>`, zero footer stale pill); cleaned Grid cards (single `.status-dot-badge` directly inside `.gallery-thumb-badges`, zero `.gallery-thumb-pill`/`N kw`) & 5-column `.rc-clip-card.is-list` rows (`Checkbox | Thumb | Filename + Status | Title + Keywords | Edit`); widened `.modal-dialog--studio` (`min(1060px, 100%)`, `.item-modal-grid--split` `minmax(320px, 38%) minmax(0, 1fr)`, flexible `.item-preview-box`, aligned `ASSET DETAILS`, 3-row `.platform-meta-triple` `Adobe Stock`/`Depositphotos`/`MiriCanvas` + full-width 2-row `Shutterstock` w/ `City, State / Country` & `Editorial Date` disabled when `Editorial === 'no'` + `123RF`/`Vecteezy` pair, right-anchored `#modalReEmbedBtn`, `dirtyFields`/`dirtyPlatformMeta` sparse PATCH diff guard), plus Single-column `.modal-dialog--bulk` (`min(820px, 100%)`, matching 3-row platform meta grid, `"Multiple values"` mixed detection, pristine/dirty guard, `All`/`Some` + `Raw CSV`, explicit `Apply to N Items` & batch `Re-embed EXIF`); `CSV` inline table with leading `.rj-checkbox` column + Gallery-parity `Ctrl/Shift/Click` row selection, left-aligned text & inline dropdown columns (`Category`, `Categories`, `country`, `contentType`) vs center-aligned boolean/tier toggles & actions, tightened `7px 4px` padding + `0.03em` header tracking + unclipped Shutterstock & Depositphotos (`Editorial`) column widths, MiriCanvas inline `miricanvas_content_type` `CustomSelect` defaulting `.mp4` to `'Video'`, live reversible Shutterstock CSV editorial dateline preview w/ automatic stripping on inline edit & instant hide on `'no'`, targeted per-platform `Needs Re-export` invalidation + `360px` right sidebar 3-line non-truncated `.platform-toggle-card` cards (without `#resCsvItemCount` or `[data-reveal-csv]`) housing `#resVideoCsvNote` below `#resPlatformList`, atomic multi-row propagation via `/api/assets/bulk-patch`, zero `"SQLite"` user-facing copy, reactive `csv_export`/`job_finished` WS refresh, `423` lock retry, and compact 2-button `Export Complete` popup (`Donation` + `Open Output Folder`).
  - **Logs (`#/logs`)**: Dedicated persisted + live WebSocket session stream retained across restarts & jobs via `GET /api/logs` + `GET /api/jobs/{id}/logs` with WS deduplication (`ALL | INFO | WARNING | ERROR` filter, searchable `#logsJobSelectHost` synced bidirectionally with Results without `'All Jobs'` and defaulting to latest job or `'No jobs yet'`, formatted `#N · <shortFolder> (completed/total)` with inline hover trash job deletion syncing Logs/Results/Workspace, search, auto-scroll, Copy, Clear, centered `.logs-viewport.is-empty`, clean `[YYYY-MM-DD HH:MM:SS.XYZ]` + bracket-stripped semantically colored `.log-line-message` rows without `#hash` or `[LEVEL]` badges, and `Open Logs Folder` footer; disk logs under `logs/YYYY-MM-DD/` keep full timestamps/levels).
  - **Settings (`#/settings`)**: Consolidated single-scroll autosave page without top tabs or `Workspace Studio & Migration` section, stacking `Vision Media Prep & Global Defaults`, `External CLI Dependencies` (`.rc-dep-table` ordered `Tool | Path | Version | Status | Action` with `PSD` in ExifTool description, 4-state download/lock state machine, and check-only icon button in `Action` when `installed`), and `App Data & Diagnostic Logs` (`Open Logs Folder`), clean user-facing copy with zero `"SQLite"` mentions, auto-hiding `#setAutosavePill`, zero AI provider cards, and zero manual Save button.

### 3-Layer Offline Testing Strategy
1. **Layer 1 — Golden-Master & Backend Unit Tests (`pytest tests/backend/unit/`)**: Offline characterization tests locking categories, 6 CSV schemas, sanitizers, ExifTool arg lists, prompt engine, SSRF/auth security, and SQLite recovery.
2. **Layer 2 — Mocked Backend Integration Tests (`pytest tests/backend/integration/`)**: End-to-end FastAPI + `QueueService` + `httpx` MockTransport tests with zero live network calls.
3. **Layer 3 — Frontend & Preload Contract Tests (`node --test tests/frontend/*.test.mjs` + `tsc --noEmit`)**: DOM-shimmed ESM tests, CSS `@layer` / zero-nested-comment lint, zero-emoji audit, and Electron `preload.ts` / `main.ts` contract assertions.

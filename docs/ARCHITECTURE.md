# Architecture Specification — RJ Auto Metadata

## 1. System Overview

**RJ Auto Metadata** (v4 target architecture) is a local-first, AI-powered microstock metadata generator, ExifTool embedder, and 6-platform CSV exporter. It replaces the legacy v3.12.3 single-process CustomTkinter monolith (`src/ui/app.py` + 9 `src/api/*_api.py` modules) with a hardened **Electron (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `X-Bridge-Token`, `app://rjam/`) + Zero-Build Vanilla HTML/CSS/ESM + FastAPI (Python 3.11+) + SQLModel/SQLite WAL** stack styled via **Raycast Dark Precision** ([`DESIGN.md`](../DESIGN.md)).

```mermaid
flowchart LR
  subgraph Shell["Electron Shell (sandbox: true, offline CSP)"]
    Main["electron/src/main.ts (X-Bridge-Token, safeStorage, RJ_TOOLS_DIR, taskkill /T /F)"]
    Preload["electron/src/preload.ts (contextBridge window.rjMeta)"]
    UI["Zero-Build Vanilla ESM UI (app://rjam/ - Workspace / Results / Settings)"]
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

## 2. Target Repository Layout (v4 Rebuild)

> During Phase 0-5 migration, legacy v3.12.3 modules remain under `src/` and `tests/api/` so characterization baselines stay green until legacy retirement in Sub-Phase `6.1`.

```text
RJ_Auto_Metadata/
├── AGENTS.md, CLAUDE.md, DESIGN.md, README.md, CHANGELOG.md, LICENSE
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
│   ├── components/{icons,custom_select,custom_controls,toast,item_detail_modal}.js
│   ├── services/{api_bridge,ws_client,settings_autosave,validators}.js
│   └── pages/{workspace,results,settings}.js
├── backend/
│   ├── pyproject.toml, run.py
│   └── app/
│       ├── main.py
│       ├── core/{config,security,logger,ai_client,ai_prompt,provider_presets,sanitizer,errors}.py
│       ├── data/tools_manifest.json
│       ├── db/{models,database}.py
│       ├── schemas/schemas.py
│       ├── api/{health,settings,providers,folders,jobs,exports,system}.py
│       └── services/{dependency_service,media_prep_service,exif_service,category_service,csv_service,queue_service,pipeline_service}.py
├── tests/
│   ├── backend/{conftest.py,fixtures/,unit/,integration/}
│   └── frontend/{_dom_shim.mjs,*.test.mjs}
└── scripts/{dev,app,build,check}.ps1, app.bat
```

---

## 3. End-to-End Processing Pipeline (v4 Target)

1. **Stage 1 — Pre-Flight Validation & Job Materialization (`api/folders.py`, `queue_service.py`):**
   - Validates `input_dir` inventory (`.jpg`, `.jpeg`, `.png`, `.ai`, `.eps`, `.svg`, `.mp4`, `.mov`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.3gp`) and verifies `output_dir` writability **before** dispatching any AI call.
   - Creates a `Job` row and 1 `JobItem` row per asset (`status=pending`), storing effective snapshot settings in SQLite WAL.
2. **Stage 2 — Single-Pass Media Prep (`services/media_prep_service.py`):**
   - Allocates a per-job scratch directory inside `%LOCALAPPDATA%\.rjautometadata\temp\<job_id>` cleaned up in `try/finally` and startup recovery.
   - **Images (`.jpg`/`.jpeg`/`.png`)**: Single-pass context-managed resize (`1024px` longest edge, JPEG quality `82`, configurable) using atomic temp replace.
   - **Vectors (`.svg`, `.eps`, `.ai`)**: `.svg` via `resvg-py` with external URI fetches disabled (no GTK3/CairoSVG); `.eps`/`.ai` via Ghostscript strictly with `-dSAFER`, `--`, and bounded timeout, followed by single-pass resize.
   - **Videos (`.mp4`, `.mov`, etc.)**: Extracts 3 representative frames via FFmpeg (or OpenCV fallback) normalized uniformly as `list[Path]`.
3. **Stage 3 — Universal OpenAI-Compat Vision Gateway (`core/ai_client.py`, `core/ai_prompt.py`, `core/sanitizer.py`):**
   - Dispatches multimodal Chat Completions payloads (`httpx`, `max_retries=0`) to the selected provider (`Gemini`, `OpenAI`, `OpenRouter`, `Groq`, `Mistral`, `Blackbox`, `KoboiLLM`, `iLabs`, or SSRF-guarded `Custom`), requiring a user-selected model (`MODEL_SELECTION_REQUIRED` if empty; zero hardcoded fallback models).
   - Wires all prompt controls (`hint`, `custom_instruction`, `inject_keywords`, `title_min_words`, `title_max_chars`, `desc_min_words`, `desc_max_chars`, `keyword_count`, quality presets `Detailed`/`Balanced`/`Less`/`Custom`).
   - Performs HTTP `400` parameter self-healing (`response_format`, `temperature`, `max_tokens`/`max_completion_tokens`), `Retry-After` key cooldown rotation on `429`/`5xx`, fast-fail on `401`/`402`/`403`/`404`, case-insensitive JSON repair, word-boundary `smartClamp`, trademark/spam/Vecteezy-only keyword filtering, and pre-EXIF `inject_keywords` merging.
4. **Stage 4 — Non-Destructive Copy, Rename & Declarative ExifTool Embedding (`services/exif_service.py`):**
   - Copies asset to output (optional auto-foldering into `Images/` / `Vectors/` / `Videos/` and collision-safe Unicode + Windows-reserved-name-safe filename sanitization while keeping CSV `Title` decoupled). Original input files are **never deleted by default**.
   - Applies declarative `EMBED_PROFILES` rules (`-@` UTF-8 argfile or `--` end-of-options, bounded timeout + process-tree kill on cancel) and returns `skipped_unsupported` cleanly for `.svg`, `.mkv`, `.avi`, `.flv`, and `.wmv`.
5. **Stage 5 — AI-First Category Resolution & 6-Platform CSV Export (`services/category_service.py`, `services/csv_service.py`):**
   - Validates AI-returned `adobe_stock_category` (`1..21`) and `shutterstock_category` first, falling back to weighted keyword scoring when invalid or missing, and honors `auto_category` consistently across both platforms.
   - Persists finalized metadata in SQLite `job_items` and exports via `csv.writer` across all 6 platform files (`Adobe Stock`, `Shutterstock`, `123RF`, `Vecteezy`, `Depositphotos`, `Miri Canvas`), surfacing `PermissionError` / write failures directly to the job item and UI.
6. **Stage 6 — Circuit Breaker, Stop Control & Crash Recovery (`queue_service.py`):**
   - Trips circuit breaker after 3 consecutive transient errors or immediately on fatal auth/config errors (`401`/`403`/`MODEL_SELECTION_REQUIRED`).
   - Supports two-stage **Graceful Stop** (drain active files + flush exports) and **Force Stop** (cooperative cancel + child process termination), partial retry of `failed` items only, and startup recovery marking stale `running` jobs/items `interrupted`/`failed`.

---

## 4. REST, WebSocket & Security Boundaries

- **Per-Launch `X-Bridge-Token`**: Required on all `/api/*` and `/ws/*` routes (`401`/`403` otherwise); `GET /health` stays unauthenticated for readiness probes.
- **Core Endpoints**:
  - `GET /health`
  - `POST /api/system/shutdown`, `GET /api/system/dependencies`, `GET /api/system/downloads/status`, `POST /api/system/tools/{tool}/download`, `POST /api/folders/validate`
  - `GET /api/settings`, `PUT /api/settings` (with `safeStorage` `enc:v1:...` + masked responses + opt-in legacy `config.json` migration)
  - `GET /api/providers`, `POST /api/providers/models` (4-tier filter + `Show all`), `POST /api/providers/verify-keys`
  - `POST /api/jobs`, `GET /api/jobs`, `GET /api/jobs/{id}`, `GET /api/jobs/{id}/items`, `PATCH /api/jobs/{id}/items/{item_id}`, `POST /api/jobs/{id}/stop`, `POST /api/jobs/{id}/retry-failed`, `POST /api/exports/{job_id}`
  - `WS /ws/jobs` (per-file state transitions, progress counts, structured logs, circuit-breaker alerts)
- **SSRF & Secret Safety**: `validate_ai_base_url()` and `is_blocked_hostname()` guard every HTTP probe/completion; zero GA4/Firebase telemetry; zero secret suffixes in stdout or date-foldered logs (`logs/YYYY-MM-DD/`).

---

## 5. UI Architecture & 3-Layer Offline Testing Strategy

### UI Architecture (`frontend/` + `electron/`)
- **Shell**: `36px` frameless titlebar + `48px` fixed icon-only sidebar + `46px` docked `.hud-footer` action bar.
- **Pages**:
  - **Workspace (`#/`)**: Split Studio with folder preflight, media inventory, batch & Advanced prompt controls, live WebSocket item status rows + log drawer, Graceful/Force Stop, and Retry Failed.
  - **Results (`#/results`)**: Browse/edit persisted SQLite `job_items` metadata and one-click re-export for all 6 stock CSV formats.
  - **Settings (`#/settings`)**: Imperative DOM hydration for provider presets, multi-key input + verify, live 4-tier Fetch Models, Custom URL with SSRF errors, vision resize defaults, and on-demand Tool Downloader (`ExifTool`, `Ghostscript`, optional `FFmpeg`).

### 3-Layer Offline Testing Strategy
1. **Layer 1 — Golden-Master & Backend Unit Tests (`pytest tests/backend/unit/`)**: Offline characterization tests locking categories, 6 CSV schemas, sanitizers, ExifTool arg lists, prompt engine, SSRF/auth security, and SQLite recovery.
2. **Layer 2 — Mocked Backend Integration Tests (`pytest tests/backend/integration/`)**: End-to-end FastAPI + `QueueService` + `httpx` MockTransport tests with zero live network calls.
3. **Layer 3 — Frontend & Preload Contract Tests (`node --test tests/frontend/*.test.mjs` + `tsc --noEmit`)**: DOM-shimmed ESM tests, CSS `@layer` / zero-nested-comment lint, zero-emoji audit, and Electron `preload.ts` / `main.ts` contract assertions.

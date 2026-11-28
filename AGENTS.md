# AGENTS.md — RJ Auto Metadata

> **Mandatory first-read for every AI agent working on this project.**  
> Read this file completely before taking any action or modifying code.

---

## 1. Project Identity

**RJ Auto Metadata** is a local-first AI-powered microstock metadata generator, ExifTool embedder, and 6-platform CSV exporter transitioning from its legacy v3.12.3 CustomTkinter monolith to a hardened **Electron (`sandbox: true`, `contextIsolation: true`, `safeStorage`, `X-Bridge-Token`, `app://rjam/`) + Zero-Build Vanilla HTML/CSS/ESM + FastAPI (Python 3.11+) + SQLModel/SQLite WAL** architecture with **Raycast Dark Precision** styling.

- **Desktop Shell**: Electron (`electron/`, `sandbox: true`, `contextIsolation: true`, OS `safeStorage`, per-launch `X-Bridge-Token`, `app://rjam/` custom protocol, `taskkill /T /F` process-tree teardown, `RJ_TOOLS_DIR` / `RJ_APP_DATA_DIR` injection)
- **Frontend UI**: Zero-Build Vanilla HTML + `@layer` CSS + ES Modules (`frontend/`) with 3 primary views (`Workspace`, `Results`, `Settings`), fixed `48px` icon-only sidebar, docked `46px` `.hud-footer`, and local offline `Inter` (`ss03`) + `JetBrains Mono` fonts
- **Design System**: Raycast Dark Precision ([`DESIGN.md`](DESIGN.md): `#07080a` canvas, `#0d0d0d` surface, `#101111` elevated, `#121212` card, `#242728` hairline, `#079183`/`#14b8a6` teal interactive accent, `#59d499` green, `#ff6161` red) — sole token authority
- **Icon Policy**: STRICT ZERO NATIVE EMOJI. Native emoji characters are strictly prohibited across all UI elements, documentation, commit messages, and logs. Use inline Lucide / Brand SVG icons in UI and plain bracketed status tags (`[COMPLETE]`, `[IN_PROGRESS]`, `[PLANNED]`, `[DEFERRED]`) in docs
- **Backend Bridge**: FastAPI (`backend/`, Python 3.11+, SQLModel + SQLite WAL persistence under `%LOCALAPPDATA%\.rjautometadata\`) with universal OpenAI-compatible async vision gateway, `QueueService` + 3-failure circuit breaker, media prep (`resvg-py` + Ghostscript + ExifTool), and 6-platform CSV export
- **Legacy Runtime Baseline (Phase 0 Characterization)**: During Phase 0-2 migration, legacy v3.12.3 modules remain under `src/` so baseline characterization tests under `tests/backend/unit/` and `tests/api/` remain runnable until cutover completes

---

## 2. Required Reading Order

Before doing any work, read these documents strictly in order (the repository and its documentation are the source of truth, not chat history or model assumptions):

1. [`AGENTS.md`](AGENTS.md) *(this file)*
2. [`DESIGN.md`](DESIGN.md) *(Raycast Dark Precision design tokens and typography rules)*
3. [`docs/INDEX.md`](docs/INDEX.md) *(Documentation map and target repository layout)*
4. [`docs/DOCS_STYLE.md`](docs/DOCS_STYLE.md) *(Enforces uniform document structure, zero-emoji rule, and templates)*
5. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) *(v4 system architecture, REST/WS bridge contract, media/EXIF/CSV pipeline, and 3-layer test strategy)*
6. [`docs/GIT_POLICY.md`](docs/GIT_POLICY.md) *(Branch hierarchy, Conventional Commits, merge policy, remote policy, and SemVer sync)*
7. [`docs/CURRENT_STATE.md`](docs/CURRENT_STATE.md) *(Live implementation status and subsystem inventory)*
8. [`docs/HANDOFF.md`](docs/HANDOFF.md) *(Actionable operational brief from the immediate prior session)*
9. [`docs/ROADMAP.md`](docs/ROADMAP.md) *(Phases 0-6 / 19 atomic Sub-Phases `0.1`-`6.2` and verification gates)*
10. [`docs/DECISIONS.md`](docs/DECISIONS.md) *(Formal Architectural Decision Records `ADR-001`..`ADR-008`)*
11. [`docs/references/`](docs/references/) *(Platform CSV schemas, Adobe Stock CSV vs DOM IDs, and ExifTool format matrix)*
12. [`docs/agent-logs/`](docs/agent-logs/) *(Daily chronological flight recorder logs — newest at top, oldest at bottom)*

---

## 3. Core Technical Standards

### A. Local-First Privacy & Security Boundaries
- **Zero Telemetry / Zero Analytics**: Cloud telemetry and external analytics (including Google Analytics Measurement Protocol) are strictly prohibited. Never collect or transmit installation IDs, settings, or usage counters.
- **Bridge Authentication**: Enforce per-launch 32-byte `X-Bridge-Token` on all FastAPI `/api/*` and `/ws/*` routes (`GET /health` unauthenticated), and exclude `"null"` from CORS `allow_origins`.
- **Secret Storage & Redaction**: Encrypt provider API keys via Electron OS `safeStorage` (`enc:v1:...`), mask keys in REST responses, redact secrets in logs, and never fall back to writing plaintext secrets or `rjmetadata_config.json` into the working directory.
- **SSRF Guard**: Validate all Custom and provider base URLs through `validate_ai_base_url()` and `is_blocked_hostname()` before `/models`, key verification, or completion HTTP requests, and block unsafe redirects.
- **Electron Sandbox**: Enforce `sandbox: true`, `contextIsolation: true`, offline Content-Security-Policy, `app://rjam/` custom protocol, directory-allowlisted `open-path`, `https:`/`http:`-only `shell.openExternal`, and clean `/api/system/shutdown` + `taskkill /pid <pid> /T /F` teardown.

### B. Universal AI Gateway & Prompt Invariants
- **Zero Hardcoded Fallback Model IDs**: Never embed hardcoded provider model IDs or silent fallback models in code. When no model is selected, fail fast with `MODEL_SELECTION_REQUIRED`.
- **Zero Model Recommendations from Memory**: Never hardcode, assume, or recommend specific AI model names in code or docs; fetch models dynamically from `/models` and filter with the 4-tier vision catalog filter + `Show all` toggle.
- **Single Universal OpenAI-Compat Client**: Use one `httpx`-based async client (`max_retries=0`) supporting multi-image frames for video, HTTP `400` parameter self-healing (`response_format`, `temperature`, `max_tokens`/`max_completion_tokens`), `Retry-After` key cooldown rotation on `429`/`5xx`, and fast-fail on `401`/`402`/`403`/`404`.
- **Full Prompt & Keyword Fidelity**: Wire all title and description bounds independently (`title_min_words`, `title_max_chars`, `desc_min_words`, `desc_max_chars`), preserve spaces in multi-word keywords, apply `inject_keywords` before EXIF embedding and CSV export, and spell `'Sports/Recreation'` accurately.

### C. Media Prep, ExifTool, CSV & Non-Destructive Queue Safety
- **Non-Destructive Default**: Never delete or move original source media files by default. Any future opt-in move/delete option must execute strictly after copy, EXIF write, SQLite DB commit, and CSV verification succeed.
- **Subprocess Safety**: Invoke ExifTool with `-@` UTF-8 argfiles or `--` end-of-options guards and bounded timeouts (`communicate(timeout=...)` / process-tree kill on cancel), invoke Ghostscript strictly with `-dSAFER` and `--`, and block external network/file URI fetches during `resvg-py` SVG rasterization.
- **On-Demand External Tools**: Do not bundle ExifTool, Ghostscript, FFmpeg, or GTK3 installers in the v4 package; resolve user-installed `PATH` or `%LOCALAPPDATA%/RJ Auto Metadata/tools/` via `dependency_service.py`.
- **Authoritative Queue & Circuit Breaker**: Drive state via SQLite `jobs` / `job_items` with typed `ItemStatus` enums, partial failed-item retry, Graceful vs Force Stop cancellation tokens, and 3-consecutive / fatal-auth circuit breaking.

### D. Icon Policy & Design System Compliance
- **Strict Zero Native Emoji**: Native emoji characters are forbidden in UI templates, JS/Python source, markdown docs, commit messages, and logs. Use inline SVGs (`frontend/components/icons.js`) in UI and bracketed text labels in docs.
- All frontend styles must use `@layer` CSS derived solely from [`DESIGN.md`](DESIGN.md) with zero nested `/* /* */` block comments.

---

## 4. Branch & Git Rules

- **Branch Hierarchy**: `main` (stable releases only) <- `dev` (active integration) <- `task/<kebab-case-description>` (feature branches), plus `legacy` (read-only v3.12.3 archive at `4c9d519`).
- **One `task/<kebab-case>` Branch per Phase (No Phase Prefixes)**:
  - Branch off `dev` using semantic kebab-case names (`git switch -c task/<kebab-case-scope> dev`, e.g., `task/repo-cleanup-governance`).
  - Never include phase numbers in branch names (`task/phase0-init` is invalid).
- **Never commit directly to `main` or `dev`**.
- **Conventional Commits**: `<type>(<scope>): <description>` — strictly **one-line subject only** (<= 72 chars, lowercase type + single scope, imperative mood, zero native emoji; **no body paragraphs, no bullet points, no multi-line explanations**).
- **Merge Strategy**: Merge finished task branches into `dev` via `git merge --no-ff` only when explicitly instructed by the owner.
- **No Remote Push Without Approval**: Remote `origin` (`https://github.com/riiicil/rj-auto-metadata.git`) must NEVER be pushed to automatically without explicit owner authorization.

---

## 5. Hard Safety Rules

1. **Never** commit API keys, secrets, `.env*`, `firebase_config.py`, `src/config/firebase_config.py`, `api_jikaperlu/`, `*config*.json`, `safe_storage*.bin`, `*.sqlite3*`, `*.db*`, `logs/`, `*.log`, `bahan/`, `scratch/`, `node_modules/`, `.venv/`, `dist_nuitka/`, `dist/`, `releases/`, `tools/`, `installers/`, `v*/`, or `*.zip`.
2. **Legacy Archive Boundary**: Historical v3.x analysis documents (`docs/ANALISYS_REFACTORING.md`, `docs/CODEBASE_ANALYSIS.md`) and the v3.12.3 AGPL-3.0 baseline are archived read-only on the `legacy` branch; never mutate or rewrite `legacy`.
3. **Never** launch `python main.py` blindly in unattended agent sessions against live user configs without isolating config/output paths.
4. **Never** push to `origin`, merge to `dev` or `main`, create or delete remote branches, or rewrite history without explicit owner instruction.
5. Keep all temporary agent scripts inside `scratch/` and local reference materials inside `bahan/`.

---

## 6. Verification & Atomic Sub-Phase Commit Discipline

1. **Atomic Sub-Phase Commits (`1 Sub-Phase = 1 Commit`)**:
   - The v4 rebuild is structured into **7 Phases (0-6) / 19 Atomic Sub-Phases** (`0.1` through `6.2`). Each Sub-Phase is one self-contained commit scope.
2. **Mandatory Inline Doc-Update Cycle (Same Commit as Code)**:
   - For every Sub-Phase `X.Y`, execute strictly in order:
     1. Complete implementation scope + automated offline tests for `Sub-Phase X.Y`.
     2. Run the Sub-Phase verification gate (`pytest tests/backend/`, `pytest tests/api/`, `node --test tests/frontend/*.test.mjs`, `pnpm --filter @rj-auto-metadata/electron exec tsc --noEmit`, or repo check) and verify `git status -sb`.
     3. Update `docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, check off completed items in `docs/ROADMAP.md`, and prepend a session entry to `docs/agent-logs/YYYY-MM-DD.md` following `docs/DOCS_STYLE.md`.
     4. **Commit code + tests + doc updates together in the same Conventional Commit** (`<type>(<scope>): <description>`), then proceed to `Sub-Phase X.(Y+1)`.
3. **No Separate End-of-Phase Docs Commit by Default**:
   - Do not defer doc updates into a separate trailing `docs(...)` commit unless explicitly instructed by the owner (or for governance-only Sub-Phase `0.2`).

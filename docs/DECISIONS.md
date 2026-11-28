# Architectural Decision Records (ADR) — RJ Auto Metadata

## Index
- [ADR-001: Electron Shell, Zero-Build Vanilla HTML/CSS/ESM Frontend & Raycast Dark Design System](#adr-001-electron-shell-zero-build-vanilla-htmlcssesm-frontend--raycast-dark-design-system)
- [ADR-002: Local FastAPI Bridge, SQLite WAL, X-Bridge-Token, safeStorage, SSRF Guard & Zero Telemetry](#adr-002-local-fastapi-bridge-sqlite-wal-x-bridge-token-safestorage-ssrf-guard--zero-telemetry)
- [ADR-003: Universal OpenAI-Compatible Vision Client, 4-Tier Model Filter & Zero Hardcoded Models](#adr-003-universal-openai-compatible-vision-client-4-tier-model-filter--zero-hardcoded-models)
- [ADR-004: SQLite QueueService, 3-Failure Circuit Breaker & Non-Destructive Default File Handling](#adr-004-sqlite-queueservice-3-failure-circuit-breaker--non-destructive-default-file-handling)
- [ADR-005: Single-Pass Media Prep (1024px/q82), resvg-py SVG Rasterization & On-Demand Tool Downloader](#adr-005-single-pass-media-prep-1024pxq82-resvg-py-svg-rasterization--on-demand-tool-downloader)
- [ADR-006: Declarative ExifTool Embedding & 6-Platform CSV Compatibility Contract](#adr-006-declarative-exiftool-embedding--6-platform-csv-compatibility-contract)
- [ADR-007: Distribution License (AGPL-3.0 vs MIT) & External Contributor Attribution](#adr-007-distribution-license-agpl-30-vs-mit--external-contributor-attribution)
- [ADR-008: Git History Preservation, legacy Archive Branch & Read-Only Legacy Docs](#adr-008-git-history-preservation-legacy-archive-branch--read-only-legacy-docs)

---

## ADR-001: Electron Shell, Zero-Build Vanilla HTML/CSS/ESM Frontend & Raycast Dark Design System
- **Status**: ACCEPTED
- **Date**: 2026-11-28
- **Context**: The legacy `src/ui/app.py` (2,135 lines) coupled CustomTkinter widgets, Tk `StringVar` access from worker threads, config I/O, dependency probing, GA4 telemetry, and batch orchestration in one God Object (`MetadataApp`). It also relied on a vendored `CTkScrollableDropdown` without full license text and exhibited readonly-dropdown regressions, permanent `api_textbox` lockouts after batch completion, and broken regex log filtering.
- **Decision**: Replace CustomTkinter wholesale with a hardened **Electron** shell (`sandbox: true`, `contextIsolation: true`, offline Content-Security-Policy, `app://rjam/` custom protocol, `taskkill /pid <pid> /T /F` teardown) and a **Zero-Build Vanilla HTML + `@layer` CSS + ES Modules** frontend (`Workspace`, `Results`, `Settings` pages) strictly following [`DESIGN.md`](../DESIGN.md) (`#07080a` -> `#121212`, `Inter` `ss03` + `JetBrains Mono` bundled locally, `#079183`/`#14b8a6` teal interactive accents, zero nested CSS `/* /* */` comments, zero native emoji).
- **Consequences**:
  - **Positive**: Matches the `RJ_Auto_Clipper` and `RJ_Curator` desktop stack, removes Tcl/Tk thread-safety crashes and bundler drift, and enables fast offline `node --test` UI verification.
  - **Negative / Trade-offs**: Page controllers must explicitly synchronize DOM nodes via `state.js` subscriptions and imperative hydration.

---

## ADR-002: Local FastAPI Bridge, SQLite WAL, X-Bridge-Token, safeStorage, SSRF Guard & Zero Telemetry
- **Status**: ACCEPTED
- **Date**: 2026-11-28
- **Context**: Legacy v3.12.3 stored plaintext API keys in `Documents/RJ Auto Metadata/config.json` (and unsafe cwd fallback `rjmetadata_config.json`), leaked key suffixes in stdout logs, accepted unvalidated Custom `base_url` inputs (SSRF risk once exposed over HTTP), and forced un-disableable GA4 Measurement Protocol telemetry.
- **Decision**:
  1. Run a local FastAPI backend (`127.0.0.1`) protected by per-launch 32-byte `X-Bridge-Token` middleware across all `/api/*` and `/ws/*` routes (`GET /health` unauthenticated), excluding `"null"` from CORS `allow_origins`.
  2. Persist settings, jobs, items, and logs in SQLite WAL under `%LOCALAPPDATA%\.rjautometadata\metadata.sqlite3`, encrypting API keys via Electron OS `safeStorage` (`enc:v1:...`), masking keys in API responses, redacting secrets in date-foldered logs (`logs/YYYY-MM-DD/`), and offering an explicit opt-in one-time legacy `config.json` importer.
  3. Enforce `validate_ai_base_url()` and `is_blocked_hostname()` SSRF/redirect/private-IP guards on all Custom and provider HTTP operations (allowing explicit local LLM loopback ports only).
  4. Remove GA4 telemetry, `src/utils/analytics.py`, `src/config/config.py`, and `firebase_config*` completely.
- **Consequences**:
  - **Positive**: Eliminates plaintext secret exposure, cwd credential leaks, SSRF vectors, and unwanted cloud telemetry.
  - **Negative / Trade-offs**: Internal tools and test clients must pass `X-Bridge-Token` on authenticated endpoints.

---

## ADR-003: Universal OpenAI-Compatible Vision Client, 4-Tier Model Filter & Zero Hardcoded Models
- **Status**: ACCEPTED
- **Date**: 2026-11-28
- **Context**: Legacy `src/api/` duplicated ~3,417 LoC across 8 provider modules and `provider_manager.py`, mixed raw `requests` with `openai` SDK hidden `max_retries=2` amplification, kept hardcoded fallback model IDs in all 8 provider modules, crashed on video `list[str]` inputs in Mistral/Blackbox/iLabs, misreported Mistral/Blackbox `1`/`0` key checks, ignored `desc_min_words`/`desc_max_chars`, and used an OpenAI `/v1/responses` codepath (~300 LoC custom parser) alongside raw `/models` lists that caused HTTP 400 errors on non-vision models.
- **Decision**:
  1. Replace all 9 legacy `src/api/*` modules with one `httpx`-based async OpenAI-compatible gateway (`core/ai_client.py` + `provider_presets.py` with `max_retries=0`) supporting all 8 built-in presets (`Gemini`, `OpenAI`, `OpenRouter`, `Groq`, `Mistral`, `Blackbox`, `KoboiLLM`, `iLabs`) plus `Custom` (standardizing OpenAI onto `/v1/chat/completions` and superseding the legacy `/v1/responses` note in `docs/HANDOFF.md`).
  2. Enforce **zero hardcoded fallback model IDs**; fail fast with `MODEL_SELECTION_REQUIRED` when empty.
  3. Apply the **4-tier vision model filter** + `Show all` toggle (`MODEL_DENYLIST_REGEX`, `MODEL_ALLOWLIST_REGEX`, native `input_modalities` inspection, user override), superseding the contradictory "no filter" vs "prefix filter" notes in legacy `docs/HANDOFF.md`.
  4. Support uniform `image_paths: list[Path]` payloads for images and video frames, HTTP `400` parameter self-healing (`response_format`, `temperature`, `max_tokens`/`max_completion_tokens`), `Retry-After` per-key cooldown rotation on `429`/`5xx`, fast-fail on `401`/`402`/`403`/`404`, and case-insensitive JSON key repair + word-boundary `smartClamp` + full prompt parameter wiring (`desc_min_words`, `desc_max_chars`, fixed `'Sports/Recreation'`).
- **Consequences**:
  - **Positive**: Eliminates >3,000 LoC of duplicated code, fixes video/key-check parity across all providers, and prevents non-vision model 400 loops.
  - **Negative / Trade-offs**: Drops bespoke OpenAI Responses API fields (which offer no advantage for single-turn metadata JSON extraction).

---

## ADR-004: SQLite QueueService, 3-Failure Circuit Breaker & Non-Destructive Default File Handling
- **Status**: ACCEPTED
- **Date**: 2026-11-28
- **Context**: Legacy `batch_processing.py` unconditionally deleted original input files (`os.remove(input_path)`) before CSV export and even after EXIF/rename failures, suffered an unbounded infinite retry loop when retry futures failed, leaked outer-loop `input_path`/`filename` variables on `as_completed` errors, kept retrying `401`/`403` auth errors across every file, and collapsed stop/cancel states.
- **Decision**:
  1. Adopt SQLite-backed `QueueService` (`Job` 1:N `JobItem`, fresh per-transition sessions, typed `ItemStatus` enum, partial retry of failed items only, startup recovery marking stale `running` items `interrupted`/`failed`).
  2. Enforce **non-destructive copy/output by default**; if an opt-in "Move/Delete source" option is exposed in Phase 4-5, execute it strictly after copy, EXIF, DB commit, and CSV export verification succeed.
  3. Add two-stage **Graceful Stop vs Force Stop** cancellation tokens and a **3-consecutive / immediate-fatal (`401`/`403`/config) circuit breaker**.
- **Consequences**:
  - **Positive**: Prevents silent user source-asset destruction, infinite retry loops, and wasted API quota on invalid credentials.
  - **Negative / Trade-offs**: Requires explicit SQLite schema migrations when adding item-level metadata fields.

---

## ADR-005: Single-Pass Media Prep (1024px/q82), resvg-py SVG Rasterization & On-Demand Tool Downloader
- **Status**: ACCEPTED
- **Date**: 2026-11-28
- **Context**: Legacy `compression.py` downscaled vision inputs to 300px at JPEG quality 10-20, double-compressed vectors, leaked PIL file handles on Windows, skipped CairoSVG on Windows while still bundling a 46.7 MB interactive GTK3 installer and invoking Ghostscript unsafely without `-dSAFER` on raw `.svg` files, and shipped 422 MB of unused GPLv3 FFmpeg binaries alongside ~55 MB of ExifTool/Ghostscript inside a ~340 MB ZIP.
- **Decision**:
  1. Raise single-pass vision preprocessing defaults to `1024px` max dimension at JPEG quality `82` (configurable in Settings), using context-managed `Image.open` + atomic temp replace.
  2. Replace `CairoSVG` + `svglib` + Windows `gtk3-runtime` with self-contained **`resvg-py`** (blocking external URI/file fetches), and enforce `-dSAFER`, `--`, and bounded timeouts on Ghostscript `.eps`/`.ai` rasterization.
  3. Bundle **zero** heavy external CLI binaries (`ExifTool`, `Ghostscript`, `FFmpeg`, `GTK3`) in the application installer; implement `dependency_service.py` with `PATH`-first discovery and on-demand SHA-256-verified downloads into `%LOCALAPPDATA%/RJ Auto Metadata/tools/` (matching `RJ_Auto_Clipper`).
- **Consequences**:
  - **Positive**: Dramatically improves AI vision accuracy, removes interactive GTK3 install prompts, shrinks installer size, and eliminates bundled GPL/AGPL binaries from the distribution archive.
  - **Negative / Trade-offs**: Users enabling ExifTool embedding, `.eps`/`.ai` rasterization, or FFmpeg video extraction must either have tools on `PATH` or click `[Download]` once in Settings -> Dependencies (`.jpg`/`.png` AI + CSV export work immediately with zero tools).

---

## ADR-006: Declarative ExifTool Embedding & 6-Platform CSV Compatibility Contract
- **Status**: ACCEPTED *(with two legacy discrepancies flagged for owner confirmation)*
- **Date**: 2026-11-28
- **Context**: Legacy `exif_writer.py` imported unused `sqlalchemy` and `gemini_api`, hit pipe-buffer deadlocks without `--` or timeouts, lacked a return statement in `_try_minimal_video_metadata()`, and fell through `not_supported` into broken `.svg` writes. Meanwhile `csv_exporter.py` commented out its return statement (silently failing on every run), discarded AI-predicted categories, disabled only Adobe Stock when `auto_kategori_enabled=False`, hardcoded `"ID"` in 123RF, leaked Vecteezy's substring `"vector"` filter into Miri Canvas, and stripped `.` periods prior to `rfind('.')` sentence truncation.
- **Decision**:
  1. Replace `exif_writer.py` with a declarative `EMBED_PROFILES` matrix using `-@` UTF-8 argfiles / `--` + timeouts, explicitly skipping unsupported formats (`.svg`, `.mkv`, `.avi`, `.flv`, `.wmv`) as `skipped_unsupported`, and injecting `inject_keywords` **before** EXIF writing.
  2. Preserve exact 6-platform CSV schemas (`Adobe Stock`, `Shutterstock`, `123RF`, `Vecteezy`, `Depositphotos`, `Miri Canvas`) via `csv.writer`, resolve AI-predicted categories first with weighted keyword fallback, respect `auto_category` consistently across both Adobe Stock and Shutterstock, isolate Vecteezy's word-boundary `\bvectors?\b` filter from Miri Canvas, make 123RF country configurable (default `"ID"`), decouple CSV `Title` from filesystem rename, and surface write/lock errors (`PermissionError`).
  3. Document Adobe Stock **CSV (`1..21`) vs DOM (`10001..10988`)** numeric IDs explicitly in [`docs/references/platform_csv_schemas.md`](references/platform_csv_schemas.md) so CSV export stays strictly on `1..21`.
  4. **Pending Owner Confirmation Items (Pre-Phase 3.3 Cutover)**:
     - **Depositphotos CSV columns**: Legacy `csv_exporter.py:462` writes 5 columns (`Filename,description,Keywords,Nudity,Editorial`), whereas legacy `README.md:198` listed 7 columns (`Filename, Title, Description, Keywords, Category, Nudity, Editorial`). Keep the 5-column runtime baseline in Phase 0 characterization tests until owner confirms whether to retain 5 columns or expand to 7.
     - **Shutterstock image category allowlist & `'Arts'` vs `'The Arts'`**: `for_shutterstock.py` defines 26 image categories using `'Arts'`, whereas legacy `csv_exporter.py:385-390` restricted `allowed_image` to 20 categories and `RJ_AIO_Metadata` web DOM uses `'The Arts'`. Keep existing `for_shutterstock.py` / `csv_exporter.py` behavior under Phase 0 tests and confirm target Shutterstock CSV specification before Phase 3.3.
- **Consequences**:
  - **Positive**: Locks stock-agency submission contracts with golden-master tests before rewriting code.
  - **Negative / Trade-offs**: Requires explicit owner confirmation on Depositphotos column count and Shutterstock category naming before Phase 3.3.

---

## ADR-007: Distribution License (AGPL-3.0 vs MIT) & External Contributor Attribution
- **Status**: PROPOSED *(Pending Owner Decision)*
- **Date**: 2026-11-28
- **Context**: Legacy `RJ_Auto_Metadata` uses `AGPL-3.0` (`LICENSE`), largely because Artifex Ghostscript (`AGPL-3.0`) and `gyan.dev` full FFmpeg (`GPL-3.0`) were bundled inside release archives, while 94 files in `licenses/` were stale/unfilled templates. By contrast, `RJ_Auto_Clipper` and `RJ_Curator` use `MIT`. Under `ADR-005`, the v4 installer bundles **zero** external AGPL/GPL CLI binaries (users download tools on demand into `%LOCALAPPDATA%`). However, commits from external contributors `kaine-na` (PR #4) and `dutaav` (PR #5) exist in git history under `AGPL-3.0`.
- **Decision**: Retain `LICENSE` (`AGPL-3.0`) as-is during Phase 0 pending explicit owner ruling on whether v4.0.0 remains `AGPL-3.0` or transitions to `MIT` (via clean-room rewrite of v4 modules or contributor consent), and regenerate an accurate `THIRD_PARTY_LICENSES.md` from actual v4 Python + JS dependencies in Phase 6.
- **Consequences**:
  - **Positive**: Avoids premature license changes without legal/owner sign-off while preserving contributor credit.
  - **Negative / Trade-offs**: License headers and root `LICENSE` finalization wait on owner decision prior to Phase 6.2.

---

## ADR-008: Git History Preservation, legacy Archive Branch & Read-Only Legacy Docs
- **Status**: ACCEPTED *(Owner Prerequisite Pending)*
- **Date**: 2026-11-28
- **Context**: The repository carries 29 synced release tags (`v2.0.0`..`v3.12.3`), contributor commits (`kaine-na`, `dutaav`), and 61+ GitHub stars. Meanwhile, `main` (`4c9d519`) is 1 merge commit ahead of `dev` (`017c2d8`, identical trees), 14 merged `task/*` branches (local and remote) plus local `pr-4`/`pr-5` remain unpruned, no `legacy` branch exists yet, and `AGENTS.md` Rule #2 keeps `docs/ANALISYS_REFACTORING.md` read-only.
- **Decision**:
  1. Preserve full git history (no `filter-repo` / force-push rewrite) and keep `docs/ANALISYS_REFACTORING.md` + `docs/CODEBASE_ANALYSIS.md` untouched in place during Phase 0 until owner authorizes moving/archiving them.
  2. Have the owner execute the repository branch hygiene prerequisite (`git branch legacy main`, `git switch dev && git merge --ff-only main`, prune the 14 merged `task/*` and local `pr-4`/`pr-5` branches so only `main`, `dev`, `legacy` remain alongside active `task/*` branches).
- **Consequences**:
  - **Positive**: Zero broken commit hashes/tags and full preservation of contributor attribution.
  - **Negative / Trade-offs**: Historical `sample_files/` blobs remain in git pack history (~82 MiB), though removed from active `HEAD` in Sub-phase `0.1`.

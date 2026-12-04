# RJ Auto Metadata

**RJ Auto Metadata** is a local-first AI-powered microstock metadata generator, ExifTool embedder, and 6-platform CSV exporter for photographers, illustrators, and videographers. Built on a hardened **Electron (`sandbox: true`) + Zero-Build Vanilla HTML/CSS/ESM + FastAPI (Python 3.11+) + SQLModel/SQLite WAL** architecture with **Raycast Dark Precision** aesthetics.

![Version](https://img.shields.io/badge/Version-4.0.0-079183)
![License](https://img.shields.io/badge/License-MIT-blue)
![Python](https://img.shields.io/badge/Python-3.11%2B-blue)
![Node](https://img.shields.io/badge/Node-22%2B-brightgreen)
![Platform](https://img.shields.io/badge/Platform-Windows-lightgrey)

Copyright (c) 2026 Riiicil

---

## Key Features

### 1. Universal OpenAI-Compatible AI Vision Gateway
- Supports 6 canonical providers (**Gemini**, **OpenAI**, **OpenRouter**, **KoboiLLM**, **Aivene**, and SSRF-guarded **Custom** OpenAI-compatible endpoints) using a unified async `httpx` client.
- Dynamic `/models` catalog fetching with 4-tier vision model filtering and a `Show all` toggle — zero hardcoded fallback model IDs.
- Multi-key pools stored encrypted with OS `safeStorage` (`Retry-After` cooldown rotation on `429`/`5xx`, automatic dead-key failover on `401`/`402`/`403`, and HTTP `400` parameter self-healing).
- Full prompt controls: `Detailed` / `Balanced` / `Less` / `Custom` length bounds, `AI Guidance`, `Inject Keywords`, opt-in `Auto-Detect Mature / Nudity`, and `Editorial Content` preflight validation.

### 2. Broad Media Support (22 Formats) & Single-Pass Vision Prep
- **Images**: `.jpg`, `.jpeg`, `.png`, `.tiff`, `.tif`, `.psd` (composite preview support).
- **Vectors**: `.svg` (self-contained offline rasterization via `resvg-py`), `.eps`, and `.ai` (rasterized via Ghostscript `-dSAFER`).
- **Videos & Motion**: `.mp4`, `.mov`, `.mkv`, `.avi`, `.flv`, `.wmv`, `.mpeg`, `.mpg`, `.m2ts`, `.asf`, `.dv`, `.gif`, `.3gp` (multi-frame extraction via FFmpeg).
- Single-pass `1024px / q82` vision preprocessing and persistent `560px` canonical JPEG thumbnail caching under `%LOCALAPPDATA%\.rjautometadata\cache\thumbs\`.

### 3. Declarative ExifTool Embedding & 6-Platform CSV Export
- Format-aware EXIF/IPTC/XMP embedding via ExifTool (`-stay_open` worker, magic-byte format verification, `-m` minor-error retry, and opt-in PNG XMP support).
- Exports ready-to-upload CSVs into `<Output Folder>/output_csv/` for 6 microstock platforms with per-platform format filtering and Windows file-lock (`HTTP 423`) checks:
  - **Adobe Stock** (`adobe_stock_export.csv`) — `Filename, Title, Keywords, Category, Releases`
  - **Shutterstock** (`shutterstock_export.csv`) — `Filename, Description, Keywords, Categories, Editorial, Mature content, illustration`
  - **123RF** (`123rf_export.csv`) — `oldfilename, 123rf_filename, description, keywords, country`
  - **Vecteezy** (`vecteezy_export.csv`) — `Filename, Title, Description, Keywords, License, Id`
  - **Depositphotos** (`depositphotos_export.csv`) — `Filename, description, Keywords, Nudity, Editorial`
  - **Miri Canvas** (`miri_canvas_export.csv`) — `fileName, uniqueId, elementName, keywords, tier, contentType`

### 4. 5-Route Studio Workflow (`Workspace`, `Results`, `Logs`, `Settings`, `About`)
- **Workspace (`Ctrl+1`)**: Multi-source file/folder staging, List/Grid lazy thumbnails, live WebSocket pipeline progress, and debounced inspector autosave.
- **Results (`Ctrl+2`)**: Gallery and inline CSV table views, single-item & multi-select Bulk Metadata Editors preserving manual stock/Editorial keywords, and verbatim manual EXIF re-embedding.
- **Logs (`Ctrl+3`)**: Persisted SQLite + real-time WebSocket session log stream with level filtering and per-job deletion.
- **Settings (`Ctrl+4`) & About (`Ctrl+5`)**: Vision media prep defaults, on-demand CLI dependency manager, `Maintenance & Reset`, and system diagnostics.

### 5. On-Demand External CLI Tools (Zero Bundled Bloat)
- External CLI binaries (`ExifTool`, `Ghostscript`, `FFmpeg`) are **not** bundled in installers or release archives.
- Discovers tools on system `PATH` first, or downloads pinned, SHA-256-verified builds on demand into `%LOCALAPPDATA%\.rjautometadata\tools\` via **Settings -> External CLI Dependencies**.

### 6. Local-First Security & Non-Destructive Pipeline
- Enforces per-launch `X-Bridge-Token` bridge authentication, Electron `sandbox: true` + `contextIsolation: true`, fail-closed OS `safeStorage` API key encryption, SSRF URL guards, strict offline CSP, and zero cloud telemetry.
- Non-destructive output copying by default; opt-in `Move / Delete Source Originals` requires explicit confirmation and only unlinks assets verified as written to at least one on-disk CSV.
- Includes post-run `Retry Failed`, item-fatal isolation vs 3-failure circuit breaker, and two-stage Graceful / Force Stop cancellation.

---

## Installation (Windows)

1. Download `v4.0.0.zip` from the [Releases page](https://github.com/riiicil/rj-auto-metadata/releases).
2. Extract the archive and run `setup.exe` (or run `RJ Auto Metadata-Portable-4.0.0-x64.exe` directly when using the standalone portable build).
3. Launch **RJ Auto Metadata**, enter your AI provider API key(s) in **Workspace -> AI Engine**, fetch and select a vision model, and optionally install external CLI tools (`ExifTool`, `Ghostscript`, `FFmpeg`) in **Settings -> External CLI Dependencies**.

> [!NOTE]
> **Windows SmartScreen**: Release executables are currently unsigned. If Windows Defender SmartScreen displays *"Windows protected your PC"*, verify that you downloaded the archive from the official GitHub Releases page and select **More info** -> **Run anyway**.

> [!NOTE]
> **Fresh v4 Configuration**: v4 uses a dedicated SQLite database and OS `safeStorage` key store under `%LOCALAPPDATA%\.rjautometadata\` without importing legacy configuration files. Re-configure API keys and preferences directly in the v4 UI.

---

## Requirements (Development)

- **OS**: Windows 10 / 11 (x64)
- **Python**: `3.11+` (`3.12` or `3.13`, `<3.14`) with `uv`
- **Node.js**: `22+` and **pnpm**: `9+` (`11.5+` verified)

---

## Development Setup

1. Clone the repository:
   ```powershell
   git clone https://github.com/riiicil/rj-auto-metadata.git
   cd RJ_Auto_Metadata
   ```

2. Create/sync the Python virtual environment in `.venv`:
   ```powershell
   $env:UV_PROJECT_ENVIRONMENT = (Join-Path (Get-Location) '.venv')
   uv sync --project backend --extra dev --frozen
   ```

3. Install Node workspace dependencies (Electron + TypeScript):
   ```powershell
   pnpm install --frozen-lockfile
   ```

4. Launch the application in development mode:
   ```powershell
   .\scripts\dev.ps1
   ```
   Or launch the Electron shell directly (spawns and manages the local FastAPI bridge automatically):
   ```powershell
   .\scripts\app.ps1
   ```

---

## Running Tests

```powershell
# Run full repository verification (SemVer sync, Electron tsc/build, frontend, pytest, Ruff, git hygiene)
.\scripts\check.ps1

# Individual suites
pnpm run test:electron
pnpm run test:frontend
.\.venv\Scripts\pytest -c backend/pyproject.toml tests/backend/ -v

# Live Electron + FastAPI Chromium DevTools Protocol (CDP) smoke check
node scripts/cdp_smoke.mjs --mode dev
```

---

## Building Windows Installers (NSIS + Portable)

1. Ensure PyInstaller (`--extra build`) is synced into `.venv`:
   ```powershell
   $env:UV_PROJECT_ENVIRONMENT = (Join-Path (Get-Location) '.venv')
   uv sync --project backend --extra dev --extra build --frozen
   ```

2. Run the end-to-end release build orchestrator:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/build.ps1 -Clean
   ```
   Optional flags: `-SkipTests`, `-SkipBackendBundle`, `-SkipElectronPackage`.

3. Built outputs are written to `dist/` (`setup.exe`, `RJ Auto Metadata-Portable-4.0.0-x64.exe`, `win-unpacked/`) and the release archive to `releases/v4.0.0.zip`.

---

## Project Structure

```text
RJ_Auto_Metadata/
├── AGENTS.md                  # Root agent governance & workflow rules
├── CLAUDE.md                  # Governance pointer
├── DESIGN.md                  # Raycast Dark Precision design tokens
├── CHANGELOG.md               # Semantic Versioning release history
├── CONTRIBUTING.md            # Bug report & contribution guidelines
├── LICENSE                    # MIT License
├── THIRD_PARTY_LICENSES.md    # Auto-generated dependency & asset notices
├── package.json               # Root workspace manifest (v4.0.0) & scripts
├── .github/workflows/ci.yml   # Windows CI verification workflow
├── electron/                  # Hardened Electron shell (src/main.ts, src/preload.ts)
├── frontend/                  # Zero-Build Vanilla HTML + @layer CSS + ES Modules UI
│   ├── assets/                # Brand logo & bundled offline WOFF2 fonts
│   ├── components/            # CustomSelect, Modals, Pagination, Tooltip, Icons, Toast
│   ├── pages/                 # Workspace, Results, Logs, Settings, About
│   ├── services/              # ApiBridge, WebSocket client, Validators, ThumbnailLoader, Autosave
│   └── styles/                # Raycast Dark Precision layered CSS
├── backend/                   # FastAPI + SQLModel + AI/Media/EXIF/CSV services
│   ├── pyproject.toml         # Backend metadata, Ruff & Pytest configuration
│   ├── uv.lock                # Locked Python dependency graph
│   ├── run.py                 # Standalone uvicorn entrypoint (UTF-8 stdio)
│   ├── app/api/               # REST & WebSocket routers (health, settings, providers, jobs, logs, exports, system)
│   ├── app/core/              # Config, security, logger, AI client, prompt engine, sanitizer, presets, errors
│   ├── app/db/                # SQLModel schema & SQLite WAL initialization/migrations
│   └── app/services/          # Dependency downloader, media prep, thumbnails, ExifTool, categories, CSV, queue
├── resources/icons/           # Application brand icons (app.ico, app.png)
├── tests/                     # Backend unit/integration pytest & frontend node --test suites
├── scripts/                   # dev.ps1, app.ps1, check.ps1, build.ps1, sync_version.py, generate_licenses.py, cdp_smoke.mjs
└── docs/                      # Architecture, Roadmap, Decisions, Platform References & Session Logs
```

---

## Documentation Entry Point

Start with [`AGENTS.md`](AGENTS.md) and [`docs/INDEX.md`](docs/INDEX.md) for architecture specifications, platform CSV schemas, ExifTool matrices, governance policies, and session logs.

---

## Support & Community

- **Bug Reports & Feature Requests**: [GitHub Issues](https://github.com/riiicil/rj-auto-metadata/issues)
- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md)
- **Support Development**: [Click here](https://s.id/rjsupport)

---

## License

This project is licensed under the **MIT License**. See the [LICENSE](LICENSE) file for details, and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for third-party dependency and asset notices.

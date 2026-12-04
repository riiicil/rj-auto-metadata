# Git Policy — RJ Auto Metadata

## 1. Branch Hierarchy

```mermaid
flowchart TD
    Main["main (Stable Production Releases Only)"]
    Dev["dev (Active Integration Branch)"]
    Legacy["legacy (Read-Only v3.12.3 Archive)"]
    Task0["task/repo-cleanup-governance (Phase 0)"]
    Task1["task/backend-core-foundation (Phase 1)"]
    Task2["task/ai-gateway-sanitizer (Phase 2)"]

    Main --> Dev
    Main --> Legacy
    Dev --> Task0
    Task0 -->|"git merge --no-ff"| Dev
    Dev --> Task1
    Task1 -->|"git merge --no-ff"| Dev
    Dev --> Task2
    Task2 -->|"git merge --no-ff"| Dev
```

- **`main`**: Production and stable public releases only. Direct commits to `main` are strictly forbidden.
- **`dev`**: Active integration branch. All completed `task/*` branches merge into `dev` via `--no-ff`.
- **`legacy`**: Dedicated read-only archive branch preserving the pre-rebuild v3.12.3 snapshot (`4c9d519`), historical v3 analysis docs, AGPL-3.0 baseline, and contributor attribution (`kaine-na`, `dutaav`). *(Created locally from `main`; remote push and pruning of the 14 merged `task/*` branches await owner action.)*
- **`task/*`**: Working branches branched from `dev`. All feature implementation, refactoring, tests, and documentation updates occur exclusively in task branches.

---

## 2. Branch Naming Conventions

Format: `task/<kebab-case-description>`

- Short, descriptive, and all lowercase with hyphen-separated words.
- **Do NOT include phase number prefixes** (use `task/backend-core-foundation`, never `task/phase1-backend`).

| Phase | Canonical Task Branch Name | Invalid Branch Name |
| :--- | :--- | :--- |
| **Phase 0** | `task/repo-cleanup-governance` | `task/phase0-init` |
| **Phase 1** | `task/backend-core-foundation` | `task/phase1-backend` |
| **Phase 2** | `task/ai-gateway-sanitizer` | `task/phase2-ai` |
| **Phase 3** | `task/media-metadata-pipeline` | `task/phase3-media` |
| **Phase 4** | `task/queue-orchestrator-ws` | `task/phase4-queue` |
| **Phase 5** | `task/electron-vanilla-ui` | `task/phase5-ui` |
| **Phase 6** | `task/packaging-release` | `task/phase6-release`, `release/v4.0.0` |

---

## 3. Atomic Sub-Phase Commit Discipline & Conventional Commits

Every Sub-Phase (`0.1` through `6.10`) equals **1 Atomic Commit** that bundles implementation code, automated tests, and updated governance documentation (`docs/CURRENT_STATE.md`, `docs/HANDOFF.md`, `docs/ROADMAP.md`, and `docs/agent-logs/YYYY-MM-DD.md`) in the **same commit**. (Only governance-bootstrap Sub-Phase `0.2` produces a docs-only commit.)

```text
<type>(<scope>): <description>
```

- **Single-Line Only (No Body)**: Commit messages must be a single line only — do **NOT** add body paragraphs, `WHY:` lines, bullet points, or multi-line explanations.
- **Subject Line**: Maximum 72 characters, lowercase type and single scope, imperative mood, zero native emoji.
- **Single Scope Only**: Always use one lowercase scope token inside parentheses (`<type>(<scope>):`); comma-separated multi-scopes (such as `fix(a,b):`) are prohibited.
- **Allowed Types**: `feat`, `fix`, `refactor`, `docs`, `style`, `chore`, `test`, `perf`, `build`.

---

## 4. Merge Policy

When all Sub-Phases of a phase are complete and verified (and only after owner confirmation):
```powershell
git checkout dev
git merge --no-ff task/<branch-name> -m "merge: branch 'task/<branch-name>' into dev"
git push origin dev
git branch -d task/<branch-name>
```

---

## 5. Remote Push Policy

- **Configured Public Remote**: `origin` -> `https://github.com/riiicil/rj-auto-metadata.git`
- **No Unauthorized Remote Pushes**: AI agents and scripts must **NEVER** push branches or tags to `origin` without explicit owner authorization, and must verify `.gitignore` blocks all sensitive/local artifacts before any approved push.
- Remote branch pruning (`git push origin --delete ...`) is permitted only when explicitly authorized by the repository owner.

---

## 6. Prohibited Files & Repository Hygiene

The following files and directories must never be tracked or committed:
- Virtual environments and caches: `.venv/`, `venv/`, `env/`, `ENV/`, `__pycache__/`, `.pytest_cache/`, `.ruff_cache/`, `.mypy_cache/`, `node_modules/`.
- Build outputs and binaries: `dist/`, `dist_nuitka/`, `dist_nuitka_no_cs/`, `releases/`, `dist-electron/`, `renderer-dist/`, `build/`, `setup.iss`, `*.exe`, `*.zip`, `*.tsbuildinfo`.
- Databases, configs, and credentials: `*.sqlite3*`, `*.db*`, `*config*.json`, `processed_cache.json`, `firebase_config.py`, `src/config/firebase_config.py`, `api_jikaperlu/`, `.env`, `.env.*`, `*.env`, `*.key`, `*.pem`, `safe_storage*.bin`.
- Legacy release folders and local CLI tools (root-anchored): `/v[0-9]*/`, `/v.[0-9]*/`, `/tools/`, `/installers/`, `/Installers/`.
- Runtime logs, reference archives, and scratch dirs: `logs`, `logs/`, `*.log`, `bahan/`, `scratch/`.

---

## 7. Release & Versioning Policy

The project strictly follows **Semantic Versioning 2.0.0 (SemVer)** (`vX.Y.Z`: `MAJOR.MINOR.PATCH`).

### A. Version Increment Rules
- **MAJOR (`X.0.0`)**: Incompatible API changes, major architectural rewrites (e.g., `v4.0.0`), or breaking storage/schema migrations.
- **MINOR (`0.X.0`)**: Backwards-compatible new features (e.g., new platform exporter, tool capability, UI workflow).
- **PATCH (`0.0.X`)**: Backwards-compatible bug fixes, parser hardening, or documentation fixes.

### B. Version Synchronization
Root **`package.json`** (`"version"`) is the single canonical source of truth for Semantic Versioning (`X.Y.Z` or `X.Y.Z-dev.N`). Before committing release or packaging changes:
1. Run `python scripts/sync_version.py` (or `python scripts/sync_version.py --check`, enforced by `scripts/check.ps1` and `scripts/build.ps1`) to synchronize:
   - Root `package.json` (canonical SemVer source)
   - `electron/package.json` (exact SemVer)
   - `backend/pyproject.toml` (PEP 440 conversion via `semver_to_pep440()`, e.g. `4.0.0-dev.0` -> `4.0.0.dev0`)
2. Runtime targets (`electron/src/main.ts`, `backend/app/core/config.py`, `frontend/index.html`) resolve the version dynamically at boot (`app.getVersion()` / root `package.json` -> `RJ_APP_VERSION` / `importlib.metadata` -> UI `#appVersionTag`), never from hardcoded literals.
3. For stable tags on `main`, ensure `README.md` and `CHANGELOG.md` also reflect the release version.

### C. Release Tagging & Merge Sequence
1. Ensure all backend (`pytest tests/backend/`), frontend (`node --test tests/frontend/*.test.mjs`), and Electron (`tsc --noEmit`) verification suites pass and documentation is synchronized on the working branch.
2. Run `scripts/build.ps1` to produce packaged installer artifacts (`dist/setup.exe`, Portable `.exe`, and `releases/vX.Y.Z.zip`) without bundled external CLI binaries.
3. Merge the task branch into `dev` using non-fast-forward:
   ```powershell
   git checkout dev
   git merge --no-ff task/<branch-name> -m "merge: branch 'task/<branch-name>' into dev"
   git push origin dev
   git branch -d task/<branch-name>
   ```
4. Merge `dev` into `main` for the official release:
   ```powershell
   git checkout main
   git merge --no-ff dev -m "chore(release): vX.Y.Z"
   ```
5. Create an annotated Git tag matching the version:
   ```powershell
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   ```
6. Push branches and tags to the remote repository only upon explicit user instruction:
   ```powershell
   git push origin main dev --tags
   ```

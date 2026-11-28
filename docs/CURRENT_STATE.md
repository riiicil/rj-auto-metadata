# Current Project State — RJ Auto Metadata

*Last Updated: 2026-11-28*  
*Active Branch: `task/repo-cleanup-governance`*  
*Current Milestone: Phase 0 (Git Hygiene, Governance & Characterization Baseline — Sub-Phase 0.2 Complete)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[IN_PROGRESS]` (`Sub-Phase 0.1` `[COMPLETE]`, `Sub-Phase 0.2` `[COMPLETE]`, `Sub-Phase 0.3` `[PLANNED]`)
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[PLANNED]` (`Sub-Phases 1.1`-`1.3`)
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[PLANNED]` (`Sub-Phases 2.1`-`2.2`)
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[PLANNED]` (`Sub-Phases 3.1`-`3.3`)
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[PLANNED]` (`Sub-Phases 4.1`-`4.2`)
- **Phase 5 — Electron Shell & Zero-Build Vanilla ESM Frontend**: `[PLANNED]` (`Sub-Phases 5.1`-`5.4`)
- **Phase 6 — Packaging, Licensing & v4.0.0 Release Readiness**: `[PLANNED]` (`Sub-Phases 6.1`-`6.2`)

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean (`4c9d519`, tag `v3.12.3`) | Stable v3.12.3 production release baseline |
| `dev` | Synced w/ `origin/dev` (`017c2d8`) | Integration branch (1 merge commit behind `main`, empty tree diff; owner ff pending) |
| `legacy` | Pending owner creation | Read-only v3.12.3 archive branch from `main` (`4c9d519`) |
| `task/repo-cleanup-governance` | Active | Phase 0 workspace cleanup, governance suite, ADRs, and baseline characterization tests |

*(Note: 14 merged `task/*` branches and local `pr-4`/`pr-5` remain awaiting owner pruning.)*

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | `.gitattributes`, anchored `.gitignore`, `package.json` (`4.0.0-dev.0`), `pnpm-workspace.yaml`, `backend/pyproject.toml`; `sample_files/` & `licenses/` removed | Clean `main`/`dev`/`legacy` + `pnpm` workspace + gitignored `bahan/`, `scratch/`, `/v*/`, `/tools/` | `[COMPLETE]` |
| **Governance & Reference Specs** | `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `docs/{INDEX,DOCS_STYLE,ARCHITECTURE,GIT_POLICY,CURRENT_STATE,HANDOFF,ROADMAP,DECISIONS}.md`, `docs/references/{platform_csv_schemas,exiftool_format_matrix}.md`, `docs/agent-logs/2026-11-28.md` | Full English zero-emoji governance suite + formal ADRs + platform CSV & ExifTool specs | `[COMPLETE]` |
| **Baseline Characterization Tests** | Existing `tests/api/` (`13` smoke tests); `tests/backend/unit/` pending Sub-Phase `0.3` | Offline golden-master `pytest` suite covering categories, 6 CSV schemas & sanitizers | `[PLANNED]` |
| **Legacy Runtime (`src/`, `main.py`)** | Retained untouched during Phase 0 for characterization testing (`v3.12.3`) | Replaced cleanly by `backend/`, `electron/`, `frontend/` and deleted in Sub-Phase `6.1` | `[PLANNED]` |
| **FastAPI Backend (`backend/`)** | `backend/pyproject.toml` scaffolded only | FastAPI + SQLite WAL + `X-Bridge-Token` + SSRF guard + universal AI gateway + media/EXIF/CSV/queue | `[PLANNED]` |
| **Electron & Vanilla ESM UI (`electron/`, `frontend/`)** | Not yet scaffolded | Hardened Electron shell + Raycast Dark Precision Zero-Build ESM (`Workspace`, `Results`, `Settings`) | `[PLANNED]` |

---

## 4. What Exists

- **Root Manifests & Git Config**: `.gitattributes`, `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, `LICENSE` (AGPL-3.0, pending `ADR-007`), `README.md` (v3.12.3, refreshed in Phase 6.2), `CHANGELOG.md`, `CONTRIBUTING.md`.
- **Governance & Specs (`docs/`)**: `INDEX.md`, `DOCS_STYLE.md`, `ARCHITECTURE.md`, `GIT_POLICY.md`, `CURRENT_STATE.md`, `HANDOFF.md`, `ROADMAP.md`, `DECISIONS.md` (`ADR-001`..`ADR-008`), `references/platform_csv_schemas.md`, `references/exiftool_format_matrix.md`, `agent-logs/2026-11-28.md`.
- **Read-Only Legacy Docs (Untouched)**: `docs/ANALISYS_REFACTORING.md` (read-only per `AGENTS.md`), `docs/CODEBASE_ANALYSIS.md`.
- **Backend Scaffold (`backend/`)**: `backend/pyproject.toml`.
- **Legacy v3.12.3 Code & Existing Smoke Tests**: `main.py`, `requirements.txt`, `src/*`, `tests/api/{test_custom_provider_smoke.py,test_ilabs_and_spaces.py}`, `assets/`.
- **Gitignored Local Folders (Not Committed)**: `bahan/`, `scratch/`, `tools/`, `installers/`, `dist_nuitka/`, `setup.iss`, `v3.*/`, `v.3.12.1/`, `*.zip`, `src/config/firebase_config.py`.

---

## 5. What Does NOT Exist Yet

- `tests/backend/unit/` golden-master characterization suites (Sub-Phase `0.3`).
- `backend/app/*`, `backend/run.py` (Phases `1`-`4`).
- `electron/`, `frontend/`, `tests/frontend/` (Phase `5`).
- `scripts/{dev,app,build,check}.ps1`, `resources/icons/`, `THIRD_PARTY_LICENSES.md` (Phase `6`).

---

## 6. Testing & Build Verification Status

- **Sub-Phase 0.1 (`8f35c03`)**: `git ls-files -i -c --exclude-standard` empty; `backend/pyproject.toml` (`TOML_OK`) & `package.json` (`JSON_OK`) parsed; `pytest tests/api/ -v` (`13 passed`); `git status -sb` clean.
- **Sub-Phase 0.2 *(this commit)***: Internal markdown link check, zero-native-emoji scan across `AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, and `docs/`, plus verification that `docs/ANALISYS_REFACTORING.md` and `docs/CODEBASE_ANALYSIS.md` have zero diff.

---

## 7. Immediate Next Step

- Execute **Sub-Phase 0.3**: create `tests/backend/conftest.py` and `tests/backend/unit/{test_categories_baseline,test_csv_schemas_baseline,test_sanitizers_baseline}.py` locking down v3.12.3 category scoring, 6-platform CSV outputs, and sanitizer invariants before any backend code rewrite.

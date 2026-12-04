# Documentation Index — RJ Auto Metadata

> **Purpose**: Central navigation map and reading order for all governance, architecture, design, platform specification, and operational documents in the **RJ Auto Metadata** repository.

---

## 1. Required Reading Order for Agents

Every AI coding agent and contributor must read these documents in order before modifying any code:

| Order | Document | Role & Scope |
| :---: | :--- | :--- |
| **1** | [`AGENTS.md`](../AGENTS.md) | Root governance policy, local-first security boundaries, zero-emoji & zero-hardcoded-model rules, and atomic Sub-Phase commit loop (`1 Sub-Phase = 1 Commit`). |
| **2** | [`DESIGN.md`](../DESIGN.md) | Raycast Dark Precision design tokens (`#07080a` -> `#121212`), `Inter` `ss03` typography, teal accent mapping, and hairline geometry specification. |
| **3** | [`docs/INDEX.md`](INDEX.md) | This documentation map and target repository directory layout. |
| **4** | [`docs/DOCS_STYLE.md`](DOCS_STYLE.md) | Formatting standards, Zero Native Emoji rule, and mandatory templates for `CURRENT_STATE`, `HANDOFF`, `DECISIONS`, `CHANGELOG`, and `agent-logs`. |
| **5** | [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | Target v4 Electron + FastAPI + SQLite WAL architecture, universal AI gateway, media prep, ExifTool embedding, 6-platform CSV export, and 3-layer test strategy. |
| **6** | [`docs/GIT_POLICY.md`](GIT_POLICY.md) | Branch topology (`main`, `dev`, `legacy`, `task/<kebab-case>`), Conventional Commits, merge policy, remote push policy, and v4 SemVer synchronization rules. |
| **7** | [`docs/CURRENT_STATE.md`](CURRENT_STATE.md) | Live phase status, branch matrix, subsystem inventory, and test/build status. |
| **8** | [`docs/HANDOFF.md`](HANDOFF.md) | High-signal operational continuity brief from the immediate prior session. |
| **9** | [`docs/ROADMAP.md`](ROADMAP.md) | v4 rebuild Phases 0-6 (`0.1`-`6.10`) and verification gates. |
| **10** | [`docs/DECISIONS.md`](DECISIONS.md) | Formal Architectural Decision Records (`ADR-001`..`ADR-008`). |
| **11** | [`docs/references/`](references/) | Technical specifications (`platform_csv_schemas.md`, `exiftool_format_matrix.md`). |
| **12** | [`docs/agent-logs/`](agent-logs/) | Daily chronological flight recorder logs (`YYYY-MM-DD.md`, newest entry at top). |

> [!NOTE]
> **Archived Legacy Snapshots**: Historical v3.x documents (`docs/ANALISYS_REFACTORING.md` and `docs/CODEBASE_ANALYSIS.md`) have been archived on the read-only `legacy` branch (`4c9d519`). [`docs/DECISIONS.md`](DECISIONS.md) and [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) are the sole v4 architectural authorities.

---

## 2. Repository Layout (v4.0.0)

```text
RJ_Auto_Metadata/
├── AGENTS.md                        # Root agent governance & required reading order
├── CLAUDE.md                        # Thin governance pointer to AGENTS.md
├── DESIGN.md                        # Raycast Dark Precision design system reference
├── README.md                        # User & developer quickstart (v4.0.0 MIT)
├── CHANGELOG.md                     # Semantic Versioning release changelog
├── CONTRIBUTING.md                  # Bug report & contribution guidelines
├── LICENSE                          # MIT License (see ADR-007)
├── THIRD_PARTY_LICENSES.md          # Generated dependency & asset notices
├── SC.url                           # GitHub repository shortcut packaged in release ZIP
├── SUPPORT ME.url                   # Support link shortcut packaged in release ZIP
├── package.json                     # Root workspace manifest (v4.0.0) & scripts
├── pnpm-lock.yaml                   # Locked Node/Electron dependency graph
├── pnpm-workspace.yaml              # Workspace packages (electron)
├── .gitattributes                   # LF/CRLF line ending normalization rules
├── .gitignore                       # Ignores .venv, node_modules, dist, /tools/, /v[0-9]*/, *config*.json, logs/, bahan/, scratch/
├── .github/workflows/ci.yml         # Windows CI verification workflow
├── bahan/                           # Consolidated local reference archive (gitignored)
├── scratch/                         # Temporary agent scripts & spike dumps (gitignored)
├── resources/                       # Brand application icons (app.ico, app.png)
├── docs/                            # Governance, Architecture, Roadmap, Decisions, References & Logs
├── electron/                        # Hardened Electron desktop shell (main.ts, preload.ts)
├── frontend/                        # Zero-Build Vanilla HTML + CSS (@layer) + ES Modules UI
├── backend/                         # FastAPI (Python 3.11+) + SQLModel + uv.lock + AI/Media/EXIF/CSV services
├── tests/
│   ├── backend/                     # Offline pytest characterization, unit & integration tests
│   └── frontend/                    # Offline node --test UI, bridge & contract tests
└── scripts/                         # dev/app/check/build PowerShell scripts, sync_version.py, generate_licenses.py, cdp_smoke.mjs
```

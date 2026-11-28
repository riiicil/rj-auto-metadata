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
| **9** | [`docs/ROADMAP.md`](ROADMAP.md) | v4 rebuild Phases 0-6 (19 atomic Sub-Phases `0.1`-`6.2`) and verification gates. |
| **10** | [`docs/DECISIONS.md`](DECISIONS.md) | Formal Architectural Decision Records (`ADR-001`..`ADR-008`). |
| **11** | [`docs/references/`](references/) | Technical specifications (`platform_csv_schemas.md`, `exiftool_format_matrix.md`). |
| **12** | [`docs/agent-logs/`](agent-logs/) | Daily chronological flight recorder logs (`YYYY-MM-DD.md`, newest entry at top). |

> [!NOTE]
> **Read-Only Legacy Historical Snapshots**: [`docs/ANALISYS_REFACTORING.md`](ANALISYS_REFACTORING.md) (preserved strictly read-only per `AGENTS.md` Rule #2) and [`docs/CODEBASE_ANALYSIS.md`](CODEBASE_ANALYSIS.md) are retained untouched as historical v3.x artifacts until explicitly archived by owner decision. Do not treat them as v4 architectural truth; [`docs/DECISIONS.md`](DECISIONS.md) and [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) supersede them.

---

## 2. Target Repository Layout (v4 Rebuild)

```text
RJ_Auto_Metadata/
├── AGENTS.md                        # Root agent governance & required reading order
├── CLAUDE.md                        # Thin governance pointer to AGENTS.md
├── DESIGN.md                        # Raycast Dark Precision design system reference
├── README.md                        # User & developer quickstart
├── CHANGELOG.md                     # Semantic Versioning release changelog
├── LICENSE                          # Project license (see ADR-007)
├── THIRD_PARTY_LICENSES.md          # Generated dependency licenses [Phase 6]
├── package.json                     # Root workspace scripts (pnpm & Node >= 22)
├── pnpm-workspace.yaml              # Workspace packages (electron)
├── .gitattributes                   # LF/CRLF line ending normalization rules
├── .gitignore                       # Ignores .venv, node_modules, dist, /tools/, /v[0-9]*/, *config*.json, logs/, bahan/, scratch/
├── bahan/                           # Consolidated local reference archive (gitignored)
├── scratch/                         # Temporary agent scripts & spike dumps (gitignored)
├── resources/                       # Brand application icons (app.ico, app.png) [Phase 5-6]
├── docs/                            # Governance, Architecture, Roadmap, Decisions, References & Logs
├── electron/                        # Hardened Electron desktop shell (main.ts, preload.ts) [Phase 5]
├── frontend/                        # Zero-Build Vanilla HTML + CSS (@layer) + ES Modules UI [Phase 5]
├── backend/                         # FastAPI (Python 3.11+) + SQLModel + AI/Media/EXIF/CSV services [Phase 1-4]
├── tests/
│   ├── backend/                     # Offline pytest characterization, unit & integration tests [Phase 0-4]
│   └── frontend/                    # Offline node --test UI, bridge & contract tests [Phase 5]
├── scripts/                         # PowerShell & batch launchers / build pipeline [Phase 6]
└── src/                             # Legacy v3.12.3 modules (retained until Phase 6.1 removal)
```

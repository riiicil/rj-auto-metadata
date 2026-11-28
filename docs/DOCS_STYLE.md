# DOCS_STYLE.md — Documentation Standards & Templates
**Standardization Guide for All Project Documentation in `docs/`**

> **Purpose**: This document establishes rigid structure templates and formatting rules for all documentation across the **RJ Auto Metadata** repository. Every AI agent and human contributor must follow these exact templates to ensure uniform consistency across sessions.

---

## 1. General Formatting Rules

1. **Language**: All formal documentation in `docs/` must be written in **English**.
2. **Zero Native Emoji Policy**:
   - Native emoji characters (e.g., status circles, rockets, checkmarks, warning triangles, folder icons, etc.) are **strictly prohibited** in all documentation, UI code, commit messages, and logs.
   - Use plain text badges instead (e.g., `[COMPLETE]`, `[IN_PROGRESS]`, `[PLANNED]`, `[DEFERRED]`, `[BLOCKED]`, `[YES]`, `[NO]`).
3. **Chronological Ordering & Daily Numbering**:
   - In `docs/agent-logs/YYYY-MM-DD.md`, **newest entries must always be placed at the top** (`newest at top, oldest at bottom`).
   - Each daily log file resets numbering starting at **`Session Entry 1`** (with `1` at the bottom and incrementing `2`, `3`, ... upward for subsequent entries on that same date).
4. **Alert Blocks**: Use GitHub markdown alerts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`) for emphasis. Never nest alerts.
5. **File Links**: Always use markdown link syntax with relative repo paths or file basenames (e.g., [`AGENTS.md`](../AGENTS.md) or [`docs/ARCHITECTURE.md`](ARCHITECTURE.md)).

---

## 2. Standard Template: `docs/agent-logs/YYYY-MM-DD.md`

`agent-logs/` serves as the granular audit trail (the "Flight Recorder"). Every daily log file must follow this exact structure:

```markdown
# Agent Log — YYYY-MM-DD

---

<!-- NEW ENTRIES GO HERE — newest at top, oldest at bottom -->

## Session Entry <N> — <Concise Title of Work>

**Time:** ~HH:MM WIB (or ISO 8601 string)  
**Branch:** `task/<branch-name>`  
**Commit:** `<commit-hash>` `<commit-message>`  
**Product code changed:** YES | NO  
**Pushed:** YES | NO  

### What Was Done
- **<Component or Area 1> (<file/path>):**
  - <Specific technical detail of what was built or changed>
  - <Rationale or key implementation logic>
- **<Component or Area 2> (<file/path>):**
  - <Specific technical detail>
- **Verification:**
  - <Commands executed, tests passed, manual checks verified>

---
```

---

## 3. Standard Template: `docs/HANDOFF.md`

`HANDOFF.md` serves as the operational continuity brief (the "Baton Pass"). It must allow an incoming agent to immediately resume work without reading full conversation history.

> [!IMPORTANT]
> `HANDOFF.md` is **NOT** a dump of all past commit descriptions. It is a living, high-signal operational briefing.

```markdown
# Agent Handoff Guide — RJ Auto Metadata

> **Purpose**: Essential operational context, in-flight state, architectural gotchas, and immediate instructions for incoming AI agents resuming work.

---

## 1. Immediate Operational State

- **Current Milestone**: Phase X (<Phase Name>)
- **Active Branch**: `task/<branch-name>`
- **Latest Commit**: `<commit-hash>` `<commit-message>`
- **Working Tree**: Clean | Changes in progress
- **Build / Test State**: Verified healthy | Failing

---

## 2. Active In-Flight Context

<1-2 paragraphs detailing exactly what was just completed in the latest session, what state the system is currently in, and any pending decisions or ongoing threads.>

---

## 3. Actionable Next Steps for Incoming Agent

1. **Step 1 (<Component/Scope>)**: <Precise first action the next agent must execute>
2. **Step 2 (<Component/Scope>)**: <Subsequent action>
3. **Step 3 (<Verification>)**: <Verification step to validate completion>

---

## 4. Critical Gotchas & Architectural Traps

<List of hard-learned discoveries, runtime quirks, and traps that the incoming agent must avoid.>
- **Trap 1**: <Description and required workaround>
- **Trap 2**: <Description and required workaround>

---

## 5. How to Run & Verify Locally

1. Run backend tests: `pytest tests/backend/`
2. Run frontend tests: `node --test tests/frontend/*.test.mjs`
3. Check Electron types: `pnpm --filter @rj-auto-metadata/electron exec tsc --noEmit`

---

## 6. Recent Session Handoff Log

| Session | Date | Branch | Commit | Summary | Next Focus |
| :---: | :---: | :--- | :---: | :--- | :--- |
| 02 | YYYY-MM-DD | `task/...` | `<hash>` | <Brief summary> | <Target of next session> |
| 01 | YYYY-MM-DD | `task/...` | `<hash>` | <Brief summary> | <Target of next session> |
```

---

## 4. Standard Template: `docs/CURRENT_STATE.md`

`CURRENT_STATE.md` serves as the architectural inventory dashboard:

```markdown
# Current Project State — RJ Auto Metadata

*Last Updated: YYYY-MM-DD*  
*Active Branch: `task/<branch-name>`*  
*Current Milestone: Phase X (<Phase Name>)*

---

## 1. Current Phase Progress

- **Phase 0 — Git Hygiene, Governance & Characterization Baseline**: `[COMPLETE]`
- **Phase 1 — Backend Core, Security, Persistence & On-Demand Tools**: `[PLANNED]`
- **Phase 2 — Universal AI Gateway, Prompt Engine & Sanitizer**: `[PLANNED]`
- **Phase 3 — Media Prep, ExifTool Embedding, Categories & CSV Export**: `[PLANNED]`
- **Phase 4 — Queue Service, Orchestrator, Stop & WebSocket API**: `[PLANNED]`
- **Phase 5 — Electron Shell & Zero-Build Vanilla ESM Frontend**: `[PLANNED]`
- **Phase 6 — Packaging, Licensing & v4.0.0 Release Readiness**: `[PLANNED]`

---

## 2. Branches Matrix

| Branch | Status | Purpose |
| :--- | :--- | :--- |
| `main` | Clean | Stable production releases only |
| `dev` | Integration | Active development integration branch |
| `legacy` | Archive | Read-only v3.12.3 archive snapshot (pending owner creation) |
| `task/<branch>` | Active | <Scope of current feature branch> |

---

## 3. Subsystem Architecture Matrix

| Subsystem | Current State | Target v4 State | Status |
| :--- | :--- | :--- | :---: |
| **Git & Workspace Root** | ... | ... | `[COMPLETE]` |

---

## 4. What Exists

- <Complete inventory of created files and modules>

---

## 5. What Does NOT Exist Yet

- <List of planned components yet to be built>

---

## 6. Testing & Build Verification Status

- <Test suite results, syntax checks, manifest validations>

---

## 7. Immediate Next Step

- <Single clear next operational task>
```

---

## 5. Standard Template: `docs/DECISIONS.md`

Architectural Decision Records (ADRs) must follow standard ADR format:

```markdown
# Architectural Decision Records (ADR) — RJ Auto Metadata

## Index
- [ADR-001: <Title>](#adr-001-title)
...

---

## ADR-001: <Title>
- **Status**: ACCEPTED | PROPOSED | SUPERSEDED | CONDITIONAL GO | DEFERRED
- **Date**: YYYY-MM-DD
- **Context**: <Problem statement and requirements>
- **Decision**: <What was decided>
- **Consequences**:
  - **Positive**: <Benefits>
  - **Negative / Trade-offs**: <Known limitations>
```

---

## 6. Document Update Checklist (Mandatory per Sub-Phase Commit)

Before creating any git commit:
- [ ] Has `docs/CURRENT_STATE.md` been updated with new file inventory and branch status?
- [ ] Has `docs/HANDOFF.md` been updated with the latest in-flight context and next steps?
- [ ] Has `docs/ROADMAP.md` had its completed Sub-Phase items checked off?
- [ ] Has `docs/agent-logs/YYYY-MM-DD.md` been updated with the new session entry at the top?
- [ ] For release commits, have `CHANGELOG.md` and all version manifests been synchronized?
- [ ] Are all headings, tables, UI files, and commit messages free of native emoji characters?

---

## 7. Standard Template: `CHANGELOG.md`

`CHANGELOG.md` must follow the [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) format and adhere to [Semantic Versioning](https://semver.org/spec/v2.0.0.html):

```markdown
# Changelog — RJ Auto Metadata

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
-

### Changed
-

### Fixed
-

## [X.Y.Z] - YYYY-MM-DD

### Added
- **Feature Name**: Detailed explanation of the new feature, user benefits, and affected components.

### Changed
- **Component Area**: Specific changes made to existing behaviors, styling, or architecture.

### Fixed
- **Bug Title / Scoped Area**: Root cause explanation, how the bug was diagnosed, and exact fix implemented.
```

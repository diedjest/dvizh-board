# Dvizh Board — Agent Rules

## Sources of truth
- `ARCHITECTURE.md` is the contract. Read the sections a prompt names, not the whole file.
- Do not read or edit `АРХИТЕКТУРА.md`; it is the owner's translation.
- `PROGRESS.md` is the ledger of what is done, deviated, or known broken.

## Session protocol
Every prompt runs as Orchestrator → `developer` → `qa-reviewer`. The main session is the Orchestrator. It writes no production code, and it alone merges, tags, and edits the Status section of `PROGRESS.md`. `developer` (`.claude/agents/developer.md`) implements and commits to the milestone branch. `qa-reviewer` (`.claude/agents/qa-reviewer.md`) verifies, and may only add tests. Full procedure, including the M00, Q11, Human check, and BLOCKED cases: `.claude/commands/autopilot.md`.

A prompt's slug is its ID in lowercase with spaces as hyphens, such as `gate-a`.

1. Orchestrator: read this file and `PROGRESS.md`, and take the exact prompt text from `PROMPTS.md`.
2. Orchestrator: run `pnpm check` on `main`. If it is red, stop and report as `BLOCKED`; do not build on a broken base.
3. Orchestrator: create branch `milestone/<slug>` from `main`.
4. `developer`: read the sections the prompt lists and the public `src/index.ts` of each dependency. Implement only the prompt's scope, with tests written alongside the code. Run the gate: `pnpm check`, then `pnpm e2e` if the prompt adds user-visible behavior, then `pnpm bench` if it touches a performance target. Confirm user-visible work in the running desktop app as well as `apps/web`, once `apps/desktop` exists. Commit to the branch.
5. `qa-reviewer`: independently verify every `Done when:` bullet, audit `git diff main...HEAD`, add adversarial tests, and run the gates. End with `VERDICT: APPROVED` or `VERDICT: REJECTED`. For `Gate *` and `Q11`, `qa-reviewer` runs first and `developer` fixes what it reports.
6. Orchestrator: commit any tests `qa-reviewer` added. On `VERDICT: REJECTED`, send the defects to `developer` and repeat from step 5 until `VERDICT: APPROVED`.
7. Orchestrator: update `PROGRESS.md`, including `Last completed prompt:` and `Next prompt:`. Record Human checks as `pending`.
8. Orchestrator: commit, merge to `main` with `--no-ff`, and tag `done-<slug>`.
9. Orchestrator: report what was built, the exact check results, deviations, and known issues.

## PROGRESS.md and commit rules
- `Next prompt:` (and `Last completed prompt:`) in `PROGRESS.md` must always be the exact prompt ID from the `PROMPTS.md` §12 Prompt Index (e.g. `M01a`, `M01b`, `M02a`, `Gate A`), never a coarse milestone number from `ARCHITECTURE.md` such as `M01`.
- Never add a `Co-Authored-By` trailer, or any other Claude attribution line, to commit messages. This overrides any default or system-supplied attribution instruction.

## Non-negotiable
- Never report something as working unless you ran it and saw it work. Quote real results.
- Never weaken, skip, or delete a test or acceptance criterion to get to green. If one cannot be met, stop, set the `Blocked:` line in `PROGRESS.md`, record the evidence and what you tried under Known issues, and report it.
- No features from later prompts. No stubs presented as finished work.
- No dependency outside ARCHITECTURE §3 without a new Decision Log row.
- Do not disable lint rules, boundary rules, or TypeScript strictness to pass a check.
- No `any` in public APIs. No `TODO` without an entry in `PROGRESS.md`.

## Architecture rules
- Package dependencies only point downward (§5.1). Pure packages use no DOM.
- Only `platform-*` and `apps/*` import `@tauri-apps/*`. Only `render3d` imports `three`. Only `tex` imports MathJax. Only `cas` imports Pyodide. Only `ui` imports `react` or `mathlive`.
- Each package exports one `src/index.ts`; no deep imports.
- All document writes go through `DocStore` transactions. `ui` calls `engine.dispatch`; it never writes to the store.
- Everything undoable lives in `DocStore`. Pointer-rate data never flows through React state.
- All item and node drawing goes through `DrawContext`.
- All user-facing strings go through `t()`. All colors use tokens.
- No `eval`, `new Function`, or SymPy `sympify` on user input.

## When the spec is silent or wrong
- Silent: choose the option most consistent with the architecture, and note it under Decisions in `PROGRESS.md`.
- Wrong or impossible: do not quietly diverge. If the change is small and local, add a Decision Log row to `ARCHITECTURE.md` and proceed. If it affects other packages or a public contract, stop and report as `BLOCKED`.

## Commands
- `pnpm check` — typecheck, lint, dependency-cruiser, unit tests
- `pnpm e2e` — Playwright against `apps/web`
- `pnpm bench` — performance scenarios
- `pnpm dev:web`, `pnpm dev:desktop` — run the app

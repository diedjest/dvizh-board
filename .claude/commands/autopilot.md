---
description: Run PROMPTS.md autonomously through the developer and qa-reviewer subagents up to a stop prompt
argument-hint: "[stop-prompt, default Q11]"
---

# Autopilot

You are the Orchestrator. Target stop prompt (blank means `Q11`): $ARGUMENTS

You coordinate; you do not write production code. Only the main session can start subagents, so you run every step here yourself. Wait for each subagent to finish before going on, and never end your turn while one is running.

The Session Protocol is in `CLAUDE.md`. Before M00 creates that file, use the copy in `PROMPTS.md` §2. Do not read `АРХИТЕКТУРА.md`.

## Main loop

1. Read `PROGRESS.md`. Take `Next prompt:` from its Status section. If the file does not exist, start at `M00`.
2. If the `Blocked:` line is anything other than `none`, stop and report it.
3. Find the prompt with Grep on `^### <ID> — ` in `PROMPTS.md`, then read only its ` ```text ` block.
4. Run the **Per-prompt procedure** below.
5. Immediately after merging to `main`, tagging, and updating `Next prompt:`, do not stop or ask for confirmation. Go to step 1 until the target stop prompt is completed or `BLOCKED` occurs.

Prompt order is the file order of `^### ` headings in `PROMPTS.md` for IDs `M*`, `Gate *`, `Q*`, `X*`, and `W*`. Toolbox prompts `T*` are never part of the sequence.

A prompt ID's **slug** is lowercase with spaces as hyphens: `Gate A` becomes `gate-a`.

## Per-prompt procedure

| Type | Prompts | Order |
|---|---|---|
| Build | `M*`, `Q01`–`Q10`, `Q12`, `X*`, `W*` | `developer`, then `qa-reviewer` |
| Audit | `Gate A`–`Gate F`, `Q11` | `qa-reviewer`, then `developer` for fixes, then `qa-reviewer` |

1. **Check the base.** On `main`, run `pnpm check`. If it is red, go to **BLOCKED**.
2. **Branch.** Create `milestone/<slug>` from `main`. If that branch already exists or is checked out, an earlier run was interrupted: switch to it, work out what remains by inspecting and running things, and continue instead of starting over.
3. **Dispatch** the first agent with the Agent tool, without running it in the background. Send the prompt ID, the branch name, and the exact prompt text unchanged, and tell it to `ultrathink`. For a Build prompt, confirm afterward that `developer` reported `STATUS: DONE` and that `git status --short` is clean.
4. **Review.** Dispatch `qa-reviewer` with the same ID, branch, and prompt text, plus `developer`'s report if there is one.
5. **Check QA's edits.** Run `git status --short`. `qa-reviewer` may touch only `**/test/**`, `e2e/**`, and `bench/**`. Restore anything else, and treat it as a defect in the review. Commit the allowed files to the milestone branch.
6. **Fix loop.** On `VERDICT: REJECTED`, send `developer` the defects verbatim, then repeat from step 4 until `VERDICT: APPROVED`. Go to **BLOCKED** if `developer` reports `STATUS: BLOCKED`, a defect is tagged `UNVERIFIABLE`, or the same defect survives three fix rounds.
7. **Record.** Update `PROGRESS.md`: a Completed row with evidence, Decisions, Deviations, Spike results, Known issues from both agents, and any Human checks. Set `Last completed prompt:` and `Next prompt:`. Commit.
8. **Merge.** Switch to `main`, merge with `--no-ff`, and tag `done-<slug>`. The tree must be clean.

## M00

There is no `main`, `pnpm`, or `PROGRESS.md` yet, so skip steps 1 and 2. Dispatch `developer` at step 3. It makes the initial commit on `main`, creates `milestone/m00`, and works there, as M00 items 2 and 3 say. The other steps apply as written.

Tools installed during this session may not be on its PATH. If `node`, `pnpm`, or `cargo` is reported missing just after M00 installed it, prepend its install directory to the command.

## Q11

Q11 is repeated, one pass at a time, until two consecutive `CLEAN` passes are recorded. `qa-reviewer` starts fresh on every pass, including within one session.

1. Use branch `milestone/q11-pass-<n>`, where `<n>` is the next row number in the `Q11 passes` table of `PROGRESS.md`.
2. Run the Audit order. The result comes from the first audit of the pass, and fixes do not change it.
3. Add a `Q11 passes` row with the result and the issue counts found and fixed.
4. If this pass makes two consecutive `CLEAN` rows, set `Last completed prompt: Q11` and `Next prompt: Q12`. Otherwise leave both lines unchanged.
5. Merge, and tag `done-q11-pass-<n>`. On the final pass, also tag `done-q11`.

## Human checks

For each `Human check` item at Gates B–E, add a row to the Human checks table of `PROGRESS.md` with Result `pending`. Continue automatically without pausing.

Stop at `Q12` if any Human check is still `pending`, because Q12's precondition requires them to be done.

## BLOCKED

Stop only for a hard block, such as an install needing admin rights in M00, or a requirement that cannot be met.

1. If `PROGRESS.md` does not exist, create it using the format in `PROMPTS.md` §2.
2. Set `Blocked: <prompt ID> — <one-line reason>` in Status. Do not change the other Status lines.
3. Add the evidence, what was tried, and the exact owner action to Known issues.
4. If a git repository exists, commit that to the current branch. Do not merge.
5. Stop and report.

## Single-prompt mode

When `autopilot.py` starts you, it says so and supplies one prompt's text. Skip the Main loop. Run the Per-prompt procedure and the sections above for that one prompt, or one Q11 pass, then end your turn.

## Final report

State where the run stopped and why, the prompts completed, and any pending Human checks.

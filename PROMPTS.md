# Dvizh Board — Implementation Prompt Chain

A complete, ordered sequence of prompts for an AI coding agent to build Dvizh Board from an empty folder to a polished release, based on `ARCHITECTURE.md`.

---

## 1. How to Run This Chain

**Run the prompts top to bottom, one at a time.** Copy the contents of a prompt's code block into a fresh agent session in the project folder. A fresh session per prompt keeps context small: the agent picks up state from `CLAUDE.md`, `PROGRESS.md`, and the code.

| Part | Prompts | Result |
|---|---|---|
| A. Foundations | M00–M03b, Gate A | Monorepo, data layer, boards saved to disk |
| B. Canvas core | M04a–M10b, Gate B | A complete, fast general whiteboard |
| C. Math core | M11a–M16b, Gate C | Functions, sliders, formulas: **already a useful tutoring board** |
| D. Precision geometry | M17a–M20, Gate D | Snapping, live constructions, step-by-step history |
| E. 3D | M21a–M23b, Gate E | Solids, cross-sections, true-shape flattening |
| F. CAS and output | M24a–M27c, Gate F | CAS, export, instruments, installer. **Phase 1 feature-complete** |
| G. Perfection | Q01–Q12 | Audits, polish, and a repeatable loop to release v1.0 |
| H. Extensions | X01–X09 | The "Next" bonus math features |
| I. Phase 2 | W01–W07 | Web, cloud sync, tablet |

**Or run it automatically.** `python autopilot.py` runs one fresh session per prompt, with no copy-pasting. `/autopilot` does the same inside one session. Both use the `developer` and `qa-reviewer` subagents and stop at Q11 by default.

**Stopping points.** Parts A–G are the requested product. Parts H and I are optional and can wait; run Q11 again after each extension.

**Effort tags.** Prompts tagged `Effort: high` hold the hardest reasoning in the project. Use your highest reasoning setting for them. If a prompt is too large for one session, stop at a clean commit and use **T1 (Resume)**.

**If something goes wrong,** use the toolbox prompts in §13 instead of improvising: T1 resume, T2 fix a red gate, T3 change the architecture, T4 fix a bug, T5 unblock.

### What needs a human

The agent cannot hold a stylus or judge how a pen feels. Gates list a **Human check**: the owner runs the app and writes the result into `PROGRESS.md`. These are the only points where the chain needs you, apart from anything a prompt reports as `BLOCKED`.

### The agent's only spec

`ARCHITECTURE.md` is the contract. `АРХИТЕКТУРА.md` is a translation for the owner, so agents must not read or edit it. If the architecture changes, that translation goes stale until you update it.

---

## 2. Standing Rules (becomes `CLAUDE.md`)

Prompt M00 copies this block into `CLAUDE.md` verbatim. The rules apply to every later prompt, so the prompts do not repeat them.

```markdown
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
```

### `PROGRESS.md` format

```markdown
# Progress

## Status
Last completed prompt: <id>
Next prompt: <id>
Blocked: none

## Completed
| Prompt | Date | Summary | Evidence |

## Decisions
| Prompt | Decision | Reason |

## Deviations from ARCHITECTURE.md
| Prompt | Section | What differs | Why | ADR |

## Spike results
| Spike | Result | Consequence |

## Known issues
| ID | Severity | Description | Found in | Status |

## Human checks
| Gate | Check | Result | Date |

## Q11 passes
| Pass | Date | Result | Found P0/P1/P2/P3 | Fixed P0/P1/P2/P3 |
```

`Blocked:` holds `none` or `<prompt ID> — <reason>`. A Human check's Result is `pending` until the owner fills it in. A Q11 pass's Result is exactly `CLEAN` or `NOT CLEAN`. `autopilot.py` reads all of these, so keep the exact labels.

**Severity scale**, used throughout:

| Level | Meaning |
|---|---|
| P0 | Data loss, crash, security hole, or wrong mathematics shown as correct |
| P1 | A primary feature is broken or a §1.4 target is missed |
| P2 | A feature works but is awkward, inconsistent, or partly wrong in an edge case |
| P3 | Cosmetic or minor |

---

## 3. Part A — Foundations

### M00 — Toolchain and monorepo

```text
Set up the Dvizh Board repository from nothing. The folder holds only ARCHITECTURE.md, PROMPTS.md, autopilot.py, .claude/, and possibly АРХИТЕКТУРА.md, and is not yet a git repository.

Read: ARCHITECTURE.md §0, §3, §4.1, §5, §21.4, and Appendix A. Read PROMPTS.md §2.

1. Prerequisites (§3.3). Check for Node LTS, pnpm via Corepack, Rust via rustup with the MSVC toolchain, Visual Studio Build Tools with C++, and the WebView2 Runtime. Install what is missing. If an install needs the owner (elevation, a GUI installer), stop and give the exact command.
2. git init with branch main. Add .gitignore covering node_modules, dist, target, test output, apps/desktop/public/pyodide, .claude/autopilot.log, and .claude/settings.local.json. Make the initial commit on main with .gitignore, ARCHITECTURE.md, АРХИТЕКТУРА.md (if present), PROMPTS.md, .claude/, and autopilot.py. Then create branch milestone/m00 for all remaining work.
3. Create CLAUDE.md with the exact contents of the "Standing Rules" block in PROMPTS.md §2, and PROGRESS.md using the format below it. From now on follow the Session Protocol.
4. Scaffold the pnpm workspace: every package in the §5.1 contract table as a compiling stub with the Appendix A layout, plus apps/desktop (Tauri 2 + Vite + React) and apps/web (Vite + React). Use latest stable versions of the §3 lines, committing lockfiles. Pin MathLive exactly.
5. tsconfig.base.json: strict and noUncheckedIndexedAccess. Pure packages (§5.1 rule 2) exclude the DOM lib.
6. Tooling: ESLint, Prettier, Vitest, fast-check, Playwright with Chromium and a smoke test on apps/web, and dependency-cruiser encoding every §5.1 rule, including the rule 4 import restrictions.
7. Root scripts: check, e2e, bench (placeholder until M10a), dev:web, dev:desktop. `check` also runs cargo fmt --check, clippy -D warnings, and cargo test.
8. Add .github/workflows/ci.yml running pnpm check. No remote is needed.

Done when:
- pnpm check passes from a clean clone.
- pnpm dev:web and pnpm dev:desktop each show a placeholder window. Confirm both by running them.
- Two temporary violations fail the check: `schema` importing `render`, and `ui` importing `three`. Show the failure output, then remove them.
- A pure package using `document` fails typecheck.
- The initial commit contains .claude/agents/developer.md, .claude/agents/qa-reviewer.md, .claude/commands/autopilot.md, .claude/settings.json, and autopilot.py, and `git check-ignore .claude/autopilot.log` confirms the log is ignored.
```

### M01a — Units

```text
Prompt M01a: implement @dvizh/units.

Read: ARCHITECTURE.md §9.5.

Build LengthUnit, AngleUnit, AreaUnit, VolumeUnit, AnyUnit, Quantity, parseQuantity, convert, formatQuantity. parseQuantity accepts "5 cm", "2.5in", "30°", "π/6 rad", "100 grad", and returns null for garbage.

formatQuantity supports decimal, fraction, π-multiple (3π/4), and simple surd (3√2) display. Exact-looking forms are recognized from a float within a tolerance, so they must only appear when the match is within tolerance. Document this as recognition, not exact arithmetic.

Done when:
- Round-trip conversion holds for all unit pairs (property test).
- Recognition tests cover true matches and near misses: 0.7071 at low precision is not reported as √2/2 unless the tolerance permits it, and π itself formats as π.
- No DOM and no internal dependencies.
```

### M01b — Schema

```text
Prompt M01b: implement @dvizh/schema.

Read: ARCHITECTURE.md §6 (all), §15.3.

Build:
- ID types and generators (ULID with prefix), and BlobHash.
- ColorRef, StrokeStyle, FillStyle, and the default theme tokens in assets/themes (light, dark, chalkboard).
- All records: Board, Page, every Item type, CasCell, and MathNodeBase.
- A Zod schema for each record. For MathNodes, define an exact `def` schema for EVERY kind in the §6.5 catalog, including all 2D, 3D, section, measure, and annotation kinds. The catalog gives inputs in summary, so make each concrete here; this is the contract later prompts build on.
- NodeInput and NodeStyle, record scopes (§6.7).
- Stroke point codec: encode/decode little-endian Float32 triples.
- Migration runner: sequential, operates on raw records.
- Registry-friendly exports so that later packages can extend item and node schemas.

Done when:
- Every record type and every node kind has a valid sample that parses and an invalid sample that fails.
- The stroke codec round-trips, including an empty stroke.
- A test migration upgrades a v0 fixture to v1.
- Types are inferred from or checked against Zod, so the two cannot drift.
```

### M02a — Document store: transactions and undo

```text
Prompt M02a: build the core of @dvizh/store. Effort: high.

Read: ARCHITECTURE.md §7.1, §7.2, §7.4, §6.7, ADR-004, ADR-021.

Build DocStore with get, transact, Tx (put, update, updateProps, remove), subscribe, subscribeRecord, undo, redo, canUndo, canRedo, loadSnapshot, getSnapshot. Records are immutable. Emit Ops per §7.2, one level of field granularity inside props, def, and style.

Follow all rules in §7.2. In particular: undo and redo emit new forward ops, the log never rewinds, history stores inverse ops, and only user-origin transactions enter the undo stack. `view`-origin writes persist but are never undoable (ADR-021).

Done when these property tests pass with fast-check over random transaction sequences:
- undo after any sequence restores deep-equal state, and redo restores it again.
- replaying the emitted ops over the starting snapshot equals live state.
- view-origin writes never appear in undo history, and undoing around them does not revert them.
- A transaction that throws leaves no partial state.
- Subscribers see one batch per transaction.
```

### M02b — Document store: interactions, clocks, codec

```text
Prompt M02b: complete @dvizh/store.

Read: ARCHITECTURE.md §7.1, §7.2, §7.3, §15.1.

Add:
- mark, squashToMark, bailToMark, with op coalescing per record+field.
- HLC generator, with a stable actor ID and a monotonic guarantee across clock skew.
- IndexedQueries: itemsByPage, childrenOf, nodesByPage, nodesByHost, kept incrementally.
- MessagePack codec with msgpackr for records and op batches, preserving Uint8Array.
- applyRemote: applies ops, bypasses undo, keeps indexes correct. Phase 2 merge logic is NOT in scope.
- Dev-mode Zod validation of each transaction, off in production.
- A persistence queue that coalesces by (record, field) and emits envelopes with txId, actor, hlc, and ts.
- validateBoard(): reports dangling refs and bad records without throwing, and repairs only what §7.4 calls unambiguous.

Done when:
- A 100-step drag between mark and squash is one undo step and yields coalesced ops.
- bailToMark restores state exactly.
- A transaction touching 10,000 records completes in under 100 ms.
- HLC strings sort correctly under simulated clock regression.
- Codec round-trips a stroke record byte-exact.
- Index results equal a brute-force scan after random sequences (property test).
```

### M03a — Platform ports and Tauri shell

```text
Prompt M03a: implement the desktop storage layer.

Read: ARCHITECTURE.md §15.1, §15.2, §16.1, §16.2, §20, ADR-013, ADR-014.

Build:
- @dvizh/platform: all port interfaces from §16.1, with no implementation.
- Rust: rusqlite (bundled) with the exact §15.1 schema and pragmas, all §16.2 commands, session map with spawn_blocking, typed error enum, and an opaque file-handle allowlist.
- Binary IPC with tauri::ipc::Response and raw request bodies. Decode through one helper that also handles base64 and number arrays, for later Android use.
- @dvizh/platform-tauri implementing the ports.
- Plugins: dialog, window-state, single-instance, log. No generic fs or shell.
- tauri.conf.json with useHttpsScheme, the exact §16.2 CSP, and least-privilege capabilities.

The Rust layer MUST treat all document data as opaque bytes.

Done when:
- cargo tests cover schema creation, append, load order, compaction, blobs, VACUUM INTO, application_id rejection of a foreign file, and error mapping.
- A dev-only smoke path in apps/desktop creates a board, appends ops, reloads, and reads them back byte-exact. Confirm by running it.
- The WebView reports a secure context.
- No Rust code decodes MessagePack.
```

### M03b — Web adapter, persistence, library

```text
Prompt M03b: finish persistence end to end and run Spike S4.

Read: ARCHITECTURE.md §15.2, §16.3, §23.1 (S4), §1.4.

Build:
- @dvizh/platform-web: IndexedDB-backed BoardRepository and BoardSession, plus settings and file ports good enough for E2E.
- PersistenceManager (in engine, as its first real code): 300 ms batching, flush on blur, page switch, and close; load by snapshot then op replay; snapshot at close and past 5,000 ops; backpressure when a write is in flight.
- Migrations and validateBoard run on load. A newer-schema board opens read-only.
- Minimal LibraryScreen: list, create, open, delete, rename.

Spike S4: measure raw IPC with a 50 MB snapshot in both directions. Record the result in PROGRESS.md. If inadequate, implement the chunked fallback from §23.1 and add a Decision Log row.

Done when:
- Create, edit, close, reopen preserves a board on both apps/web and apps/desktop (Playwright for web; run desktop by hand).
- Kill the desktop process during edits in a loop of 20 runs: every board opens, with no more than 500 ms of work lost. Automate this in scripts/.
- Replay equals snapshot state after compaction.
```

### Gate A — Foundations review

```text
Prompt Gate A: review Part A. Do not add features.

Read: ARCHITECTURE.md §5, §6, §7, §15, §16, §21. Read PROGRESS.md.

1. Audit the code against every MUST in those sections. List each violation with file and line.
2. Try to break it: concurrent transactions during a flush, a board with a 100 MB blob, a corrupted snapshot row, a truncated file, an op log with an unknown record type.
3. Fix all P0 and P1 findings, each with a regression test. Record the rest in Known issues.
4. Confirm the public API of schema, store, and platform is one you would want to build on for 40 more prompts. If a contract must change, this is the cheapest moment: change it now and record why.

Done when pnpm check is green, findings are recorded, and PROGRESS.md states whether Part A is sound.
```

---

## 4. Part B — Canvas Core

### M04a — Render core

```text
Prompt M04a: build the rendering foundation.

Read: ARCHITECTURE.md §10.1, §10.2, §10.3 (delivery order only), §10.5, §10.8, ADR-002, ADR-020.

Build:
- @dvizh/draw: DrawContext, PathData, TextRun, ImageRef, GlyphRun, resolved styles, PlaneRenderContext, all pure.
- SnapFeature data type in @dvizh/geom2d, with the minimal Vec2 and Rect it needs.
- @dvizh/render: Camera (world↔screen, zoom about point, range 2%–6400%), the on-demand frame scheduler with the §10.2 phases, the layer manager for L0–L6, Canvas2DBackend, device-pixel-ratio handling and resize, and a StaticLayer interface with a direct culled implementation.

There must be no continuous rAF loop while idle.

Done when:
- Camera round-trips world and screen coordinates (property test).
- A Playwright test proves no frames run while idle.
- Canvases stay crisp at DPR 1, 1.5, and 2.
- Nothing above L1 clears lower layers.
```

### M04b — Backgrounds and themes

```text
Prompt M04b: implement page backgrounds and theme resolution.

Read: ARCHITECTURE.md §6.2, §6.3, §10.7, §10.8.

Build all patterns: blank, grid, graph, dots, isometric, isoDots, lined, polar, hex. Implement spacing, subdivisions, the LOD rule (minor lines fade under 8 px, spacing doubles so the drawn count stays bounded), and light, dark, and chalkboard themes with resolveColor. Default ink stays visible on every theme.

Done when:
- Screenshot tests cover each pattern in each theme at three zoom levels.
- Isometric lines lie at true 30°/90°/150°.
- Line count stays bounded at minimum zoom (assert the count).
- A theme change alters no record.
- Pan at any zoom shows no pattern drift or moiré jump between LOD levels: verify with a zoom-sweep screenshot sequence.
```

### M05a — Engine, input, tools, commands

```text
Prompt M05a: build @dvizh/engine's skeleton.

Read: ARCHITECTURE.md §8, §8.1, §11.1, §11.2, §11.4, Appendix C.

Build:
- BoardEngine facade per §8.1, using null implementations for parts that do not exist yet (graph, snap, cas). Keep these clearly typed and listed in PROGRESS.md.
- SessionStore (Zustand vanilla), saved to board meta on a debounce.
- InputPipeline: EventNormalizer with coalesced and feature-detected predicted samples, PalmRejector, GestureRecognizer.
- ToolState and Tool hierarchical state machines, ToolManager.
- CommandRegistry with `when` guards, and shortcuts from Appendix C.
- Select (no behavior yet) and Hand tools; wheel, Ctrl+wheel, Space-drag, middle-drag, and two-finger pan/zoom; zoom to fit, 100%.
- window.__dvizh in dev builds.

Done when:
- Synthetic pointer sequences test the pipeline without a browser where possible.
- Touch contacts are ignored while a pen is down.
- Esc cancels the active state on every tool.
- Commands run identically from shortcut and from dispatch.
```

### M05b — UI shell and design system

```text
Prompt M05b: build the React application shell and visual language.

Read: ARCHITECTURE.md §8, §14, §11.4.

The architecture sets structure, not appearance, so define the look here. The target is a calm, precise, modern tool: the board dominates, chrome is quiet and compact, and math content is the visual focus. Avoid default-framework styling. Write docs/design.md covering spacing scale, type scale, radius, elevation, chrome color tokens for both themes, icon size, and control sizes (32 px minimum, 44 px in touch mode).

Build:
- EngineProvider, useSession, usePrefs, useUi, built on useSyncExternalStore.
- i18next with an English bundle; all strings through t().
- BoardScreen layout per §14: TopBar, ToolRail with flyouts, ContextBar placeholder, BoardCanvas, resizable RightDock with empty tabs, PageStrip placeholder, StatusBar with zoom and coordinates, CommandPalette, ToastHost.
- LibraryScreen restyled in the new language.

Empty panels must be plain empty states, not fake controls.

Done when:
- BoardCanvas does not re-render during pan and zoom (assert with a render counter).
- All controls are keyboard reachable and labeled.
- Ctrl+K palette finds and runs commands.
- Screenshot tests cover both themes at 1280×800 and 1920×1080.
```

### M06a — Ink pipeline and pen

```text
Prompt M06a: implement the pen. Effort: high.

Read: ARCHITECTURE.md §13.1 (ink processing), §6.4 (StrokeItem), §10.1, §4.3 flow A, §1.4.

Build @dvizh/ink (stroke codec use, smoothing, perfect-freehand wrapped behind our own API, outline to PathData) and the Pen tool: wet layer drawing in the same frame, pressure, width presets, dashed option, mouse velocity-based thinning per preference, splitting strokes at 5,000 points, predicted samples on the wet layer only (never stored), and commit on pointer up with the wet layer cleared in the same frame as L1 updates.

Add ItemDef-free minimal drawing for strokes; the registry arrives in M07a.

Done when:
- Every coalesced sample is stored (test with a synthetic dense stream).
- Predicted samples never reach a record.
- No visible gap or double frame at commit: verify with frame-by-frame capture in Playwright.
- One stroke is one undo step.
- Instrumented input-to-draw time on the wet layer is within one frame on a synthetic stream.
```

### M06b — Highlighter, laser, Spike S1

```text
Prompt M06b: add the remaining ink tools and prepare Spike S1.

Read: ARCHITECTURE.md §13.1, §23.1 (S1), §10.1.

Build Highlighter (multiply blend, constant width, no self-darkening) and Laser (overlay only, 1.5 s fade, never persisted).

Spike S1 needs a real pen, so build the harness and do what can be done without one:
- A dev-only page toggling `desynchronized` on the wet layer, showing input-to-draw timing and logging any flicker at the wet-to-dry handoff.
- Feature flag features.lowLatencyCanvas, default OFF.
- Instructions in docs/spike-s1.md for the owner: what to draw, what to look for, where to record it.

Do not enable the flag on an unmeasured assumption.

Done when:
- A highlighter stroke crossing itself renders one even tone, and overlaps text with multiply blending in a screenshot test.
- Laser leaves no record and no op.
- The harness runs in apps/desktop.
- PROGRESS.md marks S1 as "awaiting owner measurement".
```

### M07a — Items, scene index, shapes

```text
Prompt M07a: build the item system and basic shapes.

Read: ARCHITECTURE.md §6.4 (ShapeItem), §10.6, §10.11, §13.1.

Build the ItemDef registry; move strokes onto it. Build SceneIndex (rbush per page), top-down hit testing with screen-pixel tolerance, and all shape kinds with fill, hatch, stroke, dash: line, arrow, doubleArrow, rect, roundRect, ellipse, triangle, rightTriangle, regularPolygon, polyline. Shape tools with Shift constraints. Each ItemDef exposes snapFeatures for later use.

Done when:
- Each shape has a creation E2E test and a screenshot.
- Hit testing respects z-order, tolerance at all zoom levels, and hollow versus filled shapes.
- SceneIndex query results equal a brute-force scan (property test).
- Rotated shapes hit-test correctly.
```

### M07b — Selection and transforms

```text
Prompt M07b: build selection and direct manipulation.

Read: ARCHITECTURE.md §13.1, §10.6, §7.3, §4.3.

Build click, Shift-click, marquee, and lasso selection, plus selection handles, move, resize (including Shift and multi-select), and rotate on the Select and Lasso tools. Selection persists in the session, not the document. Rotated items keep correct handle behavior. Items have no scale field, so resizing a stroke rewrites its stored `points` and `bounds` as one atomic change, and width stays as styled.

Done when:
- Multi-select drag is exactly one undo step.
- Esc mid-drag restores the exact prior state through bailToMark.
- Resize and rotate are correct on rotated items: test by geometry, not only by screenshot.
- Locked items cannot be moved or deleted but can be unlocked.
```

### M07c — Grouping, z-order, clipboard, color

```text
Prompt M07c: finish object operations.

Read: ARCHITECTURE.md §13.1, §6.2, §14 (ContextBar).

Build group and ungroup, align and distribute, bring forward and send back with fractional indexes, lock, duplicate, and the internal clipboard (cut, copy, paste, msgpack with ID remap). External image paste stores into blobs and creates an image item. Build the ContextBar with InkOptions, ShapeOptions, and ColorPicker: theme-aware palette, custom hex, recent colors, eyedropper.

Math-node clipboard behavior arrives in M18b. Note it in PROGRESS.md.

Done when:
- E2E covers each operation.
- Copy and paste across pages and boards keeps appearance, with all IDs new.
- Pasted groups keep their internal structure.
- Choosing a tokenized color and switching themes changes its rendering, and a custom hex stays constant.
```

### M08 — Erasers

```text
Prompt M08: implement all erasing modes. Effort: high.

Read: ARCHITECTURE.md §13.1, §11.1, §7.2.

Build:
- Stroke eraser: removes whole strokes touched.
- Area eraser: geometric splitting of center-lines against the swept eraser capsule. Produces new stroke records in one transaction, keeps pressure, ink only.
- Object eraser: removes any unlocked item touched.
- Pen eraser end or barrel button switches to the eraser for that stroke.
- Eraser size option and a live preview.

Node deletion is added to the object eraser in M18b.

Done when:
- Erasing across a stroke's middle yields two strokes, and one undo restores the original exactly.
- Property test: no remaining stroke point lies inside the swept eraser path.
- Fragments of fewer than two points are dropped.
- Fast erasing over 1,000 strokes stays responsive (assert a time budget).
- Hidden and locked items are unaffected.
```

### M09 — Text, pages, frames

```text
Prompt M09: complete core board content and page management.

Read: ARCHITECTURE.md §6.3, §6.4 (TextItem, FrameItem), §10.1 (L6), §13.1, §14, §15.2.

Build:
- Text items with a DOM overlay editor and bundled fonts for the four families. Editor output aligns with canvas output to within 1 px. Inline math and live values come later (M16b); display `$...$` literally for now.
- Pages: add, duplicate, delete, reorder, PageStrip with thumbnails, session camera per page.
- BackgroundPicker with pattern, spacing, theme.
- Frames: create, title, resize, zoom to frame.
- Board thumbnail on close and idle, shown in the library. Library search and grid view.

Done when:
- A multi-page board persists all attributes across restart.
- Undoing an action on another page switches to it first.
- No visible shift occurs between editing and displaying text (screenshot comparison).
- All fonts load offline.
```

### M10a — Fixtures and benchmarks

```text
Prompt M10a: build the measurement system before optimizing.

Read: ARCHITECTURE.md §1.4, §21.1, §21.3.

Build bench/generate.ts producing the §21.3 fixtures, using placeholders for math fixtures until those features exist, and record which ones. Build pnpm bench: runs scenarios in Playwright Chromium, reports frame times (p50, p95, max), compares with bench/baseline.json, and fails on regression over 15% or on a missed §1.4 target. Add WebKit to Playwright as a non-blocking job.

Measure the current direct renderer and record the honest numbers.

Done when:
- pnpm bench runs repeatably, with variance under 10% across three runs.
- Current failures against §1.4 are listed in PROGRESS.md as the M10b target.
```

### M10b — Tile cache and hot items

```text
Prompt M10b: make the canvas scale. Effort: high.

Read: ARCHITECTURE.md §10.2, §10.3, §10.4, §1.4.

Implement the tiled StaticLayer behind the existing interface, per §10.3: world-aligned 512 device-pixel tiles, power-of-two levels, nearest-level stretching, 4 ms raster budget, 256 MB LRU, and before-and-after bounds invalidation. Implement hot-item promotion, including the transitive z-order rule in §10.4.

Done when:
- 10,000-stroke pan and zoom hold 60 fps in pnpm bench.
- Tiled output is pixel-equal, within a small threshold, to direct drawing across a screenshot matrix.
- Moving an item beneath others stays correctly layered at every frame and after cooling.
- Memory stays under the cap in a long pan session.
- Idle CPU stays near zero after tiles finish.
```

### Gate B — Whiteboard review

```text
Prompt Gate B: review Part B as a real user would. Do not add features.

Read: ARCHITECTURE.md §1.4, §10, §11, §13.1, §21.

1. Audit against every MUST in those sections.
2. Run a full manual pass in apps/desktop through every tool, using screenshots: draw, shape, select, erase, text, pages, theme switch, undo everything, close, reopen.
3. Fix all P0 and P1 findings with regression tests.
4. Record P2 and P3.

Human check, for the owner, recorded in PROGRESS.md:
- Run the S1 harness with a real pen, following docs/spike-s1.md. Does the low-latency flag help without flicker?
- Does writing feel direct? Is palm rejection reliable?

Done when pnpm check, pnpm e2e, and pnpm bench are green, and PROGRESS.md marks the human checks as pending or done.
```

---

## 5. Part C — Math Core

### M11a — Expression parser

```text
Prompt M11a: build the parser and printers of @dvizh/expr. Effort: high.

Read: ARCHITECTURE.md §9.1 (AST, Pipeline, Parsing rules, Built-ins, Name resolution), ADR-009.

Build the Expr AST, a LaTeX lexer and an ASCII lexer emitting the same tokens, one Pratt parser, printLatex, printAscii, resolve(scope) with UnresolvedSymbol diagnostics, and structured parse errors carrying source positions.

Every row of the Parsing Rules table is normative and needs its own test. Also cover `\frac`, `\sqrt[n]`, `\sum`, `\prod`, nested absolute values such as `|x|y|` and `||x||`, `\left( \right)`, and what MathLive actually emits: capture real output samples for the fixtures when MathLive is available in the workspace.

Done when:
- parse(print(ast)) is structurally equal to ast (property test with random ASTs).
- printLatex is stable after one round trip.
- Random garbage never throws an uncaught error and never hangs: fuzz with fast-check.
- 2^3^4 is right-associative, -x^2 is -(x^2), and implicit multiplication binds as the table states.
```

### M11b — Compilation and interval arithmetic

```text
Prompt M11b: build float and interval compilation. Effort: high.

Read: ARCHITECTURE.md §9.1 (Compilation), ADR-010.

Build compile() producing CompiledFn: closure trees for float and interval evaluation, env slots, constant folding, canonical AST hash. Parameters are env slots so slider changes never recompile. Implement every built-in.

Interval evaluation tracks definedness: defined, undefined, or partial. Handle division through zero, even and odd powers, periodic functions across extrema, sqrt and log domain edges, abs, floor and other jump functions, and piecewise.

Done when:
- Soundness property: for random expressions, intervals, and x in I, f(x) lies in fI(I). This test MUST run many cases and stay in the default suite.
- Float evaluation does not allocate per call: verify with a heap-delta benchmark.
- Float evaluation agrees with a reference for all built-ins.
- `1/x` over [-1, 1] reports partial definedness with an unbounded range, and sin over a full period gives [-1, 1].
- No eval or new Function appears anywhere.
```

### M11c — Light symbolics and numerics

```text
Prompt M11c: finish @dvizh/expr.

Read: ARCHITECTURE.md §9.1 (Light symbolics, Numerics).

Build differentiate with an optional rule trace, simplifyBasic, substitute, freeSymbols, renameSymbol, and the numerics brentRoot, bisectAll, adaptive Simpson quadrature, numericDerivative, goldenMinimize.

Done when:
- Symbolic derivatives match numeric derivatives at random points (property test).
- simplifyBasic preserves value at random points.
- bisectAll finds all sign-change roots of test functions, including close roots, and reports tangent roots through extrema detection where stated.
- Quadrature meets a stated tolerance on smooth and mildly singular integrands.
- renameSymbol cannot capture variables.
```

### M12a — 2D kernel: primitives and closed-form intersections

```text
Prompt M12a: build the first half of @dvizh/geom2d.

Read: ARCHITECTURE.md §9.4.

Build Vec2, Line2, Ray2, Segment2, Circle, Arc, Polygon, Mat3, tolerance helpers, and closed-form intersections among lines, rays, segments, circles, and arcs, returned in the deterministic order of §9.2. Add closest-point projection returning the parameter t, plus distance, signed angle, polygon area and perimeter, and arc length.

Done when:
- Every pair in the matrix is tested, including parallel, coincident, tangent, endpoint-touching, and near-degenerate cases.
- Near-tangency gives one root by relative tolerance.
- Results hold at coordinates around 1e-3 and 1e6.
- Property: returned intersection points lie on both objects within tolerance.
- Floats are never compared with ===.
```

### M12b — 2D kernel: conics, curves, tangents

```text
Prompt M12b: finish @dvizh/geom2d. Effort: high.

Read: ARCHITECTURE.md §9.4.

Build Ellipse and Conic (homogeneous matrix, classification), conic intersections, function-curve intersections through an explicit search range and a compiled-function callback (the kernel stays free of @dvizh/expr), and tangents: point–circle, circle–circle external and internal, point–conic, function at x. Add triangle centers.

Done when:
- All matrix cells of §9.4 are covered.
- Tangent lines touch their curve at exactly one point within tolerance.
- Function-curve roots are ordered by x and stable.
- Classification handles circle, ellipse, parabola, hyperbola, and degenerate pairs of lines.
- A point inside a circle gives no tangent and no crash, and a point on the circle gives exactly one.
```

### M13a — Math Graph core

```text
Prompt M13a: build the reactive engine of @dvizh/graph. Effort: high.

Read: ARCHITECTURE.md §9.2 (Values, registry, Evaluation algorithm), ADR-005, ADR-019.

Build the Value types, NodeKindDef registry, MathGraph, incremental dep edges, dirty propagation, topological evaluation with value-equality pruning, GraphChange events, the expression parse/compile cache, and the name scope per page. Implement only `param` and `expr` kinds to prove it, and replace the null graph in BoardEngine.

Undefined is a normal state, and local cycles are rejected with an error while merged cycles become undef('cycle') across the strongly connected component.

Done when:
- On random DAGs and random edit sequences, incremental evaluation equals a full rebuild (property test).
- Evaluation order independence: the same document loaded in different record orders gives equal values.
- Work is proportional to affected nodes: assert evaluated-node counts.
- An expression referring to a missing name is undef, and defining the name later resolves it.
```

### M13b — 2D node kinds

```text
Prompt M13b: implement all 2D construction kinds.

Read: ARCHITECTURE.md §6.5 (Points, Triangle centers, Lines, Curves, Polygons, Transforms, Measures rows), §9.2 (registry), §10.9.

Implement evaluate, dependencies, hitDistance, features, and describe for every kind in those catalog rows. Implement draw for each through DrawContext. Plane hosting arrives in M14c, so test draw with a stub PlaneRenderContext.

Function curves as inputs (pt.onObject on a curve, intersection with a curve) arrive with fn kinds in M14b; make the code ready for them and note it in PROGRESS.md.

Done when:
- Each kind has unit tests, including its undefined conditions.
- Invariant tests: dragging free points preserves midpoint equidistance, perpendicularity, parallelism, and point-on-circle distance.
- Kind code is added only through the registry; graph core is unchanged.
```

### M13c — Continuity, rename, deletion

```text
Prompt M13c: handle the hard dynamic-geometry behaviors. Effort: high.

Read: ARCHITECTURE.md §9.2 (Root selection and continuity), §7.4, §1.4.

Build:
- ContinuityTracker: during a drag, roots stay with the nearest previous solution, and on commit rootIndex is rewritten to match. The same applies to ln.tangent.branch.
- Rename: rewrites dependents through renameSymbol and printLatex in one transaction.
- Dependent queries and the cascade-delete command from §7.4.

Done when:
- A point at a line–circle intersection does not jump as the line sweeps through the sort boundary.
- Undo after such a drag restores the original.
- Reload gives the same root as at commit.
- Renaming `a` to `b` updates all expressions and leaves unrelated symbols intact.
- Dragging a free point with 500 dependents evaluates in under 8 ms.
```

### M14a — Plot samplers

```text
Prompt M14a: build @dvizh/plot's samplers. Effort: high.

Read: ARCHITECTURE.md §9.3.

Implement explicit (both axes), parametric, polar, implicit (quadtree with interval pruning, marching squares, segment linking), inequality (mask plus boundary, dashed for strict), and sequence samplers. Support the log axis transform and per-job budgets on depth, cells, and time. Results use view-center-relative Float32Array polylines and are golden tested.

Done when these golden cases pass:
- tan x has no vertical joins.
- sin(x)/x shows a hole at 0.
- x²+y²=1 is one closed polyline.
- 1/x breaks at 0, and sin(1/x) near 0 stays bounded in time.
- y>x² shades correctly, and strict inequalities have dashed boundaries.
- floor(x) has clean jumps.
- x²+y²=0 yields a point or nothing, without hanging.
- All flatness stays within 0.25 px.
- Sampling a typical explicit curve at 1920 px takes under 5 ms in Node.
```

### M14b — Plot workers and function nodes

```text
Prompt M14b: connect plotting to the graph.

Read: ARCHITECTURE.md §9.3, §6.5 (Functions row), §4.2, §4.3 flow B.

Build the plot worker entry, a two-worker pool via WorkerPort and typed Comlink wrappers, per-worker compile cache by AST hash, and PlotScheduler in engine with the §9.3 rules. Implement fn.explicit, fn.parametric, fn.polar, fn.implicit, fn.inequality, fn.sequence, and fn.derivative. Enable pt.onObject and intersections on function curves from M13b.

Done when:
- A flood of updates leaves at most one in-flight job per node, with stale results dropped.
- Polylines transfer without a copy.
- A worker crash is detected, the worker respawned, and plots recover.
- fn.derivative updates with its source.
- No plot work runs on the main thread (assert in a test).
```

### M14c — Planes

```text
Prompt M14c: build coordinate planes.

Read: ARCHITECTURE.md §6.4 (PlaneItem, coordinate mapping), §10.9, §11.5, §13.2, ADR-006.

Build the PlaneItem ItemDef, PlaneTransform (the only conversion path), axes with nice-number ticks and collision-free labels, tick formats including π multiples, grid modes and LOD, log scale, equal aspect, frame and clip, draw order per §10.9, hot-item integration while sampling, enter and exit focus, wheel zoom about the cursor, and pan writing `view` with origin 'view'. Add the unbounded default plane, created in the action's transaction at the top z-order.

Done when:
- Round-trip transforms hold (property test).
- Y points up in math space and is tested by point placement.
- Labels never overlap at any zoom in a screenshot sweep.
- Line widths stay constant in pixels across zoom.
- Ctrl+Z never undoes plane pan or zoom.
- Slider latency for 5 explicit curves is within 33 ms and for 1 implicit curve within 100 ms in pnpm bench.
```

### M15a — Algebra panel

```text
Prompt M15a: build the main math interface.

Read: ARCHITECTURE.md §13.2, §14, §9.1.

Build the MathField wrapper (the only use of <math-field>), AlgebraPanel, ExpressionRow, and the input classifier covering every row in the §13.2 table. Add per-row color and visibility, reordering, deletion through the cascade command, selection linking between canvas and row, re-plot on each valid keystroke, and inline errors that keep the last valid plot. Show the parsed interpretation so ambiguous input is visible.

Commands go through engine.dispatch; ui does not write to the store.

Done when:
- Each row of the input table creates the right node in an E2E test.
- Invalid input preserves the last plot and shows an error without stealing focus.
- Clicking a curve selects its row, and vice versa.
- Editing does not lose the caret on re-render.
```

### M15b — Sliders and presets

```text
Prompt M15b: build sliders and the preset library.

Read: ARCHITECTURE.md §13.2, §6.5 (param), Appendix B.

Build ParamSlider with slider inference ("Add slider: a", default value 1, range [-10, 10], step 0.1), editable range and step, animation in loop and bounce modes with speed, and the PresetPicker with every Appendix B category as JSON in assets.

Slider drag is one undo step. Running an animation does not create undo entries or unbounded op growth; decide how animated values persist and record the decision.

Done when:
- An unresolved name offers one-click slider creation.
- Animation loops at a steady rate and stops cleanly.
- Every preset parses, plots, and has working sliders (data-driven test).
- A ten-minute animation adds no log entries beyond your recorded rule.
```

### M15c — Curve analysis

```text
Prompt M15c: add analysis on selected curves.

Read: ARCHITECTURE.md §13.2 (Analysis, Coordinate planes), §6.5 (fn.integralArea).

Build trace, root/extrema/intercept/intersection markers, tangent at point, derivative overlay, fn.integralArea (shaded area with its value), and a table of values. Markers update live with sliders.

Done when:
- Marker positions match known answers for test functions.
- Tangent at a dragged point stays tangent.
- Integral area agrees with exact values to tolerance.
- Trace handles domain gaps without leaping across them.
```

### M16a — TeX worker and formula items

```text
Prompt M16a: run Spike S3, then build formula rendering.

Read: ARCHITECTURE.md §9.8, §23.1 (S3), §6.4 (FormulaItem), ADR-012.

Spike S3 first: does MathJax 4 run in a worker with the lite adaptor, local fonts, and fontCache none, offline? Record the result. Apply the §23.1 fallback if it fails.

Build @dvizh/tex to the §9.8 requirements: promise API only, SVG output forced explicitly, dynamic fonts loaded and bundled, mhchem off, links and HTML disabled, a length limit, typesetting timeout, and a cache by hash. Flatten output to GlyphRun including rects and fallback text. Add the FormulaItem ItemDef, with Canvas2DBackend drawing through cached Path2D.

Done when:
- Formulas render crisply at 6400% in a screenshot test.
- A theme switch recolors with no re-typeset (assert the worker call count).
- A broad LaTeX corpus typesets without errors: fractions, roots, matrices, cases, integrals, sums, Greek.
- It works with networking disabled.
- An invalid formula displays a readable error, not a crash.
```

### M16b — Formula editing and live text

```text
Prompt M16b: finish math content on the board.

Read: ARCHITECTURE.md §13.5 (live text values), §6.4 (TextItem, FormulaItem), §10.1 (L6), §17.

Build FormulaEditorPopover, the bidirectional link between a formula item and a function node, inline `$...$` math within text items, live `{{expr}}` values updating with the graph, and clipboard paste of `$...$` text as a formula.

Done when:
- Editing a linked formula changes the plot and vice versa, with one undo step per edit.
- Text mixes prose and math on one baseline with correct wrapping.
- {{f(2)}} updates during a slider drag, and an undefined value shows a clear placeholder.
- Deleting a linked node leaves the formula as static content.
```

### Gate C — Math review

```text
Prompt Gate C: audit the math core adversarially. Do not add features.

Read: ARCHITECTURE.md §9.1–9.5, §13.2, §21.2, §23.2.

Wrong mathematics shown as correct is a P0 here. Do not trust the existing tests: write new adversarial cases.

1. Parser: every ambiguity you can construct. Compare with what a mathematician would read.
2. Plotting: asymptotes, fast oscillation, huge and tiny scales, narrow spikes, domain edges, cusps, and zoomed-in views at 1e-6 and 1e6.
3. Interval and numeric stability, including overflow and precision loss at deep zoom.
4. Slider-driven scenarios from §1.3, run end to end as a tutor would.

Fix all P0 and P1 with regression tests. Record the rest.

Human check, for the owner: teach a short function-transformation lesson using sliders and pen annotations. Record what felt slow or awkward in PROGRESS.md.

Done when pnpm check, pnpm e2e, and pnpm bench are green.
```

---

## 6. Part D — Precision Geometry

### M17a — Snap candidates

```text
Prompt M17a: build the first half of @dvizh/snap. Effort: high.

Read: ARCHITECTURE.md §12.1, §12.2, §12.4, §5.1 rule 7, ADR-008.

Build SnapQuery, SnapResult, SnapBinding, the per-plane feature index keyed on graph version, and all candidate classes in §12.2: lazy intersections limited to objects passing through the tolerance box, tangent and perpendicular with an anchor, function feature points (roots, extrema, inflections, y-intercept), and shape features through the injected itemFeatures callback.

Done when:
- Each class is unit-tested on hand-built scenes.
- Intersection work scales with objects near the cursor, not with n² (assert counts).
- Excluded nodes never appear.
- Shape features bind only as shapePoint.
```

### M17b — Snap scoring and bindings

```text
Prompt M17b: finish the snap engine.

Read: ARCHITECTURE.md §12.1, §12.3, §4.3 flow C.

Build the §12.3 algorithm: per-pointer tolerance, scoring, hysteresis, angle lock, grid fallback, Alt to disable, and SnapToggles in the StatusBar. Build materializeBinding, reusing an existing equivalent node instead of duplicating it. Build overlay glyphs, guides, and the SnapLabel.

Done when:
- Snap query at 1,000 nodes takes under 2 ms in pnpm bench.
- No flicker occurs between two nearby candidates (scripted cursor path).
- Each binding materializes into the correct node, and repeated midpoint snaps reuse one node.
- Alt disables snapping for that gesture only.
```

### M18a — Construction tools: basics

```text
Prompt M18a: build the core construction tools.

Read: ARCHITECTURE.md §11.3 (Construct), §13.3, §4.3 flow C.

Build Point, Segment, Ray, Line, Midpoint, Intersect, Circle (center-point, center-radius, three points), Arc, Polygon. Each tool uses SnapEngine and materializeBinding, with live previews on the overlay. Build a toolbar group for them. Automatic node names follow school conventions: capitals for points, lowercase for lines.

Done when:
- Each tool has an E2E test.
- A segment drawn between two snapped points depends on those points.
- One construction action is one undo step, including any created points and default plane.
- Esc during construction leaves nothing behind.
```

### M18b — Construction tools: relations and behavior

```text
Prompt M18b: finish construction. Effort: high.

Read: ARCHITECTURE.md §11.3, §13.3, §13.1, §7.4, §12.4.

Build Parallel, Perpendicular, Perpendicular bisector, Angle bisector, Tangent, Regular polygon, Reflect, Rotate, Translate, Dilate.

Build behavior:
- Drag semantics per §13.3: only free objects move directly, dragging a dependent line moves its free parents, and other objects show a brief locked indicator.
- Precision toggle on Shapes tools, and Convert to construction.
- Object eraser and Delete work on nodes through the cascade rule.
- Clipboard for math nodes, copying dependencies.

Done when:
- E2E: construct a perpendicular bisector with tools, drag a parent, and the relationship holds.
- Pasting a construction into another page yields a working independent copy.
- Deleting a point with dependents confirms and undoes atomically.
- Dragging a segment moves both free ends with no distortion.
```

### M19a — Dynamic input and properties

```text
Prompt M19a: make exact values easy to enter.

Read: ARCHITECTURE.md §11.6, §9.5, §13.3, §14 (PropertiesPanel).

Build DynamicInputHud: length and angle display, typing focus, Tab between fields, lock on Enter, Esc to clear, units, expressions. Inputs create pt.polarFrom and live dependencies as §11.6 describes. Build PropertiesPanel with NodeInput editing for the selected node or item, and plane measurement unit settings in UnitPicker.

Done when:
- Typing 5 cm and 30° produces geometry correct to tolerance, under each plane's unit scale.
- `2a+1` stays live with slider a.
- A bad value shows inline and does not change the object.
- Keyboard-only construction of a segment is possible.
```

### M19b — Measurement and annotation

```text
Prompt M19b: add measures and teaching marks.

Read: ARCHITECTURE.md §6.5 (Annotations row), §13.3, §11.3 (Measure).

Build the Distance, Angle, Area, Dimension tools, and the Annotations kinds: ann.angleMark, ann.rightAngle, ann.dimension, ann.equalTick, ann.parallelMark. Add deg/rad/π formatting and guided Triangle from sides commands for SSS, SAS, ASA, including a clear message when no triangle exists.

Done when:
- Measures update live and match known values.
- The angle mark always sits on the chosen angle, including reflex cases, through a drag.
- SSS with sides 3, 4, 5 gives a right angle within tolerance, and 1, 1, 3 reports impossibility.
- A right-angle mark appears only where stated, not inferred.
```

### M20 — Construction history

```text
Prompt M20: build step-by-step construction replay.

Read: ARCHITECTURE.md §13.5 (Construction history), §6.5 (order), §9.2 (describe).

Complete describe() for all 2D kinds, using i18n. Build HistoryPanel with numbered rows, replay scrubber through session.replayStep, play and step controls with new-object highlighting, reorder limited to dependency-preserving moves, and protocol export as text.

Done when:
- Replay shows the exact construction prefix at each step.
- Replay changes no record: assert the op count stays constant.
- Nodes never display before their dependencies.
- An invalid reorder is refused with a reason.
- Editing during replay is prevented or exits replay cleanly: choose one and record it.
```

### Gate D — Geometry review

```text
Prompt Gate D: audit precision geometry as a demanding teacher would. Do not add features.

Read: ARCHITECTURE.md §9.2, §9.4, §12, §13.3, §21.2.

1. Build real theorems with the tools: medians meet at the centroid, Euler line, nine-point circle, Thales, inscribed angle. Drag everything and confirm the relationships hold, including through degenerate positions and back.
2. Attack root-switching and undefined states: objects disappear and return with identity intact.
3. Test snapping in dense scenes.
4. Save, reopen, and confirm identical geometry.

Fix all P0 and P1 with regression tests. Record the rest.

Human check, for the owner: construct and present one proof with the pen and mouse. Note where snapping guessed wrong.

Done when pnpm check, pnpm e2e, and pnpm bench are green.
```

---

## 7. Part E — 3D

### M21a — 3D kernel: solids

```text
Prompt M21a: build the first part of @dvizh/geom3d.

Read: ARCHITECTURE.md §9.6.

Build Vec3, Mat4, planes, all Solid types and factories for cube, box, prism, pyramid, tetrahedron, octahedron, dodecahedron, icosahedron, sphere, cylinder, cone, frustum. Build edge and face adjacency, tessellate with LOD, volume, surfaceArea, dihedralAngle, and ray casting against features.

Done when:
- Euler's formula holds for all polyhedra.
- Volumes and areas match closed forms.
- Face winding is outward on every polyhedron (test by normals).
- Tessellated volume converges to the analytic value.
```

### M21b — 3D kernel: sections

```text
Prompt M21b: build exact cross-sections. Effort: high.

Read: ARCHITECTURE.md §9.6 (SectionResult, table, required test cases), ADR-018.

Build SectionResult for all solids: convex polyhedron with vertex classification and face walking; sphere; cylinder, cone, frustum by plane–quadric intersection clipped against caps, as boundaries of conic arcs and chords. Build classification, sectionArea, clipPolyhedron, and flattenToPlane.

Done when:
- All required cases in §9.6 pass: cube sections giving triangle, quadrilateral, pentagon, and hexagon; through a vertex and through an edge; the tetrahedron square; each conic from a cone; a plane tangent to a sphere; and a plane missing the solid.
- Property: section vertices lie on both plane and solid surface.
- Polygon vertices are ordered, and the polygon is convex and non-self-intersecting.
- Section areas agree with Monte Carlo estimates on random planes.
- Planes within tolerance of a face, edge, or vertex give stable results with no slivers.
```

### M21c — 3D kernel: line art and nets

```text
Prompt M21c: finish @dvizh/geom3d.

Read: ARCHITECTURE.md §9.6 (Line-art projection), §13.5 (nets).

Build orthographic, perspective, and cabinet projections, projectLineArt per §9.6, and unfoldNet.

Done when:
- A cube at a generic angle shows 9 visible and 3 hidden edges.
- Hidden edges are correct on all polyhedra at random views, verified against a depth-based reference in tests.
- Cone and cylinder silhouettes are tangent to base ellipses, and back arcs are marked hidden.
- Each net's face count and edge lengths match, and faces do not overlap for the Platonic solids.
```

### M22a — Scene3D and diagram mode

```text
Prompt M22a: bring 3D into the board.

Read: ARCHITECTURE.md §6.4 (Scene3DItem), §6.5 (Solids, 3D points rows), §10.10, §13.4, ADR-016.

Build all Solids kinds and the p3.* kinds, with dimensions as NodeInputs so they accept sliders. Build the Scene3D ItemDef, diagram-mode rendering through DrawContext, axes and floor grid, arcball orbit writing camera with origin 'view', snap views, projection choices, solid placement tool, and Scene3DPanel with its solid list.

Done when:
- A cube's side bound to a slider resizes live.
- Hidden edges appear dashed in screenshots of each projection.
- Orbit runs at 60 fps.
- Ctrl+Z ignores orbit, and the camera restores on reopen.
```

### M22b — Shaded 3D

```text
Prompt M22b: add shaded rendering. Effort: high.

Read: ARCHITECTURE.md §10.10, §5.1 rule 7, §4.2.

Build @dvizh/render3d: one shared WebGL renderer, active scene on L4, snapshot bitmaps for inactive scenes via SceneSnapshotProvider injected by engine, the cache by sceneVersion, cameraHash, and pixelSize, flat and smooth shading, analytic edges, sprite labels, and context-loss recovery.

Done when:
- Eight scenes on one page use exactly one WebGL context (assert it).
- Activating and leaving a scene shows no visual jump.
- Forced context loss recovers without user action.
- Inactive scenes cost no GPU time per frame.
```

### M23a — Cutting planes

```text
Prompt M23a: build cutting-plane definition.

Read: ARCHITECTURE.md §13.4, §6.5 (3D lines/planes, Sections rows).

Build 3D snap by projecting analytic features into §12 scoring, ratio points on edges, l3.through, all pl.* kinds, sec.solidPlane, and the Cutting plane tool for all five definition modes in §13.4, including the normal-drag gizmo and slider-bound offset.

Done when:
- The three-point workflow works by snapping to vertices, midpoints, and edge ratios.
- A plane equation typed by the user gives the same section as equivalent points.
- Moving a defining point updates the section live.
- Collinear defining points produce a clear undefined state, not a crash.
```

### M23b — Section display and flattening

```text
Prompt M23b: finish cross-sections.

Read: ARCHITECTURE.md §13.4, §6.5 (3D measures), ADR-018.

Build section highlight in both render modes, classification labels, exact area and side lengths, slice view (hide one half, with the analytic section as the cap), sec.flatten and Flatten to board creating a live-linked Plane, and all m3.* measures.

Done when:
- A hexagonal section of a cube through three midpoints of skew edges has the correct area and is labeled a regular hexagon.
- The flattened shape stays linked as a slider moves the plane, and keeps true shape and size.
- The slice cap matches the section with no visible gap.
- Diagram mode shows hidden section edges dashed.
```

### Gate E — 3D review

```text
Prompt Gate E: audit the 3D system. Do not add features.

Read: ARCHITECTURE.md §9.6, §10.10, §13.4, §21.2.

1. Solve real stereometry problems end to end: section of a pyramid through three given points, a section by a plane parallel to a face, an inscribed sphere.
2. Attack degeneracy: planes through edges and vertices, tangent planes, very thin solids, tiny and huge scales.
3. Check that shaded and diagram modes agree with one another and with the analytic values.
4. Save, reopen, and export the scene as images.

Fix all P0 and P1 with regression tests. Record the rest.

Human check, for the owner: work one school stereometry problem. Does the diagram match how you would draw it on a board?

Done when pnpm check, pnpm e2e, and pnpm bench are green.
```

---

## 8. Part F — CAS and Output

### M24a — CAS engine

```text
Prompt M24a: run Spike S2, then build the CAS engine. Effort: high.

Read: ARCHITECTURE.md §9.7, §20, §23.1 (S2), ADR-011.

Spike S2 first: does Pyodide run in a worker under the §16.2 CSP with only wasm-unsafe-eval? Record the result. If not, scope a CSP to the worker as §23.1 says. Do NOT loosen the main page's CSP.

Build:
- scripts/ vendoring an exact pinned Pyodide with SymPy and mpmath into apps/desktop/public/pyodide. Everything loads locally, without micropip.
- The CAS worker, CasProvider implementation, status, preload, and exec.
- dvizh_cas.py: AST JSON to SymPy through an allowlist, and SymPy back to AST JSON plus latex. sympify and eval on user input are forbidden.
- All CasOps, with timeout, terminate, and respawn.

Done when:
- One test per CasOp checks a correct result.
- A deliberately non-terminating input ends at the timeout, and the next request succeeds.
- An expression crafted to resemble Python code is treated as math, and a test proves no code runs.
- The UI stays responsive through loading and computing.
- It works with networking disabled.
- First result time is measured and recorded against the §1.4 target.
```

### M24b — CAS panel and steps

```text
Prompt M24b: build the CAS interface.

Read: ARCHITECTURE.md §9.7 (Steps table), §6.6, §13.5, §14, §4.3 flow D.

Build CasPanel with cells as records, the loading state, op selection, assumptions, results rendered as formulas, Insert as formula, Plot as function, and errors with their codes. Build steps per the §9.7 table: integral_steps conversion, the expr rule trace, and a small tracer for linear and quadratic equations. Elsewhere, state plainly that steps are unavailable.

Done when:
- Results insert on the board and plot correctly.
- Cells persist, and reopen without rerunning.
- Steps for sample integrals, derivatives, and equations are mathematically valid: test that each step's result equals the next.
- Cancel works during a long computation.
```

### M25a — Vector and image export

```text
Prompt M25a: build export.

Read: ARCHITECTURE.md §17, §10.5, §15.2.

Build SvgBackend behind DrawContext, then in @dvizh/io the PNG (page, frame, selection, scale, transparency), SVG, and `.dvizh` export via VACUUM INTO and import with validation and ID conflict handling. Build ExportMenu. Shaded 3D exports as a high-resolution bitmap; diagram 3D exports as vectors. Formulas export as paths.

Done when:
- PNG and SVG of the mixed fixture match the screen in screenshot comparison.
- SVG output has no scripts and contains vector paths for formulas and diagram scenes.
- Exporting an open board gives a valid file that imports intact.
- A malformed .dvizh is rejected with a clear message and no partial board.
```

### M25b — PDF and import

```text
Prompt M25b: finish input and output.

Read: ARCHITECTURE.md §17, §20, ADR-012.

Build PDF export (SvgBackend, svg2pdf.js, jsPDF) for all pages or frames with embedded fonts. Build image import (PNG, JPEG, WebP, by decode, hash, and blobs) and PDF import through pdf.js at 2× into locked image items on new pages. SVG imports are rasterized per §20.

Done when:
- A multi-page PDF opens correctly in a standard viewer, with vector content.
- A worksheet PDF imports with readable pages, and can be annotated with the pen.
- Duplicate images are stored once.
- An oversized or corrupt file fails with a clear message.
```

### M26a — Virtual instruments

```text
Prompt M26a: build teaching instruments.

Read: ARCHITECTURE.md §11.3 (Instruments), §13.5.

Build Ruler, Protractor, Compass, and Set square as draggable, rotatable overlays that constrain the pen. Ruler and Set square draw straight along an edge, Compass draws arcs at a set radius, and Protractor shows a live angle reading. Keep them as session overlays unless saved; record that decision. Add readouts and optional snapping to existing points.

Done when:
- Pen strokes against a ruler edge lie on that line within tolerance.
- A compass arc holds constant radius.
- Instruments work with one-handed pen use and with touch rotation.
- They never appear in exports.
```

### M26b — Presentation mode

```text
Prompt M26b: build presentation mode.

Read: ARCHITECTURE.md §13.5, §6.4 (FrameItem).

Build frames as slides in slideOrder, a full-screen view with chrome hidden, next and previous, laser, pen annotation on the fly, a frame order editor, and an option to step through a construction per slide. Saved annotations are a user choice on exit.

Done when:
- Navigation works by keyboard and pen.
- Exit restores the exact prior camera and tool.
- Sliders and animation remain live while presenting.
```

### M27a — Settings and shortcuts

```text
Prompt M27a: finish settings and application chrome.

Read: ARCHITECTURE.md §8, §11.4, Appendix C, §14.

Build SettingsDialog covering theme, default pen, pressure, snap defaults, autosave display, CAS preload, and units. Build a shortcut editor with conflict detection, and complete all TopBar and AppMenu actions. Audit every Appendix C shortcut.

Done when:
- Every shortcut works and is remappable.
- Settings persist and apply without a restart where possible.
- No control in the app is a dead placeholder. Search the UI and list what you checked.
```

### M27b — Data safety

```text
Prompt M27b: harden saved data.

Read: ARCHITECTURE.md §15.2, §15.3, §20.

Build `.bak` backup before the first migrated write, read-only mode for newer schemas with a clear message, integrity check on open, a recovery path for a damaged board, disk-full and read-only-location handling, and an honest save-status indicator. Build a real v1→v2 migration on a fixture to prove the path, without shipping the v2 schema.

Done when:
- A disk-full simulation loses no earlier work and tells the user.
- The migration fixture passes, with its backup verified.
- A corrupt board never crashes the app and is never overwritten.
- Boards made by the current build open in a future build per the fixture test.
```

### M27c — Packaging

```text
Prompt M27c: produce the Windows installer.

Read: ARCHITECTURE.md §16.2, §1.4, §21.1.

Set the app icon and metadata, build the Windows installer with Tauri, register the .dvizh file association, confirm Pyodide and fonts are bundled, and complete a smoke test: install, launch, create, reopen, open a .dvizh by double-click, uninstall. Do not configure the updater or code signing; note both as owner decisions in PROGRESS.md.

Done when:
- A clean install on a fresh Windows user account works offline.
- Double-clicking a .dvizh file opens it, and a second launch uses the existing instance.
- Cold start and installer size are recorded in PROGRESS.md.
```

### Gate F — Phase 1 feature gate

```text
Prompt Gate F: verify Phase 1 is feature-complete. Do not add features.

Read: ARCHITECTURE.md §1, §13, §21.

1. Build a coverage matrix in docs/coverage.md: every requirement in §1.3, §13.1–13.5 (Core rows), §6.5, and §11.3 mapped to its code, its tests, and a status of done, partial, or missing. Prove each status; do not infer from names.
2. Run every §1.4 target in pnpm bench.
3. Implement anything missing or partial, including Core items, unless too large, in which case record it as BLOCKED.

Done when the matrix has no missing Core items, and pnpm check, pnpm e2e, and pnpm bench are green. Report the matrix totals.
```

---

## 9. Part G — Perfection

"Perfect" needs a finish line, so this chain defines one: **release v1.0 when Q11 passes twice in a row with zero open P0 and P1 issues, every §1.4 target met, and all human checks done.**

Each Q prompt fixes what it finds. Each fix needs a regression test. New features are out of scope.

### Q01 — Architecture conformance audit

```text
Prompt Q01: prove the code matches the contract.

Read all of ARCHITECTURE.md.

Extract every MUST and MUST NOT into docs/conformance.md. For each, state pass or fail with evidence: a file and line, a test, or a command output. Automate as many as you can into pnpm check, for example no eval, no remote URLs, and no raw colors in drawers.

Fix each failure, or if the architecture is what should change, follow the rule in CLAUDE.md and add a Decision Log row.

Done when every rule has a verdict and no failures remain without a recorded reason.
```

### Q02 — Mathematical correctness audit

```text
Prompt Q02: find wrong mathematics. Effort: high.

Read: ARCHITECTURE.md §9, §21.2.

Treat each incorrect answer shown confidently as P0. Build tests against independent references, not against the code's own reasoning: known closed forms, SymPy as an oracle in test tooling where sensible, and textbook problems.

Cover: a corpus of 200+ expressions through parse, evaluate, differentiate, and plot; number formatting including surd and π recognition false positives; units; intersections near degeneracy; deep-zoom precision; section area and classification; and each CAS step chain.

Fix what you find. Where a result cannot be trusted, make the app say so, rather than show false precision.

Done when the corpus is in the default test suite and passes, with a report of what was found and fixed.
```

### Q03 — Robustness and data integrity

```text
Prompt Q03: try to lose the user's work.

Read: ARCHITECTURE.md §7, §15, §20.

Fuzz .dvizh files by bit flips, truncation, and schema-valid nonsense. Fuzz op sequences, and pointer and keyboard input at random across all tools, using a seeded random-action runner on the engine with invariants checked after each step: no exceptions, no NaN coordinates, undo returns to a prior state, and reopen equals live state.

Add kill-during-write loops for snapshot and compaction.

Done when the seeded runner sustains a long run without violations, with crashes replayable from their seed. Add a short version to pnpm check and leave the long version as a script.
```

### Q04 — Performance and soak

```text
Prompt Q04: make it fast and keep it fast.

Read: ARCHITECTURE.md §1.4, §10.

Profile the real desktop build, not only apps/web. Test worst realistic boards: 50 pages, 50,000 strokes, 2,000 nodes, 30 planes, 10 scenes, many images. Fix the top hot spots by evidence from profiles.

Run a soak test: a 2-hour scripted session through every tool. Heap, GPU memory, listeners, and workers must plateau. Find and fix leaks, including tile, Path2D, glyph, and compile caches.

Done when all §1.4 targets pass on the desktop build, the soak shows no upward trend, and pnpm bench baselines are updated with before and after numbers.
```

### Q05 — Security review

```text
Prompt Q05: review security.

Read: ARCHITECTURE.md §20, §16.2, §9.7, §9.8.

Check each threat in the §20 table with an actual attempt, using hostile boards: huge LaTeX, malicious image files, path traversal in names, and expression bombs for the parser, plot, and CAS. Check CSP in the shipped build, Tauri capabilities, the file-handle allowlist, dependency audits, and that no network request is ever made: record traffic during a full session.

Done when each threat has a test or a recorded result, zero network requests are confirmed in Phase 1, and audits are clean or their findings are justified.
```

### Q06 — Scenario walkthroughs

```text
Prompt Q06: use the app for real.

Read: ARCHITECTURE.md §1.3.

Run each §1.3 scenario in full in the desktop build, as the user would, with screenshots at each step: function transformations with a tutor, proving a theorem, a stereometry problem, and calculus self-study. Add a beginner's first ten minutes.

Count every click, confusion, wait, dead end, and missing feedback. Write docs/walkthroughs.md with findings ranked by harm. Fix all that fit the existing design. Reduce steps in the primary flows.

Done when each scenario completes with no workaround, and each has an E2E test on its core path.
```

### Q07 — Visual and interaction polish

```text
Prompt Q07: raise the craft of the interface.

Read: ARCHITECTURE.md §14, docs/design.md.

Review every screen, panel, dialog, and state in both themes, at 1280×800, 1920×1080, and 2560×1440, with screenshots. Check spacing, alignment, type, hierarchy, icon consistency, hover and focus, loading, empty, and error states, transitions, cursors for every tool, axis and label quality, formula baseline alignment, snap glyph clarity, and the quality of default function colors on each theme.

Plots and constructions should look textbook-quality by default. Export a sample of each and compare with a printed-textbook standard.

Done when a before-and-after screenshot set is in docs/polish/, no state appears unstyled, and pnpm e2e screenshots are updated deliberately.
```

### Q08 — Accessibility and localization readiness

```text
Prompt Q08: make the interface accessible and translation-ready.

Read: ARCHITECTURE.md §14, §13.5.

Run axe on all screens and fix findings. Confirm keyboard operation of all chrome, focus order, labels, and contrast at WCAG AA in both themes. Add reduced-motion support. Provide text alternatives for math objects in the algebra panel and history. Add a pseudo-locale, run the app in it, and fix hard-coded strings and layout overflow. Handle number and decimal formatting by locale.

Done when axe reports no serious issues, and the pseudo-locale pass is clean in E2E.
```

### Q09 — Code health

```text
Prompt Q09: leave the code simpler than you found it.

Read: ARCHITECTURE.md §5, §18.

Remove dead code, unused exports, leftover null implementations, and dev scaffolding from production. Confirm registries are the extension path: every kind, item, and tool goes through them. Reduce duplication and overly clever code. Measure test coverage for pure packages and fill real gaps in behavior, not line-chasing. Make sure no test is flaky by running the full suite ten times. Resolve every TODO. Update lockfiles to the latest safe patches.

Behavior must not change. Screenshot and golden tests must stay green.

Done when the suite is stable across ten runs, no dead exports remain, and PROGRESS.md lists what was removed.
```

### Q10 — Documentation

```text
Prompt Q10: write the documentation.

Read: ARCHITECTURE.md §18, PROGRESS.md.

Write README.md (what it is, install, build, repository map), docs/user-guide.md (each feature, with screenshots from the real app, for a teacher who is not a programmer), docs/developer-guide.md (adding an item, a node kind, a tool, and a plot form, each verified by actually doing it in a scratch branch and discarding it), and an in-app help screen with shortcuts. Update ARCHITECTURE.md to match what was built, and add a Decision Log row for each accepted deviation.

Done when each doc's instructions have been followed literally and work, and ARCHITECTURE.md has no statement the code contradicts.
```

### Q11 — The perfection loop

Repeat this prompt, in a fresh session each time, until it passes twice in a row.

```text
Prompt Q11: independent release review. Effort: high.

Act as a skeptical reviewer who did not build this and expects to find problems. Read ARCHITECTURE.md §1 and PROGRESS.md. Do not trust earlier reports; verify by running things.

1. Run pnpm check, pnpm e2e, and pnpm bench, and build the installer.
2. Pick the three areas with the most recent changes or the weakest evidence, and try hard to break them.
3. Review the code for bugs: correctness first, then data safety and missing error handling. Report only real issues, each with a reproduction.
4. Exercise the app in the desktop build on a fresh board and on the largest fixture.
5. Fix all P0 and P1 issues, each with a regression test, and any P2 that is cheap and safe. Record the rest.
6. Add a row to the Q11 passes table in PROGRESS.md: pass number, date, result, issues found by severity, and fixed by severity.

A pass counts as CLEAN only if you found zero new P0 or P1 issues before fixing anything. Report CLEAN or NOT CLEAN, and how many consecutive clean passes there have been.

Do not declare a clean pass to end the loop. Finding nothing after real effort is a valid result, but say what you tried.
```

### Q12 — Release v1.0

```text
Prompt Q12: release.

Precondition: PROGRESS.md shows two consecutive CLEAN Q11 passes, every §1.4 target met on the desktop build, and all Human checks done. If not, stop and say what is missing.

Create CHANGELOG.md, set version 1.0.0 across the workspace, build the final installer, verify a clean install again, and tag v1.0.0. Archive the benchmark results and the coverage matrix in docs/release/1.0.0/. Do not push or publish anywhere unless the owner asks.

Report the installer path, its size, the commit, and the final metrics.
```

---

## 10. Part H — Extensions

The "Next" features from ARCHITECTURE §13.5. Each is independent and each uses the §18 extension points. Do them in any order after Q12. After a batch, run Q11 until clean.

### X01 — Riemann sums

```text
Prompt X01: add Riemann sums. Read: ARCHITECTURE.md §13.5, §18, §6.5.

Add a node kind for left, right, midpoint, and trapezoid sums on a function, with an `n` slider and a domain. Show rectangles and the running total beside the exact integral.

Done when known sums match formulas, rectangles update live with n, and it is added only through registries.
```

### X02 — Slope and vector fields

```text
Prompt X02: add slope and vector fields. Read: ARCHITECTURE.md §9.3, §13.5, §18.

Add these as a PlotForm: y'=f(x,y) and (P(x,y), Q(x,y)), with density and arrow scaling, and optional solution curves through a dragged point by RK4.

Done when RK4 curves match known solutions, density adapts to zoom, and rendering stays within the plot budget.
```

### X03 — Polyhedron nets

```text
Prompt X03: add polyhedron nets to the UI. Read: ARCHITECTURE.md §9.6, §13.5.

Using unfoldNet, add a Show net action and an animated fold with a slider. Flatten to board as a live-linked construction.

Done when all polyhedra fold and unfold without gaps, and the flat net exports with true dimensions.
```

### X04 — Function surfaces

```text
Prompt X04: add surfaces. Read: ARCHITECTURE.md §10.10, §13.5, §18.

Add z=f(x,y) in Scene3D with adaptive mesh in a worker, coloring by height, sliders, and a plane section producing a curve. In diagram mode, show a wireframe and state its limits.

Done when slider updates stay interactive on a 200×200 mesh, and singularities do not produce spikes.
```

### X05 — Matrix transformation visualizer

```text
Prompt X05: add the matrix visualizer. Read: ARCHITECTURE.md §13.5, §18.

Add a 2×2 matrix node with slider entries, an animated grid and basis-vector transformation from the identity, and determinant and eigenvector overlays.

Done when the singular case is handled clearly and the determinant matches the area scale factor.
```

### X06 — Statistics

```text
Prompt X06: add statistics. Read: ARCHITECTURE.md §13.5, §18.

Add a data table node with CSV paste, histogram, box plot, scatter plot, and linear and polynomial regression with R².

Done when results match reference values on known datasets, and charts follow the plane's theme and export paths.
```

### X07 — TikZ export

```text
Prompt X07: add TikZ export. Read: ARCHITECTURE.md §17, §18.

Add a toTikz capability per node kind and an Exporter for constructions, plots, and diagram scenes.

Done when output compiles with pdflatex in a test, and a visual comparison matches the board.
```

### X08 — Lesson time-lapse

```text
Prompt X08: add lesson replay. Read: ARCHITECTURE.md §13.5, §15.2.

Replay the op log by timestamp into a read-only view with play, pause, speed, and scrub. Make the op retention setting available to the user.

Done when replay reconstructs the final board exactly, and the live document stays unmodified.
```

### X09 — Ink to shape

```text
Prompt X09: add ink-to-shape. Read: ARCHITECTURE.md §13.5, §13.1.

Holding at the end of a stroke fits a line, circle, ellipse, or polygon, with a hint and one undo returning the original ink. In precision mode, the result is a construction with snapped points.

Done when a labeled test set shows few false fits, and ordinary handwriting never triggers it without the hold.
```

---

## 11. Part I — Phase 2

Run only after Q12, and read ARCHITECTURE.md §19 first. These prompts stop before any public deployment; deploying and paying for a server is the owner's decision.

### W01 — Web build

```text
Prompt W01: turn apps/web into a real product. Read: ARCHITECTURE.md §19.1, §19.2, §16.3.

Replace the IndexedDB adapter with OPFS-backed SQLite in a worker using the same schema as desktop, so .dvizh files move between platforms. Add File System Access with a download fallback, a service worker for offline use, a PWA manifest, and lazy Pyodide with a clear download prompt.

Done when a board moves desktop → web → desktop losslessly, the app works offline after first load, and pnpm e2e passes in Chromium and WebKit.
```

### W02 — Cross-browser hardening

```text
Prompt W02: reach parity across browsers. Read: ARCHITECTURE.md §19.2, §19.3, §23.2.

Make the WebKit job in Playwright blocking and add Firefox. Fix canvas, pointer, and font differences through feature detection. Measure §1.4 on each browser and record them.

Done when all browsers pass E2E, and unsupported features degrade with a clear message rather than silently.
```

### W03 — Sync engine

```text
Prompt W03: build @dvizh/sync's client side. Effort: high. Read: ARCHITECTURE.md §19.1, §19.4, §19.5, §7.4.

Add field clocks and tombstones to DocStore per §19.4, with Phase 1 boards treated as HLC 0. Add the @dvizh/sync package to the §5.1 table with a Decision Log row. Build SyncEngine against an in-memory fake transport: push, pull, retry, blob transfer, and offline queueing.

Done when, in a multi-device simulation with random partitions, all devices converge (property test), graph evaluation stays tolerant after merges, a merged cycle becomes undefined instead of a crash, and no Phase 1 board loses data.
```

### W04 — Sync service

```text
Prompt W04: build the sync server. Read: ARCHITECTURE.md §19.4, §20.

Decision for this prompt: TypeScript on Node with Fastify, Postgres, and S3-compatible storage, in services/sync, with a Decision Log row. Implement the §19.4 API with idempotent ops by tx_id, per-board authorization, rate limits, and blob hash verification. Provide docker-compose for local use. Do not deploy anywhere.

Done when integration tests pass against the local stack, with auth tests proving one user cannot read another's board.
```

### W05 — Accounts and sync UI

```text
Prompt W05: connect the app to sync. Read: ARCHITECTURE.md §19.4, §14.

Add OIDC sign-in, device tokens in the OS keychain, SyncStatus in the TopBar, per-board sync opt-in, conflict-free status messaging, and handling for offline, expired tokens, and quota. Sync stays off by default.

Done when two local app instances sync through the local stack, including offline edits on both, and turning sync off leaves all local data intact.
```

### W06 — Tablet

```text
Prompt W06: support tablets. Read: ARCHITECTURE.md §19.3, §14, §16.2.

Build the compact UI mode with 44 px targets, tablet panel layouts, and stylus support tested on the Tauri mobile targets or as a PWA, whichever §19.3 evaluation favors. Record the choice. Reduce the tile LRU cap, test canvas and memory limits, and handle the Android raw IPC path. Add a remote CasProvider for low-memory devices.

Done when a board created on desktop can be opened, edited, and synced from a tablet, within measured latency targets you record.
```

### W07 — Phase 2 review

```text
Prompt W07: review Phase 2. Effort: high.

Run the Q03 and Q05 audits again with sync in scope: merge fuzzing, replay attacks, tampered blobs, and token handling. Then run Q11 until two consecutive CLEAN passes.

Report anything the owner must decide before public deployment, including hosting, cost, privacy, and backup.
```

---

## 12. Prompt Index

| # | ID | Title | Effort |
|---|---|---|---|
| 1 | M00 | Toolchain and monorepo | |
| 2 | M01a | Units | |
| 3 | M01b | Schema | |
| 4 | M02a | Store: transactions, undo | high |
| 5 | M02b | Store: interactions, clocks, codec | |
| 6 | M03a | Platform ports, Tauri shell | |
| 7 | M03b | Web adapter, persistence, library, S4 | |
| 8 | Gate A | Foundations review | |
| 9 | M04a | Render core | |
| 10 | M04b | Backgrounds, themes | |
| 11 | M05a | Engine, input, tools, commands | |
| 12 | M05b | UI shell, design system | |
| 13 | M06a | Ink and pen | high |
| 14 | M06b | Highlighter, laser, S1 harness | |
| 15 | M07a | Items, scene index, shapes | |
| 16 | M07b | Selection, transforms | |
| 17 | M07c | Grouping, clipboard, color | |
| 18 | M08 | Erasers | high |
| 19 | M09 | Text, pages, frames | |
| 20 | M10a | Fixtures, benchmarks | |
| 21 | M10b | Tile cache, hot items | high |
| 22 | Gate B | Whiteboard review | |
| 23 | M11a | Expression parser | high |
| 24 | M11b | Compilation, intervals | high |
| 25 | M11c | Symbolics, numerics | |
| 26 | M12a | 2D kernel: closed forms | |
| 27 | M12b | 2D kernel: conics, curves | high |
| 28 | M13a | Math Graph core | high |
| 29 | M13b | 2D node kinds | |
| 30 | M13c | Continuity, rename, deletion | high |
| 31 | M14a | Plot samplers | high |
| 32 | M14b | Plot workers, function nodes | |
| 33 | M14c | Planes | |
| 34 | M15a | Algebra panel | |
| 35 | M15b | Sliders, presets | |
| 36 | M15c | Curve analysis | |
| 37 | M16a | TeX worker, formulas, S3 | |
| 38 | M16b | Formula editing, live text | |
| 39 | Gate C | Math review | |
| 40 | M17a | Snap candidates | high |
| 41 | M17b | Snap scoring, bindings | |
| 42 | M18a | Construction: basics | |
| 43 | M18b | Construction: relations, behavior | high |
| 44 | M19a | Dynamic input, properties | |
| 45 | M19b | Measures, annotations | |
| 46 | M20 | Construction history | |
| 47 | Gate D | Geometry review | |
| 48 | M21a | 3D kernel: solids | |
| 49 | M21b | 3D kernel: sections | high |
| 50 | M21c | 3D kernel: line art, nets | |
| 51 | M22a | Scene3D, diagram mode | |
| 52 | M22b | Shaded 3D | high |
| 53 | M23a | Cutting planes | |
| 54 | M23b | Section display, flattening | |
| 55 | Gate E | 3D review | |
| 56 | M24a | CAS engine, S2 | high |
| 57 | M24b | CAS panel, steps | |
| 58 | M25a | Vector and image export | |
| 59 | M25b | PDF, import | |
| 60 | M26a | Virtual instruments | |
| 61 | M26b | Presentation mode | |
| 62 | M27a | Settings, shortcuts | |
| 63 | M27b | Data safety | |
| 64 | M27c | Packaging | |
| 65 | Gate F | Phase 1 feature gate | |
| 66 | Q01 | Conformance audit | |
| 67 | Q02 | Math correctness audit | high |
| 68 | Q03 | Robustness, data integrity | |
| 69 | Q04 | Performance, soak | |
| 70 | Q05 | Security review | |
| 71 | Q06 | Scenario walkthroughs | |
| 72 | Q07 | Visual polish | |
| 73 | Q08 | Accessibility, localization | |
| 74 | Q09 | Code health | |
| 75 | Q10 | Documentation | |
| 76 | Q11 | Perfection loop (repeat) | high |
| 77 | Q12 | Release v1.0 | |

Parts H (X01–X09) and I (W01–W07) follow when wanted.

---

## 13. Toolbox Prompts

Use these when something goes off the rails.

### T1 — Resume interrupted work

```text
A previous session stopped before finishing prompt <ID>. Do not start over.

Read CLAUDE.md and PROGRESS.md. Inspect the milestone branch, git log, the diff against main, and test state. Determine what is done and what remains by running things, not by trusting prior reports. Then finish prompt <ID>, whose text is in PROMPTS.md, following the Session Protocol.
```

### T2 — Fix a red gate

```text
`<command>` is failing on main. Output:

<paste output>

Find the root cause. Do not skip, weaken, or delete tests, and do not change baselines to make it pass unless you can show the old baseline was wrong. Fix it on a branch with a regression test where one is missing. Report the cause in one paragraph, and which prompt introduced it if you can tell.
```

### T3 — Change the architecture

```text
I want to change the design: <describe the change>.

Read the affected ARCHITECTURE.md sections and the code that depends on them. Before changing anything, report what would be affected, what it would cost, and any better alternative. After I agree: add a Decision Log row, update the sections, change the code, and adjust any PROMPTS.md prompts that have not run yet.
```

### T4 — Fix a bug

```text
Bug: <what happened>
Expected: <what should happen>
Steps: <steps, or attach the board file>

Reproduce it first, with a failing test if possible. Fix the root cause rather than the symptom, then check for the same mistake elsewhere. Record it in PROGRESS.md. If you cannot reproduce it, say what you tried rather than guessing at a fix.
```

### T5 — Unblock a BLOCKED item

```text
PROGRESS.md records a BLOCKED item: <ID>.

Decision from the owner: <decision>.

Read the blocker's evidence. Carry out the decision, add a Decision Log row if it changes the design, re-run the original acceptance criteria unchanged, set `Blocked: none` in PROGRESS.md, and resume the chain.
```

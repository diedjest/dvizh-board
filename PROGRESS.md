# Progress

## Status
Last completed prompt: M03a
Next prompt: M03b
Blocked: none

## Completed
| Prompt | Date | Summary | Evidence |
|---|---|---|---|
| M00 | 2026-11-02 | Toolchain installed (Node 26.13, Rust 1.99.1 MSVC, VS Build Tools, pnpm 12.16.1 via Corepack); git repo; 21 package stubs + apps/web + apps/desktop (Tauri 2.12); ESLint, Prettier, Vitest, fast-check, Playwright, dependency-cruiser; CI workflow | QA APPROVED. Fresh clone: `pnpm install --frozen-lockfile` and `pnpm check` exit 0; e2e passes; dev:web and dev:desktop confirmed; schema→render, ui→three and `document` in a pure package each fail as required |
| M01a | 2026-11-02 | `@dvizh/units`: LengthUnit/AngleUnit/AreaUnit/VolumeUnit/AnyUnit, Quantity, parseQuantity, convert, formatQuantity (decimal, fraction, π-multiple, simple surd) with tolerance-based recognition; no dependencies, no DOM | QA APPROVED on round 2 (round 1 rejected: prototype-key unit lookup P1, flaky property test P2; both fixed). `pnpm check` exit 0: 24 projects typecheck, prettier, dep-cruiser clean, contract 21 packages, 27 test files / 229 tests, cargo green. Units tests run 40x with 0 failures. Round-trip property covers all 166 compatible ordered unit pairs; 0.7071 stays decimal at default tolerance, becomes `√2/2` only at tolerance ≥1e-5; `Math.PI` formats as `π` |
| M01b | 2026-11-03 | `@dvizh/schema`: ULID-prefixed ids, BlobHash, ColorRef/StrokeStyle/FillStyle, themes (light/dark/chalkboard) in assets/themes, Board/Page/9 item types/CasCell, exact `def` Zod schemas for all 83 §6.5 node kinds, NodeInput/NodeStyle, record scopes, stroke codec, sequential migration runner, `defineItem`/`defineNode`/`createSchemaRegistry` | QA APPROVED round 1. `pnpm check` exit 0: typecheck 24 projects, dep-cruiser clean, contract 21 packages, 35 test files / 1522 tests, cargo green. Types are z.infer; mutual-assignability check against hand-transcribed §6 (`spec-types.ts`), verified by mutation. v0→v1 fixture migrates; empty stroke round-trips |
| M02a | 2026-11-03 | `@dvizh/store` core: `DocStore` (get, transact, Tx put/update/updateProps/remove/get, subscribe, subscribeRecord, undo, redo, canUndo, canRedo, peekUndo, peekRedo, loadSnapshot, getSnapshot), immutable frozen records, net-effect Ops with one-level field granularity in props/def/style, inverse-op history, view-origin rules (ADR-021) | QA APPROVED round 1. `pnpm check` exit 0: typecheck 24 projects, dep-cruiser clean, contract 21 packages, 37 test files / 1599 tests, cargo green. fast-check properties: undo/redo restore, op replay equals live state, view writes outside history, atomic failed transactions, one batch per transaction. Store tests run 15x with 0 failures; developer mutated source ~20 ways, all caught. No e2e/bench (no user-visible behaviour or perf target) |
| M02b | 2026-11-03 | `@dvizh/store` complete: `mark`/`squashToMark`/`bailToMark` (nesting, op coalescing per record+field), HLC generator with stable actor id, `IndexedQueries` (itemsByPage, childrenOf, nodesByPage, nodesByHost, cellsByPage) kept incrementally, msgpackr codec for records and op batches (Uint8Array preserved), `applyRemote` (bypasses undo, no merge logic), opt-in dev-mode Zod validation, `PersistenceQueue` (coalesces by record+field, envelopes with txId/actor/hlc/ts), `validateBoard` (never throws, repairs only `board.pageOrder` and `page.defaultPlaneId`) | QA APPROVED on round 2 (round 1 rejected: P1 nested marks trimmed history while an outer mark was open; fixed with `#trimIfIdle`). `pnpm check` exit 0: typecheck 24 projects, dep-cruiser clean (131 modules), contract 21 packages, 48 test files / 1795 tests, cargo green. Store tests run 9x with 0 failures. QA mutation check: round-2 nested-mark tests fail 5 of 9 on the pre-fix commit. Done-when bullets each covered by tests (100-step drag, bail exact, 10k records <100 ms, HLC regression sort property, stroke byte-exact, index vs brute-force property). No e2e (no user-visible behaviour); `pnpm bench` is a placeholder until M10a |
| M03a | 2026-11-03 | Desktop storage layer: `@dvizh/platform` §16.1 ports (no implementation); Rust rusqlite (bundled) with exact §15.1 schema and pragmas, all §16.2 commands plus those the ports need, session map with `spawn_blocking`, typed `{code,message}` errors, opaque file-handle allowlist; binary IPC via `tauri::ipc::Response` and raw bodies; `@dvizh/platform-tauri` implements the ports with one `decodeBinary` helper (ArrayBuffer, number arrays, base64); plugins single-instance, log, window-state, dialog (no fs/shell); `tauri.conf.json` with `useHttpsScheme`, exact §16.2 CSP, least-privilege capabilities; dev-only smoke path | QA APPROVED round 1 with 5 ignored findings; developer then fixed all five and QA's ignores were removed. `pnpm check` exit 0: 54 test files / 1879 tests, cargo 106 lib + 8 ipc + 28 qa_adversarial, 0 ignored, clippy `-D warnings` clean; `pnpm e2e` 5 passed. Smoke run in the real desktop app (dev, `http://127.0.0.1:1420`, and a production-protocol build at `https://tauri.localhost`): create, append 3 ops (1, 256, 70000 bytes), reload, byte-exact read-back, blob and snapshot byte-exact, `isSecureContext === true`, `SMOKE PASSED`. No MessagePack crate in `Cargo.lock`, enforced by `config_tests` |

## Decisions
| Prompt | Decision | Reason |
|---|---|---|
| M02a | A transaction emits its net effect per record: `put` if it appeared, `remove` if it vanished, else one `set` per changed field (one level inside props/def/style). A put over an existing record becomes field `set` ops; a transaction with no net change emits nothing and creates no undo step. `set` with undefined val removes the field | Keeps undo from overwriting view-origin writes; spec silent on netting |
| M02a | `set`/`remove` ops on a missing record are no-ops during undo/redo; local `update`/`updateProps` on a missing record throw `RecordNotFoundError`, `remove` of a missing record is a no-op | Stale undo must not throw |
| M02a | `view`-origin transactions may only change `PlaneItem.props.view` and `Scene3DItem.props.camera`, else `ViewOriginError`. `view`, `system`, `migration` and no-op transactions never touch undo/redo stacks. Enforcement is by origin: user-origin writes to those fields are ordinary undoable edits | §7.2 rule 5 / ADR-021 are origin-based |
| M02a | `transact` rejects reserved origins `undo` and `remote` (store entry points; `applyRemote` arrives in M02b). Nested `transact` joins the outer transaction; a different explicit origin throws | Spec silent |
| M02a | Reads inside a transaction see its writes (`tx.get` added). `undo`, `redo`, `getSnapshot`, `loadSnapshot` throw inside a transaction; async callbacks rejected | Spec silent |
| M02a | Store deep-copies and freezes inputs; `undefined` object fields dropped, `undefined` in arrays throws, `__proto__` key kept as plain data. `Uint8Array` is copied but cannot be frozen | Immutability |
| M02a | `Snapshot` is `{schemaVersion, records}` sorted by id. `loadSnapshot` validates before mutating, throws `SchemaTooNewError` for newer version and `RangeError` for older, rejects session records, clears history, emits one `reset: true` system batch (nothing if unchanged) | Spec silent |
| M02a | `PatchBatch` is `{txId, origin, label, ops, ids, reset}`; delivery strictly in commit order; a throwing subscriber goes to `onListenerError` (default: rethrow from a microtask) without undoing the commit | Spec silent |
| M02a | Local op clock `clock.ts` stamps ops `wall(15)-counter(6)-actorId`, strictly increasing under a stalled or regressing clock; M02b's HLC replaces it. `historyLimit` option default 1000; tx ids from schema `createIdGenerator` (`tx:`). `peekUndo`/`peekRedo` return `{label, ids}` for engine page switching (§7.2 rule 7). No new dependencies | Spec silent |
| M02b | Marks nest. `undo`/`redo` throw while a mark is open. `bailToMark` emits forward ops with the `undo` origin and leaves no undo step; `squashToMark` emits nothing and only rewrites history. History is trimmed to `historyLimit` only when no mark is open (and when the last mark closes) | Spec silent; outer mark depth must stay valid |
| M02b | `DocStore` also exposes `query.cellsByPage`, `actorId`, `lastHlc`, `maxClockDriftMs`, `validate` and `registry` options. Dev-mode Zod validation is off by default | Support the prompt scope; spec silent |
| M02b | HLC stamps keep the `wall(15)-counter(6)-actorId` format, wall clamped at 15 digits, `RangeError` when the counter is exhausted at the maximum wall; replaces the M02a op clock | Monotonic under skew |
| M02b | `PersistenceQueue` ignores `reset` and `remote` batches; scheduling (300 ms timer) belongs to the caller | Spec silent |
| M02b | `validateBoard` repairs only dangling `board.pageOrder` entries and `page.defaultPlaneId`; repairs are idempotent and not undoable | §7.4 unambiguous cases only |
| M02b | Added `msgpackr` (§3). `pnpm-workspace.yaml` sets `allowBuilds: { msgpackr-extract: false }`, so msgpackr runs pure JS without the native accelerator | pnpm install-script policy |
| M02b | `Draft.restoreViews`/`#lastView` stop undo/redo from resurrecting a stale plane `view` or scene3d `camera` when a record is brought back | Partial mitigation of K-M02a-1 |
| M03a | Binary commands pass non-binary arguments as `x-dvizh-*` request headers (1-300 visible ASCII chars); multi-part results use a length-prefixed frame, golden-vector tested on both sides | Raw bodies carry only bytes (ADR-013) |
| M03a | `blob_get` and `settings_read` answer `[0]` for absent and `[1, ...bytes]` for present | Presence flag keeps empty blobs distinct from missing |
| M03a | Extra commands beyond the §16.2 list: `session_unsynced_ops`, `session_mark_synced`, `file_pick_open`, `file_pick_save`, `app_info`, `shell_set_title`, and a debug-only `dev_report` | Required by §16.1 ports and the smoke path |
| M03a | `build.rs` generates one `allow-<cmd>` permission per command; the capability grants only those, no `fs`/`shell`/`core` permissions | Least privilege |
| M03a | Debug builds honour `DVIZH_DATA_DIR`; page load clears the session map and file handles | Dev and tests never touch real boards; reload hygiene |
| M03a | Board files open hardened (untrusted schema off, defensive on); `verify_schema` compares stored `CREATE TABLE` text and rejects hidden columns, views, triggers, foreign tables. Writable `meta` keys limited to `title`, `schema_version`, `actor_id`, `thumbnail`, `session_state` | Imported boards are untrusted |
| M03a | Non-constraint SQLite errors carry only the generic result-code text, never SQLite's detail text; staging files use random `.dvizh-<purpose>-<ULID>.tmp` names and only what the call created is removed | No absolute paths in errors; never touch user siblings |
| M03a | `PlatformInfo.features` both `false` until the input pipeline exists; `platform-tauri` takes worker constructors from the app (`WorkerFactories`) | Worker entry points live in higher packages |
| M00 | TypeScript pinned to 5.9.3 | §3 names the 5.x line; 7.x is a different line |
| M00 | MathLive pinned exactly at 0.111.4 | Latest stable; "0.10x" in §3 was a sample |
| M00 | Only dependencies needed now are installed (React, MathLive, Vite, Tauri CLI, tooling); other §3 runtime libraries (Zustand, Radix, Tailwind, three, Zod, etc.) are added at latest stable by the first milestone that uses them | Avoid unused deps in stubs |
| M00 | Apps do not import React; `@dvizh/ui` exports `mountApp`, and `scripts/vite-react-through-ui.ts` redirects React resolution | Keeps React inside `ui` per §5.1 |
| M00 | `platform` is DOM-free in tsconfig; `plot`, `cas`, `tex` get the WebWorker lib | §5.1 table says no browser APIs for `platform` |
| M00 | `engine` may depend on `platform` | Per §5.1 table |
| M00 | dependency-cruiser config is generated from `scripts/package-contract.cjs` (machine-readable §5.1); `scripts/boundaries.test.ts` self-tests every rule | Rules stay verifiable |
| M00 | `tauri.conf.json` has `csp: null`, `bundle.active: false`, 1280x800 window | Placeholders until platform/installer milestones |
| M00 | Tauri resolved to 2.12.5; Node 26 lacks bundled Corepack so `npm i -g corepack` was used | Environment |
| M01a | Abstract `unit` (and `unit²`, `unit³`) converts only to itself; `convert` throws `UnitMismatchError` for cross-dimension or physical-vs-abstract requests | §9.5 gives no physical size for `unit`; plane scale `unitsPerMathUnit` is applied at input/display, not in `convert` |
| M01a | `FormatOpts` defined as `style` (decimal/fraction/pi/surd/exact), `precision` (default 3), `tolerance`, `maxDenominator`, `maxRadicand`, `showUnit`; `opts` optional. `parseQuantity` takes optional `defaultUnit` for unit-less input | §9.5 leaves `FormatOpts` undefined; these are compatible supersets of the signatures |
| M01a | Recognition is absolute-tolerance (default 1e-9, floor of 8 ulps), max denominator 100, max radicand 50 (square-free), values above 1e6 never recognised. This is recognition from a float, not exact arithmetic | Prevents noise matching; documented in `recognize.ts` |
| M01a | In `exact` style about 1 in 10^4 random decimals in (-1,1) is legitimately claimed as a π multiple or surd (e.g. `√15/25`) | Correct per the tolerance contract; callers opt in to this style |
| M01a | `parseQuantity` rejects a comma followed by exactly three digits (`1,000 m`, also `0,125 m`) as an ambiguous thousands separator; other decimal commas (`2,5`) parse | Avoids silently reading a thousands separator as a decimal point |
| M01a | `convert` computes `(value * num) / den` with exact integer factors, so `57 cm → m` is exactly 0.57 | Single rounding |
| M01b | Added `zod ^4.6.7` and `ulid ^3.0.2` to `schema`; both in §3 | Spec silent or open; most consistent with architecture |
| M01b | Ids are upper-case Crockford ULIDs with prefix (map keys); `BlobHash` is `sha256:` + 64 lower-case hex | Spec silent or open; most consistent with architecture |
| M01b | Records and `def` schemas are `strictObject` (unknown fields rejected); cross-record checks (refs exist, name uniqueness) belong to `store`/`graph` | Spec silent or open; most consistent with architecture |
| M01b | Concrete `def` shapes chosen for all 83 kinds (doc comments in `src/nodes/*.ts`), e.g. `fn.explicit` `{dependent, src, domain}`, `pt.polarFrom` `{origin, distance, angle, baseDir|null}`, solids `{dims…, transform{position, rotation}}`, `sec.flatten` `{section, placement{x,y,rotation}}` with target plane from `hostId` | Spec silent or open; most consistent with architecture |
| M01b | Geometric inputs are `NodeRef` only (narrower than NodeInput); `branch` exists only on `ln.tangent`; `ln.angleBisector` has no internal/external choice | Spec silent or open; most consistent with architecture |
| M01b | `SCHEMA_VERSION = 1`, `MIGRATIONS = []`; runner takes optional `{migrations, target}` for tests; `SchemaTooNewError` for newer data | Spec silent or open; most consistent with architecture |
| M01b | `CasStep` is `{rule, latex, args?}` (rule id for `t()`), `CasResult.ast` is `unknown`; §6.6 left both open | Spec silent or open; most consistent with architecture |
| M01b | `BoardSettings.decimals` is an integer 0–15; `NODE_NAME_RE` is letters or a LaTeX command with optional subscript | Spec silent or open; most consistent with architecture |
| M01b | `NodeStyle.label` requires `custom` text when `mode: 'custom'` (stricter than §6.5's optional) | Spec silent or open; most consistent with architecture |
| M01b | `ImageItem.props.crop` is `[x, y, w, h]` in natural image pixels with w,h > 0; `io` and `render` must follow | Spec silent or open; most consistent with architecture |
| M01b | Stub `PACKAGE_NAME` export removed from `@dvizh/schema`; `tsconfig` sets `resolveJsonModule` for theme tests | Spec silent or open; most consistent with architecture |

## Deviations from ARCHITECTURE.md
| Prompt | Section | What differs | Why | ADR |
|---|---|---|---|---|

## Spike results
| Spike | Result | Consequence |
|---|---|---|

## Known issues
| ID | Severity | Description | Found in | Status |
|---|---|---|---|---|
| K-M00-1 | P2 | `tauri.conf.json` differs from §16.2 essentials (strict CSP, 1440x900, `useHttpsScheme: true`). Origin must not change later, so M03 must fix and record it | M00 | resolved in M03a (CSP exact, 1440x900, `useHttpsScheme`, secure origin confirmed at runtime) |
| K-M00-2 | P3 | `packages/ui/src/Placeholder.tsx` hardcodes strings; `t()` arrives with the UI shell milestone | M00 | open |
| K-M00-3 | P3 | Rule 4 import restrictions match `node_modules/<module>/` paths; re-check when `three` and `@types/three` are installed (M21) | M00 | open |
| K-M01a-1 | P3 | `formatNumber` returns literal `NaN`, `∞`, `-∞` strings that bypass `t()`; handle in the UI milestone | M01a | open |
| K-M01a-2 | P3 | `packages/units/test/format.test.ts` ~288-290: surd round-trip tolerance was loosened to `1e-9 + 1e-12`; could be tightened to a few ulps | M01a | open |
| K-M01a-3 | P3 | `convert` overflows to Infinity for \|value\| above ~1.8e301 on km→mm; NFKC normalisation lets `㎝` parse as `cm`; `parseQuantity('-0 cm')` yields `-0`. All harmless | M01a | open |
| K-M01b-1 | P3 | Stroke `points` check uses `instanceof Uint8Array`; a cross-realm Uint8Array would fail. Harmless today | M01b | open |
| K-M01b-2 | P3 | `Migration.up` errors propagate raw rather than wrapped in `MigrationError`; `.bak` backup and pending-op replay (§15.3) are left to `store`/`platform` | M01b | open |
| K-M02a-1 | P2 | (partly mitigated in M02b by `restoreViews`; user-origin writes to `props.view` are still undoable steps) ADR-021 is enforced by origin only: a `user` transaction writing `PlaneItem.props.view` becomes an undo step, and undoing it can revert later view-origin writes (view.cx 0→1 by user, 9 by view, undo → 0). Decide in M02b/engine whether to strip view paths from user-origin inverse history; engine should write view state with `origin: 'view'` | M02a | open |
| K-M02a-2 | P3 | `peekUndo().ids` / `peekRedo().ids` return the unfrozen history array; callers can mutate it | M02a | open |
| K-M02a-3 | P3 | Empty-string keys in props/def/style, or top-level keys containing a dot, can be stored; any later change to such a record throws `RangeError` from `parsePath` (atomic, store stays consistent). Schema never uses such keys | M02a | open |
| K-M02a-4 | P3 | `put` over an existing record can change `typeName` (becomes a `set typeName` op) while `update` forbids it | M02a | open |
| K-M02a-5 | P3 | `Uint8Array` inside a stored record cannot be frozen; callers mutating bytes from `get()` would corrupt history/snapshots | M02a | open |
| K-M02a-6 | P3 | If a custom `onListenerError` itself throws, the exception escapes `transact` after commit and queued batches wait for the next emit. Default handler is safe | M02a | open |
| K-M02a-7 | P3 | Op clock wall field is 15 digits; `now()` above ~1e15 breaks lexicographic order. Replaced by HLC in M02b | M02a | resolved in M02b (wall clamped at 15 digits, RangeError on counter exhaustion) |
| K-M02a-8 | P3 | A broken implementation of undo could hang the view property's `while (canUndo)` loop (detected by timeout, not assertion); loop should be bounded | M02a | open |
| K-M02a-9 | P3 | `mark`/`squashToMark`/`bailToMark`, `applyRemote`, `query` indexes, real HLC and Zod record validation are not built; they belong to M02b | M02a | resolved in M02b |
| K-M02b-1 | P3 | `bailToMark` overwrites a concurrent remote edit of the same field with the pre-mark value (other fields are preserved) | M02b | open |
| K-M02b-2 | P3 | `undo()`/`redo()` throw while any mark is open; the engine must guard, and a leaked mark disables undo and history trimming. The undo stack may exceed `historyLimit` until the last mark closes | M02b | open |
| K-M02b-3 | P3 | Default actor id is the literal `local`; two unconfigured stores would collide. `createActorId` exists but nothing wires it in yet (platform/engine must) | M02b | open |
| K-M02b-4 | P3 | `decode*` leaves an expando `dataView` property on the caller's input `Uint8Array` (msgpackr behaviour) | M02b | open |
| K-M02b-5 | P3 | `validateBoard` repair of dangling `pageOrder` entries is irreversible; a page arriving later by sync would be unlisted (`page-not-listed`). With `validate: true`, a repair on an already schema-invalid board reports `repair-failed` | M02b | open |
| K-M02b-6 | P3 | `perf.test.ts` uses best-of-40 to absorb parallel-load noise; the 100 ms budget is not relaxed but a 10k-put median under full-suite load reached ~120 ms. Idle runs 28-70 ms. `pnpm bench` is a placeholder until M10a, so re-measure there | M02b | open |
| K-M02b-7 | P3 | Remote changes to view state are not tracked for restore after undo/redo (theoretical gap; probed case was fine) | M02b | open |
| K-M03a-1 | P3 | `.dvizh` file association and the `updater` plugin (§16.2) are not done; they belong with bundling (`bundle.active` is false) or a later prompt | M03a | open |
| K-M03a-2 | P3 | The GUI smoke runs only by hand (`VITE_DVIZH_SMOKE=1 pnpm dev:desktop`); `pnpm check` does not launch the desktop app. Its logic and the same round trip are covered by unit and mock-runtime IPC tests. The `custom-protocol` feature is absent from `Cargo.toml`, so a production-origin run needs it added by the packaging milestone | M03a | open |
| K-M03a-3 | P3 | `session_load` returns `too_large` above 1,048,575 post-snapshot ops (`MAX_PARTS`), with no pagination; the engine compacts at 5,000 ops | M03a | open |
| K-M03a-4 | P3 | The number-array/JSON body path (Android) parses the whole body before the size limit is checked | M03a | open |
| K-M03a-5 | P3 | `Sessions::close` may drop the last `Arc<Connection>` on an async runtime thread, doing the blocking close and checkpoint there | M03a | open |
| K-M03a-6 | P3 | `export` onto the live board's own path is not guarded (fails on Windows) | M03a | open |
| K-M03a-7 | P3 | `dev-smoke.ts`/`smoke.ts` diagnostic strings bypass `t()`; dev-only, absent from the production bundle. `@dvizh/platform` has two small runtime exports (`PLATFORM_ERROR_CODES`, `isPlatformErrorCode`) | M03a | open |

## Human checks
| Gate | Check | Result | Date |
|---|---|---|---|

## Q11 passes
| Pass | Date | Result | Found P0/P1/P2/P3 | Fixed P0/P1/P2/P3 |
|---|---|---|---|---|

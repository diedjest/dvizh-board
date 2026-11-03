# Progress

## Status
Last completed prompt: M01b
Next prompt: M02a
Blocked: none

## Completed
| Prompt | Date | Summary | Evidence |
|---|---|---|---|
| M00 | 2026-11-02 | Toolchain installed (Node 26.13, Rust 1.99.1 MSVC, VS Build Tools, pnpm 12.16.1 via Corepack); git repo; 21 package stubs + apps/web + apps/desktop (Tauri 2.12); ESLint, Prettier, Vitest, fast-check, Playwright, dependency-cruiser; CI workflow | QA APPROVED. Fresh clone: `pnpm install --frozen-lockfile` and `pnpm check` exit 0; e2e passes; dev:web and dev:desktop confirmed; schema→render, ui→three and `document` in a pure package each fail as required |
| M01a | 2026-11-02 | `@dvizh/units`: LengthUnit/AngleUnit/AreaUnit/VolumeUnit/AnyUnit, Quantity, parseQuantity, convert, formatQuantity (decimal, fraction, π-multiple, simple surd) with tolerance-based recognition; no dependencies, no DOM | QA APPROVED on round 2 (round 1 rejected: prototype-key unit lookup P1, flaky property test P2; both fixed). `pnpm check` exit 0: 24 projects typecheck, prettier, dep-cruiser clean, contract 21 packages, 27 test files / 229 tests, cargo green. Units tests run 40x with 0 failures. Round-trip property covers all 166 compatible ordered unit pairs; 0.7071 stays decimal at default tolerance, becomes `√2/2` only at tolerance ≥1e-5; `Math.PI` formats as `π` |
| M01b | 2026-11-03 | `@dvizh/schema`: ULID-prefixed ids, BlobHash, ColorRef/StrokeStyle/FillStyle, themes (light/dark/chalkboard) in assets/themes, Board/Page/9 item types/CasCell, exact `def` Zod schemas for all 83 §6.5 node kinds, NodeInput/NodeStyle, record scopes, stroke codec, sequential migration runner, `defineItem`/`defineNode`/`createSchemaRegistry` | QA APPROVED round 1. `pnpm check` exit 0: typecheck 24 projects, dep-cruiser clean, contract 21 packages, 35 test files / 1522 tests, cargo green. Types are z.infer; mutual-assignability check against hand-transcribed §6 (`spec-types.ts`), verified by mutation. v0→v1 fixture migrates; empty stroke round-trips |

## Decisions
| Prompt | Decision | Reason |
|---|---|---|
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
| K-M00-1 | P2 | `tauri.conf.json` differs from §16.2 essentials (strict CSP, 1440x900, `useHttpsScheme: true`). Origin must not change later, so M03 must fix and record it | M00 | open |
| K-M00-2 | P3 | `packages/ui/src/Placeholder.tsx` hardcodes strings; `t()` arrives with the UI shell milestone | M00 | open |
| K-M00-3 | P3 | Rule 4 import restrictions match `node_modules/<module>/` paths; re-check when `three` and `@types/three` are installed (M21) | M00 | open |
| K-M01a-1 | P3 | `formatNumber` returns literal `NaN`, `∞`, `-∞` strings that bypass `t()`; handle in the UI milestone | M01a | open |
| K-M01a-2 | P3 | `packages/units/test/format.test.ts` ~288-290: surd round-trip tolerance was loosened to `1e-9 + 1e-12`; could be tightened to a few ulps | M01a | open |
| K-M01a-3 | P3 | `convert` overflows to Infinity for \|value\| above ~1.8e301 on km→mm; NFKC normalisation lets `㎝` parse as `cm`; `parseQuantity('-0 cm')` yields `-0`. All harmless | M01a | open |
| K-M01b-1 | P3 | Stroke `points` check uses `instanceof Uint8Array`; a cross-realm Uint8Array would fail. Harmless today | M01b | open |
| K-M01b-2 | P3 | `Migration.up` errors propagate raw rather than wrapped in `MigrationError`; `.bak` backup and pending-op replay (§15.3) are left to `store`/`platform` | M01b | open |

## Human checks
| Gate | Check | Result | Date |
|---|---|---|---|

## Q11 passes
| Pass | Date | Result | Found P0/P1/P2/P3 | Fixed P0/P1/P2/P3 |
|---|---|---|---|---|

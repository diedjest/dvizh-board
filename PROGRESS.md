# Progress

## Status
Last completed prompt: M01a
Next prompt: M01b
Blocked: none

## Completed
| Prompt | Date | Summary | Evidence |
|---|---|---|---|
| M00 | 2026-11-02 | Toolchain installed (Node 26.13, Rust 1.99.1 MSVC, VS Build Tools, pnpm 12.16.1 via Corepack); git repo; 21 package stubs + apps/web + apps/desktop (Tauri 2.12); ESLint, Prettier, Vitest, fast-check, Playwright, dependency-cruiser; CI workflow | QA APPROVED. Fresh clone: `pnpm install --frozen-lockfile` and `pnpm check` exit 0; e2e passes; dev:web and dev:desktop confirmed; schema→render, ui→three and `document` in a pure package each fail as required |
| M01a | 2026-11-02 | `@dvizh/units`: LengthUnit/AngleUnit/AreaUnit/VolumeUnit/AnyUnit, Quantity, parseQuantity, convert, formatQuantity (decimal, fraction, π-multiple, simple surd) with tolerance-based recognition; no dependencies, no DOM | QA APPROVED on round 2 (round 1 rejected: prototype-key unit lookup P1, flaky property test P2; both fixed). `pnpm check` exit 0: 24 projects typecheck, prettier, dep-cruiser clean, contract 21 packages, 27 test files / 229 tests, cargo green. Units tests run 40x with 0 failures. Round-trip property covers all 166 compatible ordered unit pairs; 0.7071 stays decimal at default tolerance, becomes `√2/2` only at tolerance ≥1e-5; `Math.PI` formats as `π` |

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

## Human checks
| Gate | Check | Result | Date |
|---|---|---|---|

## Q11 passes
| Pass | Date | Result | Found P0/P1/P2/P3 | Fixed P0/P1/P2/P3 |
|---|---|---|---|---|

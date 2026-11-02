# Progress

## Status
Last completed prompt: M00
Next prompt: M01a
Blocked: none

## Completed
| Prompt | Date | Summary | Evidence |
|---|---|---|---|
| M00 | 2026-11-02 | Toolchain installed (Node 26.13, Rust 1.99.1 MSVC, VS Build Tools, pnpm 12.16.1 via Corepack); git repo; 21 package stubs + apps/web + apps/desktop (Tauri 2.12); ESLint, Prettier, Vitest, fast-check, Playwright, dependency-cruiser; CI workflow | QA APPROVED. Fresh clone: `pnpm install --frozen-lockfile` and `pnpm check` exit 0; e2e passes; dev:web and dev:desktop confirmed; schema→render, ui→three and `document` in a pure package each fail as required |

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

## Human checks
| Gate | Check | Result | Date |
|---|---|---|---|

## Q11 passes
| Pass | Date | Result | Found P0/P1/P2/P3 | Fixed P0/P1/P2/P3 |
|---|---|---|---|---|

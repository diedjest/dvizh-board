# Dvizh Board — System Architecture

**A desktop-first whiteboard built exclusively for mathematics: teaching, tutoring, and self-study.**

| | |
|---|---|
| Document status | Baseline v1.0, 2026-11-01 |
| Target | Phase 1: local desktop app (Windows first). Phase 2: web, tablet, cloud sync |
| Audience | An AI coding assistant implementing the app through a sequenced prompt chain, and the owner reviewing it |
| Normative language | **MUST / MUST NOT** are hard rules. **SHOULD** is the default unless a recorded reason says otherwise. **MAY** is optional |

---

## 0. How to Use This Document

This document is the single source of truth. Code that disagrees with it is a bug, or a change that must first be recorded in §2 (Decision Log).

**Reading map for a prompt chain.** Each milestone in §22 lists the sections it depends on. A prompt for a milestone SHOULD include those sections, §5 (package rules), and §21.4 (Definition of Done). It does not need the whole document.

| Topic | Section |
|---|---|
| Scope and quality targets | §1 |
| Decision log | §2 |
| Technology stack | §3 |
| System overview, threads, data flow | §4 |
| Monorepo and package boundaries | §5 |
| Data model and schemas | §6 |
| Document store, undo, operation log | §7 |
| State management | §8 |
| Math engine (expressions, graph, plotting, geometry, 3D, CAS, TeX) | §9 |
| Rendering pipeline | §10 |
| Input and tool system | §11 |
| Snap engine | §12 |
| Feature specifications | §13 |
| UI component hierarchy | §14 |
| Persistence and file format | §15 |
| Platform ports and Tauri shell | §16 |
| Export and import | §17 |
| Extensibility | §18 |
| Phase 2 plan | §19 |
| Security | §20 |
| Testing and quality gates | §21 |
| Implementation roadmap | §22 |
| Risks and required spikes | §23 |
| Appendices | §A–§C |

### Glossary

| Term | Meaning |
|---|---|
| **World space** | The page's infinite 2D coordinates, y-down, 1 unit = 1 CSS px at zoom 1 |
| **Math space** | Coordinates of a Plane, y-up, in mathematical units |
| **Item** | A top-level object on a page with a z-order: stroke, shape, text, formula, image, plane, scene3d, frame, group |
| **Plane** | An item hosting a 2D coordinate system. All 2D math lives in a plane, possibly the page's unbounded default plane |
| **Scene3D** | An item hosting a 3D coordinate system and solids |
| **MathNode** | A persisted semantic math object: slider, function, point, line, solid, measurement |
| **Math Graph** | The reactive dependency graph built from MathNodes |
| **Value** | The computed, non-persisted result of evaluating a MathNode |
| **Record** | Any persisted entity in the document store |
| **Patch / Op** | A serialized change to one or more records |
| **Binding** | The semantic meaning of a snap, e.g. "midpoint of AB", which turns into a dependent MathNode |
| **Wet ink** | A stroke in progress, drawn on the low-latency layer before commit |

---

## 1. Product Scope

### 1.1 Goals

1. Feel as fast and direct as pen on a board, with no perceptible ink lag.
2. Make mathematics *live*: changing a slider or dragging a point updates everything that depends on it.
3. Make precision the default in geometry: objects keep their relationships when moved.
4. Keep the document format durable and portable across desktop, web, tablet, and cloud.
5. Work completely offline. No feature in Phase 1 may need a network connection.

### 1.2 Non-goals

- General-purpose diagramming: no flowchart libraries, sticky-note workflows, or org charts.
- Real-time multi-cursor collaboration in Phase 1 or 2. The design does not preclude it (§19.5).
- Full CAD: no general constraint solving in Phase 1 (ADR-007).
- Non-convex polyhedra and boolean solid modelling in Phase 1.
- Replacing a full CAS. SymPy's coverage is the accepted ceiling.

### 1.3 Users and primary scenarios

| Scenario | Key features |
|---|---|
| Tutor explains function transformations live | Sliders, presets, plots, pen annotations, laser pointer |
| Teacher proves a geometry theorem | Snap-built construction, dragging to show invariance, step-by-step replay |
| Student works stereometry problems | 3D solids, cutting plane through three points, true-shape section |
| Self-study of calculus | CAS panel, step-by-step integrals, tangent lines, Riemann sums |

### 1.4 Quality targets

These are acceptance gates, measured on the reference machine (a mid-range Windows 11 laptop with integrated GPU, 1080p–1440p).

| Metric | Target |
|---|---|
| Pen input to pixel on wet layer | ≤ 1 frame of app-side work (≤ 16 ms at 60 Hz); no dropped samples |
| Pan and zoom | 60 fps on a page with 10,000 strokes and 200 other items |
| Slider drag to updated plot (5 explicit curves) | ≤ 33 ms |
| Slider drag to updated plot (1 implicit curve) | ≤ 100 ms |
| Dragging a free point with 500 dependent nodes | ≤ 8 ms graph evaluation per frame |
| Snap query on pointer move | ≤ 2 ms at 1,000 nodes |
| Cold start to usable blank board | ≤ 2 s |
| Open a board with 10,000 strokes | ≤ 1.5 s |
| Maximum data loss on crash | ≤ 500 ms of work |
| First CAS result after launch | ≤ 10 s, with a visible loading state; never blocks the UI |
| Idle CPU with no animation running | ≈ 0% (no continuous render loop) |

---

## 2. Decision Log

Each row is binding until superseded. Changes append a new row; existing rows are not rewritten.

| ID | Decision | Rejected alternatives | Why |
|---|---|---|---|
| ADR-001 | **Tauri 2 shell over a TypeScript core** | Electron; native Qt/C++; Flutter | Small binary. The web core is reusable for web and tablet. WebView2 is Chromium-based, so Windows behavior is close to Chrome. Rust stays a thin I/O layer |
| ADR-002 | **Canvas 2D for the board, WebGL2 only for 3D** | Full WebGL/WebGPU renderer; PixiJS; Konva | Canvas 2D is GPU-accelerated in Chromium and gives paths, text, clipping, and blending cheaply. Tiling supplies scale. Far less custom shader work |
| ADR-003 | **Engine core is framework-free; React is only the chrome** | Rendering items as React or SVG nodes | React reconciliation is too slow and too indirect for pointer-rate updates |
| ADR-004 | **Normalized record store with patches, not a CRDT library** | Yjs; Automerge; Loro | The requirement is multi-device sync, not co-editing. All meaningful fields are atomic (a formula is replaced whole), so field-level LWW is sufficient. Plain objects keep hot paths fast and code simple. See §19.5 for the revisit trigger |
| ADR-005 | **One Reactive Math Graph spans sliders, functions, 2D geometry, and 3D** | Separate systems per feature | "Circle radius = a", "point on f(x)", and "tangent at a moving point" need one dependency model. Undo, serialization, and history all come from one mechanism |
| ADR-006 | **All math lives in a Plane or Scene3D item** | Geometry as loose page objects | One coordinate-transform path, one hit-test path, one z-order rule. Free page geometry goes in an unbounded default plane |
| ADR-007 | **Constructive dependency model, no general constraint solver** | planegcs/CAD-style solver | Deterministic. Matches how maths is taught. The step-by-step history is simply graph order. "Exact length/angle" is expressed by constructive nodes |
| ADR-008 | **Snaps produce semantic bindings** | Snaps as coordinates only | Snapping to a midpoint must create a real Midpoint dependency, or precision is lost after the first drag |
| ADR-009 | **Custom expression language and parser** | math.js; Compute Engine as parser | Full control over implicit multiplication and parameter inference, one stable AST, and fast compiled evaluation with interval support |
| ADR-010 | **Closure-tree compilation, no `eval`/`new Function`** | JS codegen; WASM codegen | Keeps CSP free of `unsafe-eval`. Fast enough for budgets: closures run in workers and only need thousands of samples per frame. `CompiledFn` hides the strategy |
| ADR-011 | **Two-tier CAS: built-in light symbolics plus SymPy on Pyodide** | Giac WASM (GPL-3); JS-only CAS; Python sidecar | SymPy is broad and BSD-licensed, and Pyodide runs the same on desktop and web. Differentiation stays in `expr` so plots never wait on CAS load |
| ADR-012 | **MathJax for board rendering, MathLive for input** | KaTeX HTML on board; MathLive everywhere | SVG paths flatten to `Path2D`, giving crisp zoom, theme recoloring, and true vector export with no HTML overlay |
| ADR-013 | **A board file is one SQLite database** (`.dvizh`) | Zip of JSON; loose folder | Crash-safe incremental writes, built-in blob storage, portable single file |
| ADR-014 | **Rust layer knows nothing about the document** | Domain logic in Rust | Stores opaque bytes, so web and tablet adapters remain trivial |
| ADR-015 | **MessagePack for records and ops** | JSON | Stroke points are binary; a compact binary codec avoids base64 |
| ADR-016 | **Two 3D render modes: shaded (three.js) and line-art diagram (Canvas 2D)** | Shaded only | Math textbooks use line art with dashed hidden edges. Line art also gives vector export |
| ADR-017 | **`apps/web` exists from M3 as a test harness** | Add web in Phase 2 | Enforces platform decoupling continuously and enables Playwright end-to-end tests |
| ADR-018 | **Exact cross-sections are computed analytically** | Mesh/stencil clipping as the source of truth | Polygons, conics, areas, and true shapes must be mathematically exact. Stencil clipping is display-only |
| ADR-019 | **Math graph runs on the main thread; plot sampling runs in workers** | Everything in workers | Geometry must update synchronously with the pointer. Only sampling is expensive, and it is cancellable |
| ADR-020 | **Drawing contracts live in a pure `@dvizh/draw` package** | Node drawers in `render`; `graph` depending on `render` | Node kinds and item definitions both draw. A shared interface package below them keeps "add a kind in one place" true without a dependency cycle |
| ADR-021 | **View state is persisted but not undoable** (`origin: 'view'`) | Undoable camera changes; device-local view | Reopening a board should restore each plane and 3D scene as left, but Ctrl+Z must not step through pan and orbit gestures |
| ADR-022 | **Spike S4 passed: raw IPC carries a 50 MB snapshot; no chunked fallback** | Rust streaming chunks over a Tauri channel | Measured in the real desktop app (debug build, Windows 11): 50 MB written through `writeSnapshot` in 854 ms on average (60 MB/s, includes the SQLite write) and read through `loadState` in 564 ms (89 MB/s), 5 rounds, SHA-256 identical both ways. The page stayed responsive: the longest gap between 10 ms timer ticks was 49 ms up and 11 ms down. Re-measure on a release build if snapshots grow beyond this size |
| ADR-024 | **Selection handles are generic on the selection frame; `ItemDef` gains `localBox`, `outline`, and `onResize` instead of `handles`** | Per-item `handles(item): Handle[]` | Every resizable item type gets the same eight resize handles plus a rotate handle on its own rotated frame, and a multi-select uses one world-aligned frame. Items only describe their local box, an outline for lasso tests, and how a resize patches their props (strokes rewrite `points` and `bounds` together). Added in M07b |

---

## 3. Technology Stack

**Version policy.** M0 MUST install the latest stable release of each line below and commit `pnpm-lock.yaml` and `Cargo.lock`. Versions were sampled in late 2026 and may have moved. Pre-1.0 packages (MathLive) MUST be pinned exactly.

### 3.1 Runtime

| Concern | Choice | License | Notes |
|---|---|---|---|
| Desktop shell | Tauri 2.x (2.11 seen) | MIT/Apache-2.0 | Rust, WebView2 on Windows |
| Language | TypeScript 5.x, `strict`, `noUncheckedIndexedAccess` | Apache-2.0 | |
| Native language | Rust stable | MIT/Apache-2.0 | Shell only |
| UI framework | React 19 | MIT | Chrome only (ADR-003) |
| UI state | Zustand (vanilla stores) | MIT | |
| UI primitives | Radix UI + Tailwind CSS 4 + lucide icons | MIT/ISC | |
| Math input | MathLive (0.10x, pin exact) | MIT | `<math-field>` web component |
| TeX rendering | MathJax 4.x (`@mathjax/src`) | Apache-2.0 | SVG output in worker |
| 3D rendering | three.js | MIT | Shaded mode only |
| CAS | SymPy + mpmath on Pyodide (314.x seen; new Python-aligned versioning) | BSD / MPL-2.0 | Bundled locally, lazy-loaded |
| Ink outline | perfect-freehand | MIT | Wrapped behind `ink` |
| Spatial index | rbush | MIT | |
| Validation | Zod 4 | MIT | Boundaries; dev-mode transactions |
| Serialization | msgpackr | MIT | |
| Worker RPC | Comlink | Apache-2.0 | |
| Z-order keys | fractional-indexing | CC0 | |
| IDs | ulid | MIT | |
| PDF export | jsPDF + svg2pdf.js | MIT | |
| PDF import | pdf.js (`pdfjs-dist`) | Apache-2.0 | Worksheets as background images |
| i18n | i18next | MIT | English first; every string through `t()` |
| Local DB (desktop) | SQLite via `rusqlite` (`bundled`) | MIT / public domain | |

### 3.2 Build and quality

| Concern | Choice |
|---|---|
| Package manager | pnpm workspaces |
| Bundler | Vite |
| Unit tests | Vitest + fast-check |
| Browser and E2E tests | Playwright against `apps/web` |
| Lint/format | ESLint + Prettier |
| Boundary enforcement | dependency-cruiser |
| Rust checks | `cargo fmt`, `cargo clippy -D warnings`, `cargo test` |

### 3.3 Prerequisites on the development machine

A check of this machine found no `node`, `pnpm`, `rustc`, or `cargo` on PATH. Only Python 3.12 is present, and the app does not use it at runtime. M0 MUST install:

- Node.js current LTS, and pnpm via Corepack
- Rust via `rustup` (MSVC toolchain)
- Visual Studio Build Tools with "Desktop development with C++"
- WebView2 Runtime (normally preinstalled on Windows 11; verify)

---

## 4. System Overview

### 4.1 Layered architecture

```
┌───────────────────────────────────────────────────────────────────┐
│ apps/desktop (Tauri)                 apps/web (harness, Phase 2)  │  Composition roots
├───────────────────────────────────────────────────────────────────┤
│ @dvizh/ui  React chrome: toolbars, panels, algebra, CAS, dialogs  │  Presentation
├───────────────────────────────────────────────────────────────────┤
│ @dvizh/engine  BoardEngine facade: tools, input, selection,       │  Application
│                camera, commands, hit-testing, interaction         │
│ @dvizh/io      export / import                                    │
├──────────────────────┬──────────────────────┬─────────────────────┤
│ @dvizh/render        │ @dvizh/render3d      │ @dvizh/snap         │  Scene services
├──────────────────────┴──────────────────────┴─────────────────────┤
│ @dvizh/graph   @dvizh/plot   @dvizh/cas   @dvizh/tex   @dvizh/ink │  Domain services
│ @dvizh/store                                                      │
├───────────────────────────────────────────────────────────────────┤
│ @dvizh/expr    @dvizh/geom2d    @dvizh/geom3d    @dvizh/draw      │  Pure kernels, contracts
├───────────────────────────────────────────────────────────────────┤
│ @dvizh/units   @dvizh/schema                                      │  Foundations
└───────────────────────────────────────────────────────────────────┘
   Ports: @dvizh/platform    Adapters: @dvizh/platform-tauri, -web
```

### 4.2 Thread topology

| Thread | Runs | Must never |
|---|---|---|
| **Main** | React, input, tools, DocStore, Math Graph, snap, Canvas 2D, three.js | Run plot sampling, MathJax, or CAS |
| **Plot worker pool** (2 workers) | `plot` sampling; a compiled-expression cache per worker | Touch the store |
| **TeX worker** (1) | MathJax typesetting, glyph-run extraction | |
| **CAS worker** (1) | Pyodide + SymPy, lazy | Hold any Tauri access; assume it can be terminated at any time |
| **Rust** | SQLite, file system, dialogs, window lifecycle | Parse document contents |

Workers MUST be spawned through `@dvizh/platform` and accessed through typed Comlink wrappers. `SharedArrayBuffer` MUST NOT be required, so the app needs no COOP/COEP headers on any platform.

### 4.3 Primary data flows

**A. Pen stroke**

```
PointerEvent → InputPipeline (coalesced samples, palm rejection)
  → PenTool → wet layer draw (same frame)
  → pointerup: Transaction{put stroke}
  → DocStore patch → SpatialIndex update, tile invalidation
  → next frame: stroke in static layer, wet layer cleared
  → debounce 300 ms → StoragePort.appendOps
```

**B. Slider drag**

```
Slider drag → Transaction{update param.value} (interaction-grouped)
  → MathGraph: mark dependents dirty, topo-order re-evaluate (sync)
  → geometry Values fresh → hot items redraw this frame
  → plot nodes: PlotScheduler posts jobs (one in flight per node, newest pending)
  → workers return Float32Array polylines (transferred)
  → redraw; the previous polyline is shown until then
```

**C. Precision construction**

```
Pointer move → SnapEngine.query(context) → SnapResult{point, binding, glyph}
  → overlay layer shows glyph and guide
  → pointer down/up → SegmentTool → materializeBinding(tx, binding) for each end
  → Transaction{put pt.midpoint, put pt.free, put ln.through2}
  → graph evaluates; plane item redraws
```

**D. CAS command**

```
CAS panel → expr.parse → CasRequest{op, AST}
  → CAS worker: AST → SymPy objects by table (no string eval)
  → SymPy result → AST JSON + LaTeX
  → cell stored as record → "Insert" creates Formula item or func node
```

---

## 5. Monorepo Structure

```
dvizh-board/
├─ ARCHITECTURE.md
├─ CLAUDE.md                     # Short implementation rules, generated in M0
├─ package.json  pnpm-workspace.yaml  tsconfig.base.json  .dependency-cruiser.cjs
├─ apps/
│  ├─ desktop/                   # Tauri app
│  │  ├─ src/main.tsx            # Composition root with platform-tauri
│  │  ├─ public/pyodide/         # Generated at build time, git-ignored
│  │  └─ src-tauri/
│  │     ├─ src/{main,lib,commands,board_db,errors}.rs
│  │     ├─ capabilities/default.json
│  │     └─ tauri.conf.json
│  └─ web/
│     └─ src/main.tsx            # Composition root with platform-web
├─ packages/
│  ├─ units/  schema/
│  ├─ expr/  geom2d/  geom3d/  draw/
│  ├─ store/  graph/  plot/  cas/  tex/  ink/
│  ├─ render/  render3d/  snap/
│  ├─ engine/  io/
│  ├─ ui/
│  └─ platform/  platform-tauri/  platform-web/
├─ assets/                       # Fonts, preset catalog JSON, theme tokens
├─ e2e/                          # Playwright tests
├─ bench/                        # Performance scenarios
└─ scripts/                      # Pyodide vendoring, packaging
```

### 5.1 Package contract

| Package | Responsibility | May depend on (internal) | Browser APIs? |
|---|---|---|---|
| `units` | Length/angle units, conversion, formatting | — | No |
| `schema` | Record types, Zod schemas, IDs, migrations, color tokens | `units` | No |
| `expr` | Lexers, parser, AST, printers, compile, differentiate, numeric solvers | `units` | No |
| `geom2d` | Primitives, intersections, tangents, projections, the `SnapFeature` data type | — | No |
| `geom3d` | Solids, tessellation, sections, projection, hidden lines, nets | — | No |
| `draw` | Interfaces and data only: `DrawContext`, `PathData`, `GlyphRun`, `TextRun`, `ImageRef`, resolved styles, `PlaneRenderContext` | `geom2d` | No |
| `store` | DocStore, transactions, patches, undo, HLC, op log, query helpers | `schema` | No |
| `plot` | Curve/implicit/inequality samplers, worker entry | `expr` | Worker only |
| `graph` | MathGraph, Value types, node-kind registry, all node kinds | `schema`, `store`, `expr`, `geom2d`, `geom3d`, `draw`, `units` | No |
| `cas` | `CasProvider`, Pyodide worker, Python bridge | `expr`, `platform` | Worker only |
| `tex` | MathJax worker, typesetting into `GlyphRun`, cache | `draw`, `platform` | Worker only |
| `ink` | Stroke codec, smoothing, outline, erase splitting | `geom2d`, `draw` | No |
| `render` | Backends, camera math, layers, tiles, item drawers, `ItemDef` registry | `schema`, `store`, `graph`, `geom2d`, `geom3d`, `draw`, `ink`, `tex` | Yes |
| `render3d` | Shared WebGL renderer, scene sync, snapshot cache | `graph`, `geom3d` | Yes |
| `snap` | Candidates, scoring, bindings, feature index | `graph`, `geom2d`, `schema`, `store` | No |
| `engine` | BoardEngine, tools, input, selection, commands, plot scheduling | everything above except `io`, `ui` | Yes |
| `io` | PNG/SVG/PDF/TikZ export, image/PDF import | `schema`, `store`, `render`, `tex`, `platform` | Yes |
| `platform` | Port interfaces only | `schema` (types) | No |
| `platform-tauri` | Port adapters over Tauri IPC | `platform` | Yes |
| `platform-web` | Port adapters over IndexedDB/OPFS | `platform` | Yes |
| `ui` | React app | `engine`, `io`, `cas`, `schema`, `expr`, `platform` (types) | Yes |

**Rules**

1. Dependencies point only downward. Violations fail `pnpm check` through dependency-cruiser.
2. `units`, `schema`, `expr`, `geom2d`, `geom3d`, `draw`, `store`, `graph`, `snap`, and `ink` MUST run in plain Node with no DOM. `tsconfig` for these packages excludes the `DOM` lib.
3. Only `platform-*` and `apps/*` may import `@tauri-apps/*`.
4. Only `render3d` may import `three`. Only `tex` may import MathJax. Only `cas` may import Pyodide. Only `ui` may import `react` or `mathlive`.
5. Each package exports one `src/index.ts`. Deep imports are forbidden.
6. `ui` MUST NOT write to DocStore. It calls `engine` commands.
7. Same-layer services do not import each other. `engine` wires them at the composition root through two injected interfaces:
   - `render` declares `SceneSnapshotProvider`, implemented by `render3d`, which supplies the bitmap for an inactive shaded scene.
   - `snap` accepts an `itemFeatures(item): SnapFeature[]` callback, which `engine` backs with `ItemDef.snapFeatures`.

---

## 6. Data Model

All persisted state is a flat map of **records**, keyed by ID. Records reference each other by ID and never nest other records. Records are immutable: updates replace the object, so reference equality works as a change check.

### 6.1 Identifiers

```ts
type Id<P extends string> = `${P}:${string}`;   // Prefix + ULID, e.g. "item:01JC..."
type BoardId = Id<'board'>;  type PageId = Id<'page'>;  type ItemId = Id<'item'>;
type NodeId  = Id<'node'>;   type CellId = Id<'cell'>;  type BlobHash = `sha256:${string}`;
type FractionalIndex = string;
```

### 6.2 Shared types

```ts
// Theme-aware color. Tokens resolve per theme, so "default ink" stays visible on dark boards.
type ColorRef =
  | { token: 'ink.default' | 'ink.red' | 'ink.blue' | 'ink.green' | 'ink.orange'
           | 'ink.purple' | 'highlight.yellow' | 'highlight.green' | 'highlight.pink'
           | 'plot.1' | 'plot.2' | 'plot.3' | 'plot.4' | 'plot.5' | 'plot.6' }
  | { rgba: `#${string}` };   // #RRGGBBAA, used verbatim in every theme

interface StrokeStyle { color: ColorRef; width: number; dash: 'solid'|'dashed'|'dotted'; opacity: number }
interface FillStyle   { color: ColorRef | null; opacity: number; hatch?: 'none'|'diagonal'|'cross' }
```

### 6.3 Container records

```ts
interface BoardRecord {
  id: BoardId; typeName: 'board';
  title: string; createdAt: number;
  pageOrder: PageId[];            // Atomic list; LWW is acceptable for page ordering
  settings: {
    angleMode: 'rad' | 'deg';     // How trig functions interpret plain numbers
    defaultUnit: LengthUnit;      // Display default for measurements
    decimals: number;
    exprParserVersion: number;
  };
}

interface PageRecord {
  id: PageId; typeName: 'page'; boardId: BoardId;
  title: string;
  background: PageBackground;
  defaultPlaneId: ItemId | null;  // Unbounded plane, created lazily on first geometry use
}

interface PageBackground {
  pattern: 'blank' | 'grid' | 'graph' | 'dots' | 'isometric' | 'isoDots' | 'lined' | 'polar' | 'hex';
  spacing: number;                // World units
  subdivisions: number;           // e.g. 5 for graph paper
  theme: 'light' | 'dark' | 'chalkboard';
  colorOverride: ColorRef | null;
  patternColorOverride: ColorRef | null;
}
```

### 6.4 Items

```ts
interface ItemBase<T extends string, P> {
  id: ItemId; typeName: 'item'; type: T;
  pageId: PageId;
  parentId: PageId | ItemId;      // Page, or a group/frame item
  index: FractionalIndex;         // Z-order among siblings
  x: number; y: number;           // World position of the local origin
  rotation: number;               // Radians
  opacity: number;
  locked: boolean;
  props: P;
}

type StrokeItem = ItemBase<'stroke', {
  tool: 'pen' | 'highlighter';
  style: StrokeStyle;
  pressureEnabled: boolean;
  points: Uint8Array;             // Little-endian Float32 triples (x, y, pressure), local to (x, y)
  bounds: [number, number, number, number];   // Local bbox, cached at commit
}>;

type ShapeItem = ItemBase<'shape', {
  kind: 'line' | 'arrow' | 'doubleArrow' | 'rect' | 'roundRect' | 'ellipse'
      | 'triangle' | 'rightTriangle' | 'regularPolygon' | 'polyline';
  w: number; h: number;
  sides?: number;                 // regularPolygon
  points?: [number, number][];    // polyline, line, arrow
  stroke: StrokeStyle; fill: FillStyle;
}>;

type TextItem = ItemBase<'text', {
  content: string;                // Plain text; `$...$` is inline math; `{{expr}}` is a live value
  fontSize: number; fontFamily: 'sans' | 'serif' | 'mono' | 'hand';
  color: ColorRef; align: 'left' | 'center' | 'right';
  width: number | null;           // null = auto width
}>;

type FormulaItem = ItemBase<'formula', {
  latex: string; fontSize: number; color: ColorRef;
  linkedNodeId: NodeId | null;    // Bidirectional link with a function or expression node
}>;

type ImageItem = ItemBase<'image', {
  blob: BlobHash; w: number; h: number; naturalW: number; naturalH: number;
  crop: [number, number, number, number] | null;
}>;

type PlaneItem = ItemBase<'plane', {
  bounded: boolean;               // false = page default plane: no frame, fills the page
  w: number; h: number;           // Ignored when unbounded
  view: { cx: number; cy: number; unitsPerPxX: number; unitsPerPxY: number };
  axes: { x: AxisConfig; y: AxisConfig; showOrigin: boolean; equalAspect: boolean };
  grid: { mode: 'none'|'lines'|'dots'|'polar'; major: 'auto'|number; minor: number; style: StrokeStyle };
  measurement: { unit: LengthUnit; unitsPerMathUnit: number };
  frame: { visible: boolean; background: ColorRef | null };
}>;

interface AxisConfig {
  visible: boolean; label: string;
  scale: 'linear' | 'log';
  step: 'auto' | number;
  tickFormat: 'decimal' | 'fraction' | 'piMultiple' | 'degrees' | 'scientific';
  showNumbers: boolean; showArrow: boolean;
}

type Scene3DItem = ItemBase<'scene3d', {
  w: number; h: number;
  camera: {
    projection: 'orthographic' | 'perspective' | 'cabinet';
    yaw: number; pitch: number; distance: number; target: [number, number, number];
  };
  renderMode: 'shaded' | 'diagram';
  showAxes: boolean; showGridFloor: boolean;
  hiddenEdges: 'dashed' | 'hidden' | 'solid';
}>;

type FrameItem = ItemBase<'frame', { w: number; h: number; title: string; slideOrder: number | null }>;
type GroupItem = ItemBase<'group', Record<string, never>>;

type Item = StrokeItem | ShapeItem | TextItem | FormulaItem | ImageItem
          | PlaneItem | Scene3DItem | FrameItem | GroupItem;
```

**Coordinate mapping.** For a plane:

- Bounded: `worldPx = item.transform * ((mx - cx)/unitsPerPxX + w/2, -(my - cy)/unitsPerPxY + h/2)`
- Unbounded: same formula with `w = h = 0` and identity item transform

Y is flipped between math and world space. All conversions MUST go through `PlaneTransform` in `render`.

### 6.5 MathNodes

```ts
interface MathNodeBase<K extends string, D> {
  id: NodeId; typeName: 'node'; kind: K;
  pageId: PageId;                 // Name scope: names are unique within a page
  hostId: ItemId | null;          // Plane or Scene3D that draws it; null = non-visual
  name: string | null;            // "A", "f", "a_1"
  order: FractionalIndex;         // Construction order; a topological order of the graph
  def: D;                         // Definition; every field is a NodeInput or plain config
  style: NodeStyle;
  visible: boolean;
}

// How a definition refers to values. Numeric inputs can be literals or expressions.
type NodeInput =
  | { t: 'ref';  id: NodeId }
  | { t: 'expr'; src: string }    // LaTeX; may name other nodes, e.g. "2a+1"
  | { t: 'num';  v: number; unit?: AnyUnit };

interface NodeStyle {
  stroke: StrokeStyle; fill: FillStyle;
  pointShape: 'dot' | 'cross' | 'ring' | 'hidden';
  pointSize: number;
  label: { show: boolean; mode: 'name' | 'nameValue' | 'value' | 'custom'; custom?: string;
           offset: [number, number] };
}
```

**Node kind catalog.** Each kind has one definition in `@dvizh/graph` (§9.2).

| Group | Kinds | Definition inputs |
|---|---|---|
| Scalar | `param` | `value, min, max, step, unit?, anim` (mode off, loop, or bounce, plus speed) |
| | `expr` | `src` |
| Functions | `fn.explicit` (`y=f(x)`, `x=f(y)`), `fn.parametric`, `fn.polar`, `fn.implicit`, `fn.inequality`, `fn.sequence`, `fn.derivative`, `fn.integralArea` | source LaTeX, domain, variable |
| Points | `pt.free`, `pt.expr`, `pt.onObject`, `pt.midpoint`, `pt.intersection`, `pt.foot`, `pt.tangency`, `pt.polarFrom`, `pt.center` | refs, `t`, `rootIndex`, distance and angle inputs |
| Triangle centers | `pt.centroid`, `pt.incenter`, `pt.circumcenter`, `pt.orthocenter` | three point refs or polygon ref |
| Lines | `ln.through`, `ln.parallel`, `ln.perpendicular`, `ln.perpBisector`, `ln.angleBisector`, `ln.tangent` | refs, `extent` (line, ray, or segment), `branch` |
| Curves | `cir.centerPoint`, `cir.centerRadius`, `cir.threePoints`, `arc.center`, `arc.threePoints`, `conic.fivePoints`, `conic.foci` | refs, radius input |
| Polygons | `poly.points`, `poly.regular` | ordered refs, or center/vertex/sides |
| Transforms | `xf.translate`, `xf.rotate`, `xf.reflect`, `xf.dilate` | source ref plus parameters |
| Measures | `m.distance`, `m.angle`, `m.length`, `m.perimeter`, `m.area`, `m.slope`, `m.radius` | refs |
| Annotations | `ann.angleMark`, `ann.rightAngle`, `ann.dimension`, `ann.equalTick`, `ann.parallelMark` | refs |
| 3D points | `p3.free`, `p3.vertex`, `p3.onEdge`, `p3.onFace`, `p3.midpoint` | refs, ratios |
| 3D lines/planes | `l3.through`, `pl.threePoints`, `pl.pointNormal`, `pl.equation`, `pl.parallelTo` | refs, normal, coefficients |
| Solids | `s.cube`, `s.box`, `s.prism`, `s.pyramid`, `s.tetrahedron`, `s.octahedron`, `s.dodecahedron`, `s.icosahedron`, `s.sphere`, `s.cylinder`, `s.cone`, `s.frustum` | dimensions as NodeInputs, transform |
| Sections | `sec.solidPlane`, `sec.flatten` | solid + plane; section + target plane |
| 3D measures | `m3.volume`, `m3.surfaceArea`, `m3.dihedral`, `m3.sectionArea`, `m3.distance` | refs |

### 6.6 CAS cells

```ts
interface CasCellRecord {
  id: CellId; typeName: 'cell'; pageId: PageId;
  index: FractionalIndex;
  op: CasOp; inputLatex: string; args: Record<string, string>;
  result: { latex: string; ast: unknown; steps?: CasStep[] } | { error: string } | null;
}
```

### 6.7 Record scopes

| Scope | Records | Undoable | In op log | Synced |
|---|---|---|---|---|
| `document` | board, page, item, node, cell | Yes | Yes | Yes |
| `session` | camera per page, selection, active tool, last style | No | No | No (stored in `meta`, device-local) |

---

## 7. Document Store

`@dvizh/store` is the single write path for document state.

### 7.1 API

```ts
class DocStore {
  get<T extends DocRecord>(id: T['id']): T | undefined;
  query: IndexedQueries;   // itemsByPage, childrenOf, nodesByPage, nodesByHost, ...

  transact<R>(fn: (tx: Tx) => R, opts?: TxOptions): R;
  mark(label: string): MarkId;          // Starts an interaction group
  squashToMark(id: MarkId): void;       // Makes everything since the mark one undo step
  bailToMark(id: MarkId): void;         // Cancels an interaction (Esc)

  undo(): void; redo(): void;
  canUndo: boolean; canRedo: boolean;

  subscribe(listener: (batch: PatchBatch) => void): Unsubscribe;
  subscribeRecord(id: string, listener: () => void): Unsubscribe;

  applyRemote(ops: Op[]): void;         // Phase 2 entry point; bypasses undo
  loadSnapshot(s: Snapshot): void;
  getSnapshot(): Snapshot;
}

interface Tx {
  put(record: DocRecord): void;
  update<T extends DocRecord>(id: T['id'], patch: ShallowPatch<T>): void;
  updateProps(id: ItemId, patch: Partial<Item['props']>): void;
  remove(id: string): void;
}

interface TxOptions { origin?: 'user' | 'undo' | 'view' | 'remote' | 'system' | 'migration'; label?: string }
```

### 7.2 Operations

```ts
type Op =
  | { o: 'put';    id: string; rec: DocRecord; hlc: Hlc }
  | { o: 'set';    id: string; path: FieldPath; val: unknown; hlc: Hlc }
  | { o: 'remove'; id: string; hlc: Hlc };

type FieldPath = string;          // Top-level field or `props.<name>` / `def.<name>` / `style.<name>`
type Hlc = string;                // `${wallMs}-${counter}-${actorId}`, lexicographically ordered
```

**Rules**

1. Field granularity stops at one level inside `props`, `def`, and `style`. Larger values, such as `points`, change atomically.
2. Each transaction becomes a batch of ops under a single `txId`, and persists atomically.
3. Undo and redo MUST produce new forward ops. The log never rewinds, so sync stays simple.
4. History entries store inverse ops, captured when the transaction commits.
5. Only `user`-origin transactions enter the undo stack. Work a user action triggers automatically, such as creating a default plane, MUST join that action's transaction so one undo reverses both. `system` is reserved for work with no user action behind it, such as load-time repair.
   `view` covers `PlaneItem.props.view` and `Scene3DItem.props.camera` only: these writes are persisted and synced but never undoable (ADR-021).
6. Undo history is per board session and is not persisted.
7. Undoing an action on another page switches to that page first.

### 7.3 Interaction grouping

Drags write through the store at frame rate so all subscribers stay correct:

```ts
const m = store.mark('drag');
// on each pointer move
store.transact(tx => tx.update(pointId, { def: nextDef }));
// on pointer up
store.squashToMark(m);    // One undo step; ops coalesced per record+field
// on Escape
store.bailToMark(m);
```

The persistence queue coalesces by `(record, field)`, keeping only the latest value in the pending batch.

### 7.4 Referential integrity

The store does not enforce cross-record integrity, because remote merges can legally produce dangling references. Consumers MUST tolerate them:

- A node whose input ref is missing evaluates to `undef('missing-dep')`.
- An item whose parent is missing renders under the page.
- `validateBoard()` runs on load and reports problems without crashing. It repairs only what is unambiguous.

User-facing deletion cascades explicitly: deleting a node asks the graph for dependents, and the command deletes them in one transaction after confirming when they are not trivially derived.

---

## 8. State Management

| Tier | Holds | Owner | Persistence | React access |
|---|---|---|---|---|
| **Document** | Records | `DocStore` | SQLite, op log | Selector hooks |
| **Derived** | Values, spatial index, plot polylines, glyph runs, tessellations | `MathGraph`, `SceneIndex`, render caches | None; rebuilt | Selector hooks with version counters |
| **Session** | Camera, selection, tool, snap toggles, focused plane, replay step | `SessionStore` (Zustand vanilla, in `engine`) | Saved to board `meta`, debounced | `useSession(selector)` |
| **Transient interaction** | Active drag, snap candidate, wet stroke, marquee | Tool instances | None | Not exposed; drawn on overlay |
| **UI** | Open panels, dialogs, panel widths | `uiStore` (in `ui`) | Preferences | `useUi(selector)` |
| **Preferences** | Theme, shortcuts, default pen, autosave settings | `SettingsPort` | App config JSON | `usePrefs(selector)` |

**Rules**

1. Everything undoable lives in DocStore; nothing else does.
2. Derived state MUST be reproducible from the document alone.
3. React components read through `useSyncExternalStore`-based selectors, never by subscribing in effects.
4. Pointer-rate data MUST NOT flow through React state.
5. The engine exposes `engine.dispatch(commandId, args)`. UI buttons, shortcuts, the command palette, and tests all use it.

### 8.1 BoardEngine facade

```ts
class BoardEngine {
  readonly store: DocStore;
  readonly session: SessionStore;
  readonly graph: MathGraph;
  readonly commands: CommandRegistry;
  readonly tools: ToolManager;
  readonly camera: CameraController;
  readonly renderer: BoardRenderer;
  readonly snap: SnapEngine;
  readonly cas: CasProvider;

  constructor(deps: { platform: Platform; registries: Registries; board: BoardSession });
  mount(host: HTMLElement): void;
  unmount(): void;
  dispatch(id: CommandId, args?: unknown): Promise<void>;
  dispose(): Promise<void>;       // Flushes the persistence queue
}
```

In dev builds, `window.__dvizh = engine` is exposed for E2E tests and debugging.

---

## 9. Math Engine

### 9.1 Expression language — `@dvizh/expr`

#### AST

```ts
type Expr =
  | { k: 'num';   v: number; raw?: string }     // raw keeps "0.1" and exact input for CAS
  | { k: 'sym';   n: string }                   // Variable, parameter, or constant
  | { k: 'op';    op: Op; args: Expr[] }        // add mul pow neg div fact ...
  | { k: 'call';  fn: string; args: Expr[] }    // sin, f, ...
  | { k: 'pw';    cases: { cond: Expr; val: Expr }[]; otherwise: Expr | null }
  | { k: 'rel';   ops: RelOp[]; args: Expr[] }  // Chains: 0 < x <= 1
  | { k: 'tuple'; args: Expr[] }                // (x, y)
  | { k: 'list';  args: Expr[] };
```

#### Pipeline

```
LaTeX  → latexLexer ─┐
                     ├→ tokens → Pratt parser → Expr → resolve(scope) → BoundExpr
ASCII  → asciiLexer ─┘                                       │
                                     ┌───────────────────────┼─────────────┐
                                     ▼                       ▼             ▼
                               compileFloat          compileInterval   differentiate
                                                                       printLatex / printAscii
```

Both lexers emit the same tokens, so there is exactly one grammar. `printLatex(parse(s))` MUST be stable after one round trip (property-tested).

#### Parsing rules (normative)

| Input | Parses as |
|---|---|
| `2x`, `2(x+1)`, `(x+1)(x-1)`, `x y` | Multiplication |
| `ab` | `a*b`, unless `ab` is a defined name (ASCII) or `\operatorname{ab}` (LaTeX) |
| `a_1`, `a_{max}`, `\alpha` | Single identifiers |
| `f(x)` | Call if `f` is a known function, otherwise `f*(x)` |
| `\sin x + 1` | `sin(x) + 1` |
| `\sin 2x` | `sin(2x)`: implicit argument takes the following multiplicative term |
| `\sin^2 x` | `(sin x)^2` |
| `\sin^{-1} x` | `arcsin(x)` |
| `2^3^4` | Right associative |
| `-x^2` | `-(x^2)` |
| `1/2x` (ASCII) | `(1/2)*x`; `\frac` is unambiguous |
| `\|x\|`, `\lfloor x \rfloor`, `\lceil x \rceil` | abs, floor, ceil |
| `n!` | factorial |
| `30°` | Angle literal, converted to radians |
| `\begin{cases}...\end{cases}`, `x<0 ? a : b` | Piecewise |
| `0 < x \le 1` | Chained relation |

Constants: `\pi`, `e`, `\tau`, `i`. Variables by role: `x`, `y` (cartesian), `t` (parametric), `\theta` (polar), `n` (sequence). Variables are determined by the definition's context, so a user may have a parameter `t` in an explicit function.

**Built-ins:** trig and inverse, hyperbolic and inverse, `sqrt`, `\sqrt[n]`, `exp`, `ln`, `log`, `log_b`, `abs`, `sign`, `floor`, `ceil`, `round`, `min`, `max`, `mod`, `gcd`, `lcm`, `nCr`, `nPr`, `\sum`, `\prod`, `erf`, `gamma`, normal pdf/cdf.

**Name resolution.** Unknown identifiers return `UnresolvedSymbol` diagnostics. The UI offers to create a slider for each (§13.2).

#### Compilation (ADR-010)

```ts
type FloatFn    = (env: Float64Array) => number;
interface IntervalFn { (envLo: Float64Array, envHi: Float64Array, out: Float64Array): void }
                                 // Writes [lo, hi, defFlag] without allocating

interface CompiledFn {
  slots: Map<string, number>;    // Name → env index; varies only when structure changes
  float: FloatFn;
  interval: IntervalFn;
  hash: string;                  // Canonical AST hash for worker caches
}

function compile(expr: BoundExpr, variables: string[]): CompiledFn;
```

**Requirements**

- Parameters are env slots, so slider changes never recompile.
- Constant subexpressions fold at compile time.
- Float closures MUST NOT allocate per call.
- Interval evaluation tracks definedness (`def`: defined, undefined, partial), which is what distinguishes `1/x` at 0 and `sqrt(x)` for negative x. It MUST handle periodic functions, division through zero, and even/odd powers correctly.

#### Light symbolics

Included in `expr`, always available:

- `differentiate(expr, var)`, with optional rule trace for step display
- `simplifyBasic`: constant folding, identities (`x+0`, `x*1`, `x^1`), like-term collection
- `substitute`, `freeSymbols`, `renameSymbol`

#### Numerics

`brentRoot`, `bisectAll` (all roots in an interval), `simpson`/adaptive quadrature, `numericDerivative`, and `goldenMinimize` for extrema.

### 9.2 Reactive Math Graph — `@dvizh/graph`

#### Values

```ts
type Value =
  | { t: 'undef'; reason: UndefReason }
  | { t: 'num'; v: number; unit?: AnyUnit }
  | { t: 'pt'; x: number; y: number }
  | { t: 'line'; p: Vec2; d: Vec2; extent: 'line'|'ray'|'segment'; len?: number }
  | { t: 'circle'; c: Vec2; r: number }
  | { t: 'arc'; c: Vec2; r: number; a0: number; a1: number }
  | { t: 'conic'; m: ConicMatrix }
  | { t: 'poly'; pts: Vec2[]; closed: boolean }
  | { t: 'fn'; form: FnForm; compiled: CompiledFn; env: Float64Array }
  | { t: 'pt3'; v: Vec3 } | { t: 'line3'; p: Vec3; d: Vec3; extent: Extent }
  | { t: 'plane3'; n: Vec3; d: number }
  | { t: 'solid'; solid: Solid }
  | { t: 'section'; section: SectionResult };

type UndefReason = 'no-intersection' | 'parallel' | 'out-of-domain' | 'missing-dep'
                 | 'cycle' | 'parse-error' | 'unresolved-symbol' | 'dep-undefined';
```

#### Node-kind registry

```ts
interface NodeKindDef<N extends MathNode = MathNode> {
  kind: N['kind'];
  schema: ZodType<N['def']>;
  dependencies(def: N['def'], scope: NameScope): NodeId[];
  evaluate(def: N['def'], ctx: EvalContext): Value;
  draw?(value: Value, node: N, dc: DrawContext, rc: PlaneRenderContext): void;
  features?(value: Value, node: N): SnapFeature[];   // For snap
  hitDistance?(value: Value, p: Vec2): number;
  describe(node: N, i18n: Describer): string;        // Construction-history text
  rebind?(def: N['def'], rename: Map<string, string>): N['def'];
}
```

New math objects are added by registering a definition; `graph` core does not change.

#### Evaluation algorithm

```
on PatchBatch:
  for each changed node:
    if definition or names changed: rebuild its dep edges (incremental)
    mark node dirty
  dirty* := dirty ∪ descendants(dirty)
  for node in topological order restricted to dirty*:
    inputs := values of deps
    if any required input is undef: value := undef('dep-undefined')
    else value := kind.evaluate(def, ctx)
    if value equals old value within tolerance: prune descendants not otherwise dirty
    publish value, bump node version
  emit GraphChange{changedNodeIds, version}
```

**Requirements**

- O(affected nodes) per change. A full rebuild happens only on load.
- **Undefined is a normal state**: objects disappear when undefined and reappear when defined, retaining identity.
- Cycles are rejected on the local edit path with a user-visible error. On the merge path, all nodes in the strongly connected component become `undef('cycle')`.
- Expression sources are parsed once and cached by string. `compile` results are cached by AST hash.
- Renaming a node rewrites dependents' sources through `renameSymbol` and `printLatex`, in one transaction.

#### Root selection and continuity

Intersections with several solutions are the classic dynamic-geometry problem.

- Roots have a deterministic order: along the first object's direction parameter (line) or by increasing angle (circle). `rootIndex` is persisted.
- During a drag, `ContinuityTracker` (non-persisted) reassigns roots to the nearest previous solution, so points do not jump when they cross the sort boundary. On commit, `rootIndex` is rewritten to match.
- Same mechanism for `ln.tangent.branch`.

### 9.3 Plotting — `@dvizh/plot`

```ts
interface PlotJob {
  nodeId: NodeId; version: number;
  form: 'explicitY' | 'explicitX' | 'parametric' | 'polar' | 'implicit' | 'inequality' | 'sequence';
  astHash: string; ast?: Expr;     // AST sent only if the worker lacks the hash
  env: Float64Array;
  view: ViewRect; pxW: number; pxH: number;
  domain?: [number, number];
  axisScale?: { x: 'linear'|'log'; y: 'linear'|'log' };
}

interface PlotResult {
  nodeId: NodeId; version: number;
  polylines: { coords: Float32Array; starts: Uint32Array };  // View-center-relative
  region?: { mask: Uint8Array; w: number; h: number };        // Inequalities
  markers?: { kind: 'hole' | 'asymptote'; x: number; y?: number }[];
}
```

| Form | Algorithm |
|---|---|
| Explicit | Sample at ~1 per 4 px, then recursive bisection until flatness ≤ 0.25 px (max depth 10). Interval check per segment to detect jumps and asymptotes; bisect a jump to 0.1 px and break the polyline, so `tan x` has no vertical lines. Detect isolated NaN as open-circle holes (`sin(x)/x`) |
| Parametric, polar | Adaptive on parameter by pixel distance and turning angle. Polar reduces to parametric |
| Implicit | Quadtree over the view; prune cells by interval evaluation; marching squares at ≤ 2 px cells; link segments into polylines |
| Inequality | Same quadtree; classify cells inside/outside/boundary; output a mask with the boundary polyline, dashed for strict inequalities |
| Sequence | Discrete points |

**Scheduling** (`PlotScheduler` in `engine`)

- Key: `(nodeId, quantizedViewKey, paramVersion)`. Cached results are reused.
- One in-flight job per node; a newer request replaces the pending one. Stale results are discarded by `version`.
- Nodes are assigned to pool workers with a shortest-queue rule.
- During zoom, the old polyline is drawn transformed until the new one arrives; strokes keep constant pixel width.

**Fallback.** Function evaluation for the graph itself (intersections, `pt.onObject`) uses a main-thread compiled copy.

### 9.4 2D geometry kernel — `@dvizh/geom2d`

Pure functions on immutable data.

- **Primitives:** `Vec2`, `Line2`, `Ray2`, `Segment2`, `Circle`, `Arc`, `Ellipse`, `Conic` (homogeneous matrix), `Polygon`, `Mat3`.
- **Intersections**, returned in the deterministic order of §9.2:

| | line/ray/seg | circle/arc | conic | function curve |
|---|---|---|---|---|
| **line/ray/seg** | Closed form | Closed form | Quadratic | Numeric: sign changes then Brent |
| **circle/arc** | | Closed form | Quartic/numeric | Numeric |
| **conic** | | | Numeric | Numeric |
| **function curve** | | | | Numeric on `f-g` |

- **Tangents:** point–circle, circle–circle (external and internal), point–conic, function at x.
- **Measures:** distance, angle (signed, unsigned), polygon area and perimeter, arc length.
- **Projection:** closest point on any object, returning the parameter `t` used by `pt.onObject`.
- **Tolerance:** `EPS = 1e-9 × max(1, |coordinate scale|)`. Never compare floats with `===`. Near-tangency uses a relative tolerance and yields one root.

Function-curve operations require a compiled function and a search range; the range is the host plane's view plus a margin, and is passed explicitly so the kernel stays pure.

### 9.5 Units — `@dvizh/units`

```ts
type LengthUnit = 'mm' | 'cm' | 'dm' | 'm' | 'km' | 'in' | 'ft' | 'unit';
type AngleUnit  = 'rad' | 'deg' | 'grad' | 'turn';
type AreaUnit   = `${LengthUnit}²`;  type VolumeUnit = `${LengthUnit}³`;

interface Quantity { value: number; unit: AnyUnit }
function parseQuantity(text: string): Quantity | null;   // "5 cm", "30°", "π/6 rad"
function convert(q: Quantity, to: AnyUnit): Quantity;
function formatQuantity(q: Quantity, opts: FormatOpts): string;
```

Each plane has `measurement: { unit, unitsPerMathUnit }`. Internal geometry stays in math units; units apply at input and display.

`formatQuantity` supports exact-looking display: fractions, π multiples (`3π/4`), and simple surds (`3√2`), each recognized from the float within tolerance and always marked as approximate recognition in code comments and tests.

### 9.6 3D geometry kernel — `@dvizh/geom3d`

```ts
type Solid =
  | { type: 'polyhedron'; vertices: Vec3[]; faces: number[][]; edges: [number, number][]; convex: true }
  | { type: 'sphere'; c: Vec3; r: number }
  | { type: 'cylinder'; a: Vec3; b: Vec3; r: number }
  | { type: 'cone'; apex: Vec3; base: Vec3; r: number }
  | { type: 'frustum'; a: Vec3; b: Vec3; ra: number; rb: number };

type SectionResult =
  | { kind: 'empty' }
  | { kind: 'point' | 'segment'; points: Vec3[] }
  | { kind: 'polygon'; vertices: Vec3[]; edgeOf: FaceRef[]; classification: PolygonClass }
  | { kind: 'curve'; boundary: SectionPiece[]; classification: 'circle'|'ellipse'|'parabola'|'hyperbola'|'mixed' };

type SectionPiece =
  | { k: 'segment'; a: Vec3; b: Vec3 }
  | { k: 'conicArc'; center: Vec3; u: Vec3; v: Vec3; family: ConicFamily; t0: number; t1: number };
```

| Solid × plane | Method |
|---|---|
| Convex polyhedron | Classify vertices by signed distance with tolerance; cut edges; walk faces to get ordered polygon. Handles plane through vertices or along edges |
| Sphere | Exact circle |
| Cylinder, cone, frustum | Plane–quadric conic, clipped against base caps. Result is a boundary made of conic arcs and cap chords |

**Other functions:** `tessellate(solid, lod)`, `clipPolyhedron(solid, plane)`, `sectionArea`, `volume`, `surfaceArea`, `flattenToPlane(section)`, `unfoldNet(polyhedron)`, `dihedralAngle`, and `projectLineArt(solid, camera)`.

**Line-art projection (`projectLineArt`)** returns visible and hidden edge lists:

- Convex polyhedron: an edge is hidden iff both adjacent faces are back-facing.
- Sphere: silhouette outline plus optional equator.
- Cylinder, cone: silhouette generators plus base ellipses, with back arcs marked hidden.
- Occlusion **between** separate solids is not computed in diagram mode. Use shaded mode. This limit is documented in the UI.

**Required test cases:** cube sections giving triangle, quadrilateral, pentagon, and hexagon; section through a vertex and through an edge; tetrahedron square section; each conic from a cone; plane tangent to a sphere; plane missing the solid.

### 9.7 CAS — `@dvizh/cas`

```ts
interface CasProvider {
  readonly status: Observable<'unloaded' | 'loading' | 'ready' | 'busy' | 'error'>;
  capabilities(): CasCapabilities;
  preload(): Promise<void>;
  exec(req: CasRequest, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<CasResponse>;
}

type CasOp = 'simplify' | 'expand' | 'factor' | 'apart' | 'solve' | 'nsolve' | 'solveSystem'
           | 'diff' | 'integrate' | 'limit' | 'series' | 'sum' | 'dsolve'
           | 'matrixOp' | 'gcd' | 'lcm' | 'factorInt' | 'stepsIntegrate' | 'stepsDiff';

interface CasRequest { op: CasOp; expr: Expr; args: Record<string, Expr | string | number>;
                       assumptions?: Record<string, 'real'|'positive'|'integer'> }
type CasResponse =
  | { ok: true; ast: Expr; latex: string; steps?: CasStep[]; approx?: number }
  | { ok: false; code: 'timeout'|'unsupported'|'no-solution'|'internal'; message: string };
```

**Bridge rules (MUST)**

1. User text never reaches Python as code. The worker receives an AST as JSON, and a bundled `dvizh_cas.py` maps node types to SymPy constructors through an allowlist. `sympify` and `eval` on user strings are forbidden.
2. Results return by walking the SymPy tree to AST JSON, plus `sympy.latex()`.
3. Default timeout is 15 s. Timeout terminates the worker and respawns it, because interruption without `SharedArrayBuffer` is not available.
4. Pyodide and wheels are served from `public/pyodide`, with `indexURL` pointing locally. Micropip and network package loads are not used.

**Loading.** Lazy on first CAS use, with a progress indicator; an optional preference preloads in idle time.

**Steps.** SymPy has no universal step engine, so scope is limited:

| Operation | Source |
|---|---|
| Integration | `sympy.integrals.manualintegrate.integral_steps`, converted to `CasStep[]` |
| Differentiation | Rule trace from `expr.differentiate` |
| Linear and quadratic equations | Small rule-based tracer in `cas` |
| Everything else | Result only; UI states that steps are unavailable |

The `CasProvider` interface is what permits a Phase 2 remote provider on low-memory tablets.

### 9.8 TeX — `@dvizh/tex`

```ts
// Type declared in @dvizh/draw; produced here.
interface GlyphRun {
  paths: { d: string; transform: Mat2D; kind: 'fill' }[];
  rects: Rect[];                // Fraction bars etc.
  fallbackText: FallbackText[]; // Characters with no glyph
  width: number; height: number; baseline: number;
}
function typeset(latex: string, opts: { display: boolean }): Promise<GlyphRun>;
```

**Flow.** LaTeX → MathJax → SVG string in the worker, using the lite adaptor → flattened to `GlyphRun` → main thread builds `Path2D`. Result is cached by `hash(latex, display)`. Color is applied at draw time, so theme switches need no re-typesetting.

**MathJax 4 requirements**

- Use the promise API (`tex2svgPromise` or `convertPromise`). Synchronous calls can fail with a retry error while dynamic fonts load.
- Force SVG output explicitly in configuration, since the document's renderer setting decides the output format.
- Await `loadDynamicFiles()` before the first conversion, and bundle fonts locally.
- Configure `fontCache: 'none'` so glyphs inline as paths. A hang has been reported with `fontCache: 'none'` plus mhchem under liteAdaptor, so mhchem stays off unless the installed version is tested.
- Disable `\href` and other link or HTML-producing extensions.

---

## 10. Rendering Pipeline

### 10.1 Layer stack (bottom to top)

| # | Layer | Technology | Redraw trigger |
|---|---|---|---|
| L0 | Background | Canvas 2D | Camera, background, theme |
| L1 | Static content | Canvas 2D composing tiles | Camera, tile invalidation |
| L2 | Hot content | Same canvas as L1, drawn after tiles | Each frame while any item is hot |
| L3 | Wet ink | Canvas 2D, separate, optional `desynchronized` | Pen samples |
| L4 | Active 3D | WebGL2 canvas, positioned over the active scene | Orbit, scene change |
| L5 | Overlay | Canvas 2D | Selection, snap, guides, lasso, laser |
| L6 | DOM overlay | HTML | Text editing, dynamic input HUD, slider popovers |

### 10.2 Frame scheduler

There is one `requestAnimationFrame` loop, armed only when work exists:

```
1. drain input queue, run tool handlers
2. flush store batches → graph evaluate → scene index update
3. collect invalidations (tiles, hot set, overlay)
4. dispatch plot jobs
5. draw layers whose dirty flag is set
6. if budget remains: raster up to N queued tiles
7. re-arm only if animation, pending tiles, or running slider animation remain
```

### 10.3 Tile cache

- Tiles are world-aligned squares, 512 device px, at power-of-two zoom levels. `level = round(log2(zoom))`.
- Each tile is an `OffscreenCanvas` (fallback `<canvas>`), rastered by drawing items that intersect it, via `SceneIndex.query(tileBounds)`.
- Drawing a frame: for each visible tile, use the exact level if ready; otherwise stretch the nearest ready level and queue a raster.
- Raster budget: 4 ms per frame on the main thread.
- LRU cap: 256 MB by default.
- Invalidation: `bounds(before) ∪ bounds(after)` for each changed item, at all cached levels.

**Delivery order.** M4 draws all visible items directly with culling. M10 adds tiling behind the same `StaticLayer` interface. No other code depends on the difference.

### 10.4 Hot items

An item is **hot** while dragged, resized, edited, or animated, or while it hosts an updating plane. Hot items are excluded from tiles and redrawn each frame.

**Z-order rule.** Hot content draws over tiles, so an item above a hot item and overlapping it would be wrongly covered. Therefore any item with a higher z-order overlapping a hot item is also promoted to hot, transitively. When the interaction ends, affected tiles invalidate and items cool.

### 10.5 Drawing abstraction

These contracts live in `@dvizh/draw` (ADR-020). `render` implements them.

```ts
interface DrawContext {
  save(): void; restore(): void;
  transform(m: Mat2D): void;
  clipRect(r: Rect): void;
  fillPath(p: PathData, fill: ResolvedFill): void;
  strokePath(p: PathData, s: ResolvedStroke): void;
  text(run: TextRun, x: number, y: number): void;
  glyphs(run: GlyphRun, color: string, x: number, y: number, scale: number): void;
  image(src: ImageRef, dst: Rect, crop?: Rect): void;
  setBlend(mode: 'normal' | 'multiply'): void;
  setAlpha(a: number): void;
}

interface PathData { cmds: Uint8Array; coords: Float32Array; _native?: unknown } // Backend cache
```

Backends: `Canvas2DBackend` (screen, tiles, PNG) and `SvgBackend` (SVG, and PDF through svg2pdf). Item and node drawers MUST use only `DrawContext`. That guarantees exported output matches the screen.

### 10.6 Item definition registry

```ts
interface ItemDef<I extends Item = Item> {
  type: I['type'];
  schema: ZodType<I['props']>;
  bounds(item: I, ctx: ItemCtx): Rect;
  hitTest(item: I, p: Vec2, tol: number, ctx: ItemCtx): boolean;
  draw(item: I, dc: DrawContext, rc: RenderContext): void;
  localBox?(item: I, ctx: ItemCtx): Rect;
  outline?(item: I, ctx: ItemCtx): Vec2[];
  snapFeatures?(item: I): SnapFeature[];
  onResize?(item: I, change: ResizeInfo): Partial<I>;
}
```

### 10.7 Background

Patterns draw as Canvas 2D lines or dots in world space. Level of detail: when screen spacing falls under 8 px, minor lines fade out and spacing doubles by the pattern's factor, so the drawn line count stays bounded. Isometric and hex patterns use the same LOD rule. In a dark theme, tokens are remapped.

### 10.8 Theme

Tokens live in `assets/themes/*.json`. `resolveColor(ColorRef, theme)` runs at draw time. A theme change invalidates all tiles and does not alter any record.

### 10.9 Plane rendering

Draw order within a plane: background, grid, inequality regions, curves, polygons/fills, lines, annotations, points, labels. Within each class, `order` decides. Bounded planes clip to their frame. Axis ticks use a "nice number" algorithm with collision-free labels. Grid-line LOD follows plane scale. Line widths and label sizes are constant in screen pixels, except that the export backend scales them consistently.

### 10.10 3D rendering — `@dvizh/render3d`

Browsers cap WebGL contexts, so the app uses **one shared WebGL renderer**:

- **Active scene:** live, on L4, positioned over the item.
- **Inactive shaded scene:** rendered once to an `ImageBitmap`, cached by `(sceneVersion, cameraHash, pixelSize)`, and drawn as an image in tiles.
- **Diagram mode:** no WebGL. `geom3d.projectLineArt` goes straight through `DrawContext`, so it is vector and always exportable.

**Shaded scene content:** tessellated solids with flat shading for polyhedra and smooth shading for curved solids, edges from analytic data, labels as sprites, the cutting plane as a translucent quad, and an optional section fill. The clip display uses three.js clipping planes plus the analytically computed section polygon as the cap (ADR-018).

### 10.11 Hit testing

`SceneIndex` is an rbush of item bounds per page. Hit testing runs top-down by z-order, with tolerance in screen pixels. Inside a plane, the hit test goes to the node drawing order and uses `hitDistance`. A selected item's handles are tested first.

---

## 11. Input and Tool System

### 11.1 Input pipeline

```
DOM pointer/wheel/key events on the canvas host
  → EventNormalizer   coalesced samples, predicted samples (feature-detected),
                      screen and world coords, pressure, tilt, pointerType
  → PalmRejector      while pen is in range or down, ignore touch contacts
  → GestureRecognizer two-finger pan/zoom, Ctrl+wheel zoom, wheel pan, Space-drag, middle-drag
  → ToolManager       active tool's current state
```

**Requirements**

- `touch-action: none` and pointer capture on the host.
- Pen barrel button or eraser end switches to the eraser for that stroke.
- Mouse without pressure uses velocity-based thinning or a constant width, per preference.

### 11.2 Tool framework

Hierarchical state machines in plain classes:

```ts
abstract class ToolState {
  constructor(protected ctx: ToolContext) {}
  enter(info?: unknown): void {}
  exit(): void {}
  onPointerDown(e: BoardPointerEvent): void {}
  onPointerMove(e: BoardPointerEvent): void {}
  onPointerUp(e: BoardPointerEvent): void {}
  onDoubleClick(e: BoardPointerEvent): void {}
  onKeyDown(e: BoardKeyEvent): void {}
  onCancel(): void {}
  drawOverlay(dc: DrawContext): void {}
}

abstract class Tool extends ToolState {
  abstract id: ToolId;
  children: Record<string, new (ctx: ToolContext) => ToolState> = {};
  transition(state: string, info?: unknown): void;
}
```

`ToolContext` exposes `store`, `graph`, `session`, `snap`, `scene`, `commands`, `overlay`, and `hud`. Tools never touch React.

### 11.3 Tool catalog

| Group | Tools |
|---|---|
| Navigate | Select, Hand, Zoom, Lasso |
| Ink | Pen, Highlighter, Laser |
| Erase | Stroke eraser, Area eraser, Object eraser |
| Shapes | Line, Arrow, Rect, Ellipse, Triangle, Regular polygon, Polyline |
| Content | Text, Formula, Image |
| Math | Plane, Scene3D |
| Construct | Point, Segment, Ray, Line, Parallel, Perpendicular, Perpendicular bisector, Angle bisector, Tangent, Midpoint, Intersect, Circle (center-point, center-radius, three points), Arc, Polygon, Regular polygon, Reflect, Rotate, Translate, Dilate |
| Measure | Distance, Angle, Area, Dimension |
| 3D | Solid placement, 3D Point, Cutting plane, 3D Measure |
| Instruments | Ruler, Protractor, Compass, Set square |

### 11.4 Commands

```ts
interface Command<A = void> {
  id: CommandId; labelKey: string;
  shortcut?: string | string[];
  when?: (s: EngineSnapshot) => boolean;
  run(engine: BoardEngine, args: A): void | Promise<void>;
}
```

Menus, palette (`Ctrl+K`), shortcuts, and tests share this registry. Shortcuts are remappable; defaults are in Appendix C.

### 11.5 Plane focus

Single click selects a plane as an item. Double click **enters** it: wheel and drag now change `view` (with `origin: 'view'`), and tools target it. `Esc` exits. Construction tools used over a bounded plane target that plane automatically. Otherwise they target the page default plane, which is created in the same transaction at the top of the z-order at that moment. All later page geometry stays in that plane, so ink drawn afterward sits above it. That is the intended result for annotating a construction.

### 11.6 Dynamic input HUD

During any precise operation (segment, circle, rotate), a small DOM HUD follows the cursor and shows current length and angle. Typing focuses it:

- `5 cm`, Enter: locks length, which creates `pt.polarFrom` with a length input
- Tab switches between length and angle
- `30°`: locks angle
- `2a+1`: expression inputs are allowed, which creates live dependencies
- `Esc` clears locks

---

## 12. Snap Engine

`@dvizh/snap` converts a raw pointer position into a precise point **with meaning**.

### 12.1 Contract

```ts
interface SnapQuery {
  screen: Vec2; hostPlane: ItemId; pointerType: 'mouse'|'pen'|'touch';
  anchor?: { nodeId?: NodeId; point: Vec2 };   // Enables tangent, perpendicular, angle lock
  intent: 'point' | 'lineEnd' | 'circleEdge' | 'moveObject';
  enabled: SnapToggles; exclude: Set<NodeId>;
}

interface SnapResult {
  point: Vec2;               // Math coordinates
  binding: SnapBinding;
  glyph: SnapGlyph;          // Square, triangle, X, circle, ...
  guides: Guide[];
  label: string;             // "Midpoint of AB"
}

type SnapBinding =
  | { b: 'existing'; id: NodeId }
  | { b: 'midpoint'; a: NodeId; c: NodeId }
  | { b: 'segmentMid'; seg: NodeId }
  | { b: 'intersection'; a: NodeId; c: NodeId; rootIndex: number }
  | { b: 'onObject'; obj: NodeId; t: number }
  | { b: 'center'; obj: NodeId }
  | { b: 'tangent'; from: NodeId; curve: NodeId; branch: number }
  | { b: 'foot'; from: NodeId; line: NodeId }
  | { b: 'shapePoint'; item: ItemId }          // Frozen: shapes have no dependency semantics
  | { b: 'grid' }
  | { b: 'free' };

function materializeBinding(tx: Tx, binding: SnapBinding, host: ItemId): NodeId;
```

### 12.2 Candidate classes

| Priority | Class | Glyph | Requires anchor |
|---|---|---|---|
| 100 | Existing point / vertex | Square | No |
| 95 | Intersection | X | No |
| 90 | Midpoint | Triangle | No |
| 85 | Center | Circle | No |
| 80 | Tangent point | Circle with tick | Yes |
| 75 | Perpendicular foot | Right angle | Yes |
| 70 | Quadrant of circle | Diamond | No |
| 60 | On object | Hourglass | No |
| 50 | Grid intersection | Plus | No |
| 40 | Extension/alignment guide | Dashed line | No |

Function curves supply extra feature points: roots, extrema, inflections, and y-intercept. These are computed lazily by `bisectAll` within the plane view.

### 12.3 Algorithm

```
1. Convert the cursor to host-plane math coords; tolerance = 10 px mouse, 14 px pen, 20 px touch
2. Query the feature index (rbush per plane, keyed on graph version) in the tolerance box
3. Compute lazy candidates:
     intersections only between objects passing through the tolerance box
     tangent/perpendicular only if an anchor exists
4. Filter by enabled toggles and exclusions
5. score = priority − k · screenDistance
6. Apply hysteresis: the current snap stays until the pointer moves 1.5 × tolerance away,
   unless a candidate of higher priority appears
7. If none, apply angle lock (Shift: 15° increments; toggle: 45°) and grid
8. Return SnapResult
```

Holding `Alt` disables snapping for the gesture. Snap toggles live in the status bar.

### 12.4 Relationship with shapes

Basic Shape items offer snap features (vertices, midpoints, center, quadrants) but bind as `shapePoint`, meaning a frozen coordinate. The "Convert to construction" command turns a Shape into MathNodes in the default plane.

---

## 13. Feature Specifications

### 13.1 Whiteboard core

| Feature | Specification |
|---|---|
| Pen | Pressure-sensitive, width presets, smoothing preference, dashed option |
| Highlighter | Stored as a stroke, `multiply` blend, chisel-like constant width, drawn with its z-order; one stroke does not double-darken itself because the outline is one filled path |
| Laser | Session-only, overlay only, fades after 1.5 s, never persisted |
| Stroke eraser | Removes entire strokes touched |
| Area eraser | Geometric: splits stroke center-lines against the eraser capsule path. Produces new stroke records, in one transaction. Applies to ink only |
| Object eraser | Removes any unlocked item or node touched; dependent nodes follow the deletion rule (§7.4) |
| Shapes | §6.4 catalog. Shift constrains. Fill, stroke, dash |
| Selection | Click, marquee, lasso. Move, resize, rotate. Align and distribute. Group. Lock |
| Clipboard | Cut, copy, paste, duplicate. Internal format is msgpack with an ID remap. Pasting into another page copies dependencies for math nodes. External paste of images and LaTeX text |
| Backgrounds | §6.3 patterns, per page. Light, dark, chalkboard themes |
| Color picker | Theme-aware palette, custom hex, recent colors, eyedropper |
| Undo/redo | §7 |
| Pan/zoom | §11.1, zoom range 2%–6400%, zoom to fit, zoom to selection |
| Pages | Add, duplicate, reorder, thumbnails strip |
| Frames | Named regions for export and presentation order |

**Ink processing (`@dvizh/ink`)**

- Capture all coalesced samples, stored unsmoothed apart from duplicate removal.
- Live: `getStroke` outline from perfect-freehand per frame on the last segment, plus predicted samples on the wet layer only.
- Commit: compute full outline → `PathData`, cache by record reference.
- Long strokes split at 5,000 points.
- At pointer up, the stroke is committed to L1 and the wet layer cleared in the same frame. This handoff is verified by Spike S1.

### 13.2 Function plotting

**Algebra panel** is the main surface, a Desmos-style list where each row is a MathNode with a `<math-field>`, color swatch, and visibility toggle.

Input handling:

| Typed | Creates |
|---|---|
| `y=x^2`, `f(x)=x^2`, `x^2` | `fn.explicit` |
| `x=y^2` | `fn.explicit` with x as dependent |
| `x^2+y^2=1` | `fn.implicit` |
| `y>x^2`, `x+y\le 1` | `fn.inequality` |
| `(\cos t,\sin t)` | `fn.parametric` |
| `r=1+\cos\theta` | `fn.polar` |
| `a=2` | `param` |
| `(1,2)` | `pt.expr` |
| `f'(x)` | `fn.derivative` |
| `a_n=1/n` | `fn.sequence` |

**Slider inference.** An unresolved identifier shows a one-click "Add slider: a" action, and defaults to `value 1, range [-10, 10], step 0.1`. Sliders support animate (loop and bounce), speed, and step.

**Editing.** Clicking a curve selects its row. Editing the row re-plots on every valid keystroke; invalid input keeps the last valid plot and shows an inline error.

**Presets.** Catalog in Appendix B, stored as JSON. Selecting a preset inserts the function with its slider set.

**Analysis (on selection):**

- Trace: a point follows the curve, showing coordinates.
- Show roots, extrema, intercepts, and intersections as markers.
- Tangent at point; derivative overlay; area under the curve (`fn.integralArea`).
- Table of values.

**Coordinate planes:** drag to pan, wheel to zoom about the cursor, per-axis scaling, equal aspect toggle, grid mode, tick format including π multiples, log scale.

### 13.3 Precision geometry

**Principle.** Construction tools produce MathNodes. Moving a free point preserves all relationships.

- **Precision toggle:** with it on, Line, Polygon, and Circle tools in the Shapes group create geometry nodes. With it off they create plain Shape items. Construct-group tools always create nodes.
- **Dragging:** only free objects move directly. Dragging a dependent line moves its free parents. Objects with no free parents do not move and show a brief locked indicator.
- **Exact values:** through the HUD (§11.6), or the Properties panel for any input. Accepts numbers, units, and expressions.
- **Fixed triangle by SSS:** `pt.polarFrom` and circle intersection through a guided "Triangle from sides" command, likewise SAS and ASA.
- **Measurement:** distance, angle, area, perimeter. Live values use the plane's units, with deg/rad/π formatting.
- **Annotations:** angle arcs, right-angle squares, equal ticks, parallel marks, dimension lines.
- **Point on object:** keeps its parameter `t`, and drags along the object.

### 13.4 3D geometry

- **Placing a solid:** click in a Scene3D, adjust through dialog or handles. All dimensions are NodeInputs and so accept sliders.
- **Rotation:** arcball by drag, snap views (front, right, top, isometric), reset. Camera changes are stored on the item, so a board reopens as left, and are not undoable (ADR-021).
- **Projection:** orthographic, perspective, cabinet (textbook oblique).
- **Render modes:** shaded and diagram, per §10.10.
- **Cutting planes** defined by:
  1. Three points, which is the stereometry workflow: snap to vertices, edge midpoints, or a ratio along an edge
  2. Point and normal
  3. Equation `ax+by+cz=d`
  4. Parallel to a face through a point
  5. Interactive: drag a gizmo along the normal, or bind offset to a slider
- **Section output:** highlighted section, classification label (hexagon, ellipse, ...), exact area, side lengths.
- **True shape:** "Flatten to board" creates a Plane with `sec.flatten` nodes, live-linked to the 3D section.
- **Slice view:** hide one half of the solid.
- **Measures:** volume, surface area, distances, dihedral angle.
- **Snap in 3D:** project analytic features (vertices, edge midpoints, face centers) to screen, and apply §12 scoring.

### 13.5 Bonus math features

| Priority | Feature | Notes |
|---|---|---|
| Core | LaTeX formula items | §9.8; editing with MathLive popover |
| Core | CAS panel | §9.7, cells insertable as formula or function |
| Core | Step-by-step construction history | See below |
| Core | Live text values | `{{AB}}`, `{{f(2)}}` in text items |
| Core | Virtual instruments | Ruler (draw along edge), Protractor, Compass, Set square; draggable overlays that constrain the pen |
| Core | Presentation mode | Frames as slides, laser, hide chrome |
| Core | PDF/image worksheet import | Pages as locked images |
| Next | Riemann sums | Left, right, mid, trapezoid with `n` slider |
| Next | Slope and vector fields | Plot form extension |
| Next | Polyhedron nets | `unfoldNet`, animated folding |
| Next | Function surfaces | `z=f(x,y)` in Scene3D |
| Next | Matrix transformation visualizer | 2D map animation of grid |
| Next | Statistics | Histogram, box plot, regression from a data table |
| Next | TikZ export | Constructions to LaTeX |
| Next | Lesson time-lapse | Replay the op log with timestamps |
| Next | Ink-to-shape | Hold at stroke end to straighten or fit circle |
| Later | Handwritten math recognition | `InkRecognizer` port; local ONNX model |
| Later | AI tutor | Separate plugin over the command registry |

**Construction history.** Nodes in `order` form the construction protocol.

- History panel: numbered list, using each kind's `describe()`, e.g. "3. M = midpoint of AB".
- Scrubber: `session.replayStep = k` shows only nodes with rank ≤ k. Nothing in the document changes.
- Play/step controls, with an option to highlight the new object.
- Reorder is allowed only where it preserves dependency order.
- Export protocol as text.

---

## 14. UI Component Hierarchy

```
<App>                                   apps/*: wires platform, i18n, theme
└─ <PlatformProvider>
   └─ <EngineProvider>
      ├─ <LibraryScreen>                Board grid, new, import, search
      └─ <BoardScreen>
         ├─ <TopBar>
         │  ├─ <BoardTitle/> <UndoRedo/> <PageNav/>
         │  ├─ <SyncStatus/>            Hidden in Phase 1
         │  └─ <ExportMenu/> <PresentButton/> <AppMenu/>
         ├─ <ToolRail>                  Left; groups with flyouts
         │  └─ <ToolGroup> → <ToolButton/>
         ├─ <ContextBar>                Options for active tool or selection
         │  ├─ <InkOptions/> <ShapeOptions/> <TextOptions/>
         │  ├─ <NodeStyleOptions/> <PlaneOptions/> <Scene3DOptions/>
         │  └─ <ColorPicker/>
         ├─ <BoardCanvas>               Mounts engine; React renders nothing inside
         │  ├─ canvases (managed by engine)
         │  └─ <DomOverlayPortal>
         │     ├─ <TextEditorOverlay/> <FormulaEditorPopover/>
         │     ├─ <DynamicInputHud/>
         │     └─ <SnapLabel/>
         ├─ <RightDock>                 Resizable tabs
         │  ├─ <AlgebraPanel>
         │  │  ├─ <ExpressionRow> → <MathField/> <ParamSlider/> <RowActions/>
         │  │  └─ <PresetPicker/>
         │  ├─ <PropertiesPanel/>       NodeInputs for selected node or item
         │  ├─ <CasPanel> → <CasCell/> <CasSteps/>
         │  ├─ <HistoryPanel> → <HistoryRow/> <ReplayControls/>
         │  └─ <Scene3DPanel/>          Solids, cutting planes, measures
         ├─ <PageStrip/>                Bottom thumbnails, toggleable
         ├─ <StatusBar>
         │  └─ <SnapToggles/> <CursorCoords/> <UnitPicker/> <ZoomControl/>
         ├─ <BackgroundPicker/>
         ├─ <CommandPalette/>
         ├─ <SettingsDialog/>
         └─ <ToastHost/>
```

**Rules**

- `MathField` is the only wrapper around `<math-field>`.
- `BoardCanvas` MUST NOT re-render on camera or selection changes.
- Controls are keyboard reachable and have accessible labels.
- Layouts use responsive panels with a compact mode for Phase 2 tablets, and hit targets of at least 32 px (44 px in touch mode).

---

## 15. Persistence and File Format

### 15.1 Board file

A board is one SQLite database with extension `.dvizh`. Default location: `%APPDATA%/dvizh-board/boards/<boardId>.dvizh`.

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA application_id = 0x44565A48;     -- "DVZH"
PRAGMA user_version = 1;                -- Container format version

CREATE TABLE meta (key TEXT PRIMARY KEY, value BLOB NOT NULL);
-- schema_version, board_id, title, created_at, actor_id, thumbnail, session_state

CREATE TABLE snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  op_seq INTEGER NOT NULL,              -- Ops up to here are included
  schema_version INTEGER NOT NULL,
  data BLOB NOT NULL                    -- MessagePack: all document records
);

CREATE TABLE oplog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  hlc TEXT NOT NULL,
  ts INTEGER NOT NULL,
  data BLOB NOT NULL,                   -- MessagePack: Op[]
  synced INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE blobs (
  hash TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL
);
```

### 15.2 Lifecycle

| Event | Action |
|---|---|
| Open | Read snapshot, replay ops with `seq > op_seq`, run migrations, validate, rebuild graph |
| Edit | Coalesced batch appended every 300 ms, and on blur, page switch, and close |
| Compact | At close, and when > 5,000 unsnapshotted ops: write snapshot in one transaction |
| Op retention | Ops are kept for sync and time-lapse; those older than the snapshot may be pruned when `synced = 1` and history replay is off |
| Crash recovery | SQLite WAL recovery, then normal open |
| Export copy | `VACUUM INTO`, never a raw file copy of an open database |
| Rename | Updates `title` in `meta`. File names remain the board ID, so sync never depends on names |
| Thumbnail | Rendered at close and on idle; stored in `meta` |

There is no "Save" action. A new board is immediately a file.

### 15.3 Migrations

```ts
interface Migration { from: number; to: number; up(records: RawRecord[]): RawRecord[] }
```

- Sequential; run on snapshot data at load.
- Pending ops are replayed before migrating, under the version at which they were written.
- A board from a **newer** schema opens read-only with a message.
- The original is backed up (`.bak`) before the first migrated write.

---

## 16. Platform Layer

### 16.1 Ports — `@dvizh/platform`

```ts
interface Platform {
  boards: BoardRepository;
  settings: SettingsPort;
  files: FilePort;
  workers: WorkerPort;
  shell: ShellPort;
  info: { kind: 'desktop'|'web'|'tablet'; os: string; version: string;
          features: { lowLatencyCanvas: boolean; predictedEvents: boolean } };
}

interface BoardRepository {
  list(): Promise<BoardSummary[]>;
  create(init: NewBoard): Promise<BoardId>;
  open(id: BoardId): Promise<BoardSession>;
  delete(id: BoardId): Promise<void>;
  duplicate(id: BoardId): Promise<BoardId>;
  importFile(source: FileHandleRef): Promise<BoardId>;
  exportFile(id: BoardId, target: FileHandleRef): Promise<void>;
}

interface BoardSession {
  loadState(): Promise<{ snapshot: Uint8Array | null; ops: Uint8Array[]; meta: BoardMeta }>;
  appendOps(batch: OpBatchEnvelope[]): Promise<void>;
  writeSnapshot(opSeq: number, data: Uint8Array): Promise<void>;
  putBlob(hash: BlobHash, mime: string, data: Uint8Array): Promise<void>;
  getBlob(hash: BlobHash): Promise<Uint8Array | null>;
  setMeta(key: string, value: Uint8Array): Promise<void>;
  // Phase 2 sync
  unsyncedOps(afterSeq: number, limit: number): Promise<OpBatchEnvelope[]>;
  markSynced(seqs: number[]): Promise<void>;
  close(): Promise<void>;
}

interface WorkerPort {
  plot(): Worker; tex(): Worker; cas(): Worker;
  resourceUrl(path: string): string;   // Pyodide indexURL, fonts
}

interface FilePort {
  pickOpen(opts: PickOptions): Promise<FileHandleRef | null>;
  pickSave(opts: PickOptions): Promise<FileHandleRef | null>;
  read(h: FileHandleRef): Promise<Uint8Array>;
  write(h: FileHandleRef, data: Uint8Array): Promise<void>;
}
```

### 16.2 Tauri shell

**Commands** (`src-tauri/src/commands.rs`):

```
board_list · board_create · board_delete · board_duplicate · board_import · board_export
session_open · session_close · session_load · session_append_ops · session_write_snapshot
blob_put · blob_get · meta_set · settings_read · settings_write · file_read · file_write
```

**Implementation requirements**

- Keep a map of `session_id → Mutex<Connection>` in managed state. SQLite work runs in `spawn_blocking`.
- Binary payloads MUST use raw IPC: `tauri::ipc::Response` outbound and `tauri::ipc::Request` raw bodies inbound, not JSON number arrays. The raw response body is unsupported on Android, where bytes arrive as base64 or number arrays, so `platform-tauri` decodes through one helper that handles both forms for Phase 2.
- `file_read`/`file_write` accept only paths returned by the dialog, using an in-memory allowlist of opaque handles.
- All errors map to a typed enum serialized as `{ code, message }`.
- Plugins: `dialog`, `window-state`, `single-instance`, `updater` (later), `log`.
- Register `.dvizh` file association; opening a file routes through `board_import` or opens in place when in the library.

**`tauri.conf.json` essentials**

```jsonc
{
  "identifier": "app.dvizh.board",
  "app": {
    "windows": [{ "title": "Dvizh Board", "width": 1440, "height": 900,
                  "useHttpsScheme": true }],       // Stable secure origin; explained below
    "security": {
      "csp": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' ipc: http://ipc.localhost"
    }
  }
}
```

`useHttpsScheme` matters because `getCoalescedEvents` is restricted to secure contexts in some browsers, and the origin must not change later (origin-scoped web storage would reset).

Capabilities grant only the custom commands and required plugin permissions. Generic `fs` and `shell` plugins are not used.

### 16.3 Web adapter

`platform-web` implements the same ports. Phase 1 needs just enough for E2E: IndexedDB-backed board store. Phase 2 hardens it.

---

## 17. Export and Import

| Format | Direction | Method |
|---|---|---|
| `.dvizh` | Both | `VACUUM INTO`, import validates and assigns a new board ID if conflicting |
| PNG | Export | Offscreen `Canvas2DBackend` at chosen scale; page, frame, or selection; transparent option |
| SVG | Export | `SvgBackend`; formulas as paths |
| PDF | Export | `SvgBackend` → svg2pdf.js → jsPDF; all pages or frames; embedded fonts for text |
| TikZ | Export (Next) | Node-kind `toTikz()` extension |
| PNG/JPEG/WebP | Import | Decoded, hashed, stored in `blobs` |
| PDF | Import | pdf.js renders pages at 2× to image items, locked, on new pages |
| LaTeX text | Clipboard | Pasting `$...$` makes a Formula item |

3D shaded scenes export as high-resolution bitmaps; diagram-mode scenes export as vectors.

---

## 18. Extensibility

All first-party features use the same registries, which is what makes adding features low-risk:

| Extension point | Interface | Add a... |
|---|---|---|
| `ItemRegistry` | `ItemDef` | New board object |
| `NodeKindRegistry` | `NodeKindDef` | New math object or construction |
| `ToolRegistry` | `Tool` | New tool |
| `CommandRegistry` | `Command` | New action |
| `SnapProviderRegistry` | `SnapProvider` | New snap candidate class |
| `PresetCatalog` | JSON | New function presets |
| `ExportRegistry` | `Exporter` | New format |
| `CasProvider` | Port | Alternative CAS, including remote |
| `InkRecognizer` | Port | Handwriting recognition |
| `PlotForm` | `PlotSampler` | New plot type |

A third-party plugin API is out of scope for Phase 1. Registries are created at the composition root, so one can be exposed later.

---

## 19. Phase 2 Plan

No Phase 2 code is written in Phase 1, except what this section marks as already built in.

### 19.1 Already built in during Phase 1

- Platform ports and `apps/web`
- Every op carries HLC, actor, and `synced` state
- Immutable content-addressed blobs
- Undo emits forward ops
- Tolerant graph evaluation for dangling refs and cycles
- Board identity independent of file path
- `CasProvider` abstraction
- Math and engine packages with no DOM or Tauri dependency

### 19.2 Web

- Harden `platform-web`: OPFS-backed SQLite (wa-sqlite or the official SQLite WASM build) running in a worker, keeping the same schema.
- File System Access API with a fallback to downloads.
- Service worker and PWA for offline.
- Pyodide served with long-lived caching and a clear download prompt.

### 19.3 Tablet

- Tauri mobile, or a PWA on iPadOS where it is sufficient.
- WKWebView testing: canvas size and memory limits, Pencil input, and predicted events are feature-detected. Reduce the tile LRU cap.
- Android raw IPC difference (§16.2).
- Compact UI mode.
- Low-memory fallback: remote `CasProvider`.

### 19.4 Cloud sync

```
BoardSession (local) ⇄ SyncEngine ⇄ HTTPS ⇄ Sync Service ⇄ Postgres (oplog) + S3-compatible (blobs)
```

New package: `@dvizh/sync`.

```
POST /boards/:id/ops           Push batches (idempotent by tx_id)
GET  /boards/:id/ops?after=N   Pull
POST /boards/:id/blobs/:hash   Upload if missing
GET  /boards/:id/blobs/:hash   Download
GET  /boards                   List with metadata
POST /boards/:id/snapshot      Optional server compaction
```

**Merge semantics:** per-field LWW by HLC. A `field clocks` map and tombstones get added to `DocStore` then; existing boards with no clocks count as HLC 0, so Phase 1 data migrates without loss. Delete wins over concurrent update unless the update is newer. After `applyRemote`, the graph runs its tolerant path.

**Auth:** OIDC with device tokens stored in the OS keychain. **Privacy:** optional end-to-end encryption can be added since the server treats ops as opaque if server compaction is disabled.

### 19.5 When to revisit ADR-004

Move to a CRDT if real-time co-editing of the same page with live cursors becomes a requirement, particularly with character-level text merging. The `DocStore` API is the seam: Yjs can back the same record map behind it.

---

## 20. Security

Board files may come from other people, so they are untrusted input.

| Threat | Mitigation |
|---|---|
| Malformed board file | Zod validation at load; application ID check; size limits; no record contents executed |
| Code injection via formula | Own parser; closures only; no `eval`; CAS uses an AST allowlist |
| LaTeX abuse | MathJax with safe configuration, no links or raw HTML; length limit 20,000 chars; typesetting timeout |
| CAS resource exhaustion | Isolated worker, timeout, terminate-respawn |
| Plot resource exhaustion | Depth, cell, and time budgets per job |
| Malicious SVG/image import | Raster-only import in Phase 1; SVG input rasterized through a sandboxed image element |
| Tauri IPC surface | Least-privilege capabilities, no generic fs/shell, opaque file handles |
| Web content | Strict CSP, no remote scripts, no remote navigation |
| Supply chain | Lockfiles committed; `pnpm audit` and `cargo audit` in CI |
| Phase 2 | TLS, per-board authorization, rate limits, blob hash verification |

---

## 21. Testing and Quality

### 21.1 Test layers

| Layer | Tool | Applies to |
|---|---|---|
| Unit | Vitest | All packages |
| Property | fast-check | Parser round trips, geometry invariants, store undo, interval soundness |
| Golden | Vitest snapshots of values | Plot polylines, sections, CAS translations |
| Rendering | Playwright screenshots of `apps/web` fixture boards | Backgrounds, plots, formulas, 3D diagrams |
| E2E | Playwright | Main user flows |
| Performance | `bench/` scenarios with stored baselines | §1.4 targets |
| Shell smoke | `tauri build` + launch + open board + quit | Each release |

### 21.2 Key invariants to property-test

- `undo` after any transaction sequence restores deep-equal state; `redo` restores it again.
- Replay of the op log over a snapshot equals live state.
- `parse(print(ast))` is structurally equal to `ast`.
- For any interval `I` and `x ∈ I`, `f(x) ∈ fI(I)` (interval soundness).
- Two graph evaluations in different patch orders of the same document give equal values.
- Plane transforms are inverse pairs within tolerance.
- Dragging free points preserves: midpoint equidistance, perpendicularity, and point-on-circle distance.
- Section area computed from polygons matches Monte Carlo estimates within tolerance on random planes.
- Volume by decomposition matches the closed form.

### 21.3 Fixtures

`e2e/fixtures/` holds generated boards: `empty`, `ink-10k`, `functions-20`, `construction-500`, `solids-section`, and `mixed-lesson`. Generators live in `bench/generate.ts`.

### 21.4 Definition of Done (each milestone)

1. `pnpm check` passes: typecheck, lint, dependency-cruiser, unit tests.
2. New public APIs have tests. Bug-prone math has property or golden tests.
3. New user-visible behavior has at least one Playwright test.
4. Relevant §1.4 benchmarks remain within target if the milestone touches them.
5. No `any` in public APIs, no `TODO` without a tracked note, no new dependency outside §3 without an ADR entry.
6. `apps/desktop` launches, and the milestone's feature is confirmed there.
7. Strings use `t()`. Colors use tokens.

---

## 22. Implementation Roadmap

Each milestone is intended as **one prompt or a small prompt cluster**, buildable and testable by itself. `Refs` lists the sections to include with the prompt. Milestones must be done in order unless marked parallel (∥).

### Stage A — Foundations

**M0. Toolchain and monorepo** · Refs §3, §5, §21.4
- Install prerequisites (§3.3). Scaffold workspace, packages as empty stubs, both apps, Vite, Vitest, ESLint, Prettier, dependency-cruiser, Playwright. Generate `CLAUDE.md` from §5 rules and §21.4. Initialize git.
- **Accept:** `pnpm check` passes. `pnpm dev:web` and `pnpm dev:desktop` show a placeholder. A deliberate layering violation fails the boundary check.

**M1. Units and schema** · Refs §6, §9.5
- All record types, Zod schemas, ID helpers, color tokens, migration runner, `parseQuantity`.
- **Accept:** Valid and invalid samples per record type. Stroke point codec round trip.

**M2. Document store** · Refs §7
- DocStore, Tx, ops, inverse history, marks, HLC, indexes, msgpack codec.
- **Accept:** Property tests for undo, redo, op replay. 10,000-record transaction under 100 ms.

**M3. Platform and persistence** · Refs §15, §16, §20
- Port interfaces, Tauri commands with SQLite, raw binary IPC, web IndexedDB adapter, `PersistenceManager` (debounced batches, snapshots), minimal library screen. Spike S4.
- **Accept:** Create, close, reopen a board on both targets. Kill the process mid-edit and recover within the §1.4 limit.

### Stage B — Canvas Core

**M4. Render core** · Refs §10.1–10.3, §10.5–10.8
- Camera, frame scheduler, layer manager, `DrawContext`, `Canvas2DBackend`, background patterns, theme tokens, `StaticLayer` with direct culled drawing.
- **Accept:** All patterns render in all themes. Screenshot tests. Zero idle CPU.

**M5. Engine and UI shell** · Refs §8, §11.1–11.2, §11.4, §14
- BoardEngine, InputPipeline, ToolManager, CommandRegistry, SessionStore, app layout, command palette, Select and Hand tools, pan/zoom.
- **Accept:** Pan and zoom by mouse, wheel, touch. Shortcuts work. No React re-render on camera change.

**M6. Ink** · Refs §13.1
- `ink` package, Pen, Highlighter, Laser, wet layer, pressure. Spike S1.
- **Accept:** Pen latency target measured. Lossless sampling test. Undo works per stroke.

**M7. Selection, shapes, transforms** · Refs §6.4, §10.6, §10.11, §13.1
- ItemDef registry, `SceneIndex`, hit testing, all shapes, marquee and lasso, handles, move/resize/rotate, group, align, z-order, clipboard, color picker, ContextBar.
- **Accept:** E2E for each shape and each transform. Multi-select drag is one undo step.

**M8. Erasers** · Refs §13.1
- Stroke, area, object erasers. Stroke-splitting geometry.
- **Accept:** Area erase across a stroke's middle yields two strokes, one undo restores the original.

**M9. Text, pages, backgrounds UI** · Refs §6.3, §13.1, §14
- Text items with DOM editor, PageStrip, BackgroundPicker, frames, thumbnails.
- **Accept:** Multi-page board persists all attributes.

**M10. Performance pass** · Refs §10.3–10.4, §1.4
- Tile cache, hot-item promotion, LRU, invalidation, fixture generators, benchmarks.
- **Accept:** 10k-stroke pan at 60 fps. Screenshot equality between direct and tiled drawing.

### Stage C — Math Core

**M11. Expression language** ∥ · Refs §9.1
- Lexers, parser, printers, compile (float and interval), differentiation, simplifyBasic, numerics.
- **Accept:** Every row of the parsing table tested. Interval soundness property. Allocation-free float evaluation verified.

**M12. 2D kernel** ∥ · Refs §9.4
- All primitives, intersections, tangents, measures.
- **Accept:** Exhaustive pair matrix including tangent and degenerate cases.

**M13. Math Graph** · Refs §6.5, §9.2
- Graph, Values, registry, `param`, `expr`, and all 2D point/line/circle/polygon/transform/measure kinds, continuity tracking, cycle and undefined handling.
- **Accept:** Random-DAG incremental evaluation equals full evaluation. 500-node drag under target.

**M14. Plotting and planes** · Refs §9.3, §10.9, §13.2
- Samplers, worker pool, PlotScheduler, PlaneItem, axes, grid, plane focus.
- **Accept:** Golden tests: `tan x` has no vertical joins, `sin(x)/x` shows a hole, `x^2+y^2=1` is closed, `y>x^2` shades correctly. Slider latency target.

**M15. Algebra panel and presets** · Refs §13.2, §14, Appendix B
- `MathField`, ExpressionRow, input classification table, slider inference, animation, presets, curve analysis.
- **Accept:** Every row of the input table creates the right node. Slider animation loops. Invalid input preserves the last plot.

**M16. Formulas** ∥ · Refs §9.8, §23 (S3)
- `tex` worker, GlyphRun, Formula item, editor popover, inline math and `{{live}}` values in text. Spike S3.
- **Accept:** Formula renders crisp at 6400% and recolors on theme switch with no re-typeset.

### Stage D — Precision Geometry

**M17. Snap engine** · Refs §12
- Feature extraction, candidates, scoring, hysteresis, `materializeBinding`, glyphs.
- **Accept:** Each candidate class tested. Query within budget at 1,000 nodes.

**M18. Construction tools** · Refs §11.3, §13.3
- All Construct-group tools, drag semantics, precision toggle, Convert to construction.
- **Accept:** Build perpendicular bisector by tools; drag a parent; relationships hold.

**M19. Exact input and measurement** · Refs §9.5, §11.6, §13.3
- Dynamic HUD, PropertiesPanel inputs, measures, annotations, guided triangle commands.
- **Accept:** Type `5 cm` and `30°` and verify geometry to tolerance. Expression inputs stay live.

**M20. Construction history** · Refs §13.5
- `describe()` for all kinds, HistoryPanel, replay.
- **Accept:** Replay shows the exact prefix of a construction and does not modify the document.

### Stage E — 3D

**M21. 3D kernel** ∥ · Refs §9.6
- Solids, tessellation, all sections, volume, area, line-art projection, nets.
- **Accept:** All required test cases in §9.6.

**M22. Scene3D and rendering** · Refs §6.4, §10.10, §13.4
- Graph kinds for 3D, Scene3D item, shared WebGL renderer, bitmap cache, diagram mode, orbit, solid placement.
- **Accept:** Eight scenes on a page use one WebGL context. Diagram mode exports vector paths.

**M23. Cutting planes** · Refs §13.4
- 3D snap, all plane definition modes, section display, slice view, Flatten to board.
- **Accept:** Cube hexagonal section via three edge midpoints, correct area, flattened shape stays linked as a slider moves the plane.

### Stage F — CAS and Output

**M24. CAS** · Refs §9.7, §20, §23 (S2)
- Pyodide vendoring, worker, Python bridge, CasPanel, cells, insert actions, steps, timeout. Spike S2.
- **Accept:** One test per `CasOp`. An infinite-computation input terminates at the timeout and the next request succeeds. The UI stays responsive throughout.

**M25. Export and import** · Refs §17
- `SvgBackend`, PNG, SVG, PDF, `.dvizh` export/import, PDF and image import.
- **Accept:** PNG, SVG, and PDF of a mixed fixture match the screen in screenshot comparison.

**M26. Instruments and presentation** · Refs §13.5
- Ruler, Protractor, Compass, Set square, presentation mode.
- **Accept:** Pen constrained along ruler edge. Frame-to-frame presentation works.

**M27. Hardening and packaging** · Refs §1.4, §15.3, §20, §21
- Full benchmarks, migration test, accessibility pass, settings, shortcut editor, Windows installer, file association.
- **Accept:** All §1.4 targets pass. Clean install on a fresh Windows user account. Phase 1 complete.

### Stage G — Phase 2 (for later)

**P2.1** Web hardening · **P2.2** Sync service and `@dvizh/sync` · **P2.3** Tablet builds · **P2.4** Next-priority bonus features (§13.5)

### Dependency summary

```
M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7 → M8 → M9 → M10
                             │
M1 → M11 ─┐                  │
     M12 ─┼→ M13 → M14 → M15 ┤
          │        M16 ──────┤
          │                  ▼
          └──────→ M17 → M18 → M19 → M20
     M21 → M22 → M23 (M22 and M23 also need M13, M17)
     M24 (needs M11, M15) · M25 (needs M16, M22) · M26 (needs M18) · M27 (all)
```

### Prompt template

```
Implement milestone M<n>: <title>.
Context: <paste the Refs sections, §5, and §21.4>.
Existing code: built through M<n-1>; read the public index.ts of each dependency first.
Do: <milestone bullets>.
Do not: change public APIs of earlier packages without noting why; add dependencies outside §3;
        implement features of later milestones.
Finish when: every Accept item passes, and report any deviation from ARCHITECTURE.md.
```

---

## 23. Risks and Required Spikes

### 23.1 Spikes

Each is a short, time-boxed experiment on the real target. Its result MUST be recorded in the Decision Log.

| ID | Question | When | If it fails |
|---|---|---|---|
| S1 | Does `desynchronized: true` lower pen latency in WebView2 on this machine, and can wet ink hand off to L1 without flicker? It is only a hint, and syncing with other content is a known difficulty | M6 | Ship without it: a normal wet canvas. Keep it behind `features.lowLatencyCanvas` |
| S2 | Does Pyodide run in a worker under the §16.2 CSP using only `wasm-unsafe-eval`? | Start of M24 | Give the worker its own narrowly scoped CSP. Do not loosen the main page's CSP |
| S3 | Does MathJax 4 run in a worker with lite adaptor, local fonts, and `fontCache: 'none'`? | Start of M16 | Run on the main thread during idle time, or pin MathJax 3.2 |
| S4 | Is raw IPC throughput adequate for a 50 MB snapshot? | M3 | Have Rust stream chunks over a Tauri channel |

### 23.2 Risk register

| Risk | Impact | Mitigation |
|---|---|---|
| Parser ambiguity surprises users | Medium | Normative table in §9.1, live LaTeX preview of the interpretation |
| Interval arithmetic subtle bugs produce plot artifacts | High | Soundness property test; golden plots |
| Root-switching in intersections | High | ContinuityTracker, deterministic order, tests |
| Cone and cylinder section edge cases | High | Analytic classification with tolerance; explicit test list |
| Pyodide startup and size | Medium | Lazy load; light symbolics cover plot needs without it |
| Pyodide version scheme and bundle changes | Low | Vendoring script pins exact version; S2 verifies |
| Canvas memory with tiles | Medium | LRU cap; lower on tablets |
| Tile/hot-item seams at transitions | Medium | Screenshot-equality test |
| WebKit differences in Phase 2 | Medium | Feature detection; `apps/web` tested on WebKit in Playwright from M10, non-blocking |
| AI assistant erodes boundaries | High | dependency-cruiser in `pnpm check`; DOM-free tsconfig |
| Scope exceeds personal project capacity | Medium | Each stage is usable alone. After Stage C the app is already a useful tutoring board |

---

## Appendix A. Directory Layout of a Typical Package

```
packages/graph/
├─ package.json
├─ tsconfig.json        # Excludes DOM lib for pure packages
├─ src/
│  ├─ index.ts          # Public API only
│  ├─ graph.ts
│  ├─ values.ts
│  ├─ registry.ts
│  ├─ continuity.ts
│  └─ kinds/
│     ├─ points.ts  lines.ts  circles.ts  polygons.ts
│     ├─ transforms.ts  measures.ts  functions.ts
│     └─ solids.ts  sections.ts
└─ test/
   ├─ graph.test.ts
   └─ kinds/*.test.ts
```

## Appendix B. Preset Function Catalog

```ts
interface FunctionPreset {
  id: string; category: string; nameKey: string;
  latex: string;                  // May use parameters
  form: 'explicit' | 'implicit' | 'parametric' | 'polar';
  params: { name: string; value: number; min: number; max: number; step: number }[];
  domain?: [number, number];
  descriptionKey?: string;        // What each parameter does
}
```

| Category | Presets |
|---|---|
| Polynomial | Line `ax+b`; Quadratic `a(x-h)^2+k`; Cubic `ax^3+bx^2+cx+d`; Power `ax^n` |
| Rational | Hyperbola `a/(x-h)+k`; Rational `(x^2+a)/(x-b)` |
| Root | `a\sqrt{x-h}+k`; Cube root |
| Exponential, log | `ab^{x-h}+k`; `a\ln(bx)`; `\log_b x`; Logistic |
| Trigonometric | `a\sin(bx+c)+d`, likewise `cos`, `tan`, `cot`, `sec`, `csc` |
| Inverse trig | `\arcsin`, `\arccos`, `\arctan` |
| Hyperbolic | `\sinh`, `\cosh`, `\tanh` |
| Piecewise | `a\|x-h\|+k`; `\lfloor x\rfloor`; `sign`; Heaviside; Sawtooth; Square wave |
| Conics | Circle, Ellipse, Hyperbola, Parabola (implicit, with parameters) |
| Polar | Rose `a\cos(k\theta)`; Cardioid; Limaçon; Lemniscate; Archimedean and logarithmic spirals |
| Parametric | Lissajous; Cycloid; Astroid; Epicycloid; Helix projection |
| Probability | Normal density; Binomial sequence; Exponential density |
| Calculus demos | Taylor polynomial of `sin` with degree slider; Secant-to-tangent |

## Appendix C. Default Shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| `V` | Select | `Ctrl+Z` | Undo |
| `H` | Hand | `Ctrl+Y`, `Ctrl+Shift+Z` | Redo |
| `P` | Pen | `Ctrl+K` | Command palette |
| `I` | Highlighter | `Ctrl+D` | Duplicate |
| `E` | Eraser (cycle mode) | `Ctrl+G` | Group |
| `L` | Line/Segment | `Ctrl+0` | Zoom to fit |
| `R` | Rectangle | `Ctrl+1` | Zoom to 100% |
| `O` | Ellipse/Circle | `Ctrl+Plus/Minus` | Zoom |
| `T` | Text | `Space` (hold) | Pan |
| `F` | Formula | `Shift` | Constrain angle or aspect |
| `.` | Point | `Alt` | Disable snap for gesture |
| `G` | Toggle precision | `Esc` | Cancel, exit focus |
| `S` | Toggle snap | `Delete` | Delete selection |
| `F5` | Presentation mode | `Tab` | Next HUD field |
| `Ctrl+Shift+E` | Export | `Ctrl+Alt+A` | Algebra panel |
| `Ctrl+Alt+C` | CAS panel | `Ctrl+Alt+H` | History panel |

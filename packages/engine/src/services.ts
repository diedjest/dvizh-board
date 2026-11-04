/**
 * Service contracts the engine wires at the composition root, and their null implementations.
 *
 * `graph`, `snap` and `cas` are still stubs, and the scene index, the dynamic-input HUD and the
 * overlay hook arrive with later milestones. Until then the engine runs on these null objects.
 * They are typed, so the code that uses them compiles against the real shape, and each one says so
 * (`implementation: 'null'`), so a test or a panel can tell. Each interface here is PROVISIONAL:
 * it is the smallest contract the skeleton needs, and the milestone that builds the real package
 * replaces it with the package's own type and deletes the null object.
 *
 * Null implementations (PROGRESS.md lists the same set):
 * `NULL_MATH_GRAPH` (M13a), `NULL_SNAP_ENGINE` (M17a), `NULL_CAS_PROVIDER` (M24a),
 * `NULL_SCENE` (scene index, hit testing and bounds, M07a), `NULL_HUD` (dynamic input, M19a).
 */
import type { Rect, Vec2 } from '@dvizh/geom2d';
import type { PageId } from '@dvizh/schema';

export type Implementation = 'null' | 'real';

/** Placeholder for `MathGraph` from `@dvizh/graph`. */
export interface MathGraph {
  readonly implementation: Implementation;
  /** Bumps when any value changes. A null graph never changes. */
  readonly version: number;
}

export const NULL_MATH_GRAPH: MathGraph = Object.freeze({ implementation: 'null', version: 0 });

/** What a snap query yields. Placeholder for `SnapResult` from `@dvizh/snap`. */
export interface SnapResult {
  readonly point: Vec2;
}

/** Placeholder for `SnapEngine` from `@dvizh/snap`. */
export interface SnapEngine {
  readonly implementation: Implementation;
  /** The snapped point near `world`, or `null` when nothing is in range. */
  query(world: Vec2): SnapResult | null;
}

export const NULL_SNAP_ENGINE: SnapEngine = Object.freeze({
  implementation: 'null',
  query: () => null,
});

/** The null CAS cannot run anything; asking it rejects with this. */
export class CasUnavailableError extends Error {
  constructor() {
    super('The computer algebra system is not available yet.');
    this.name = 'CasUnavailableError';
  }
}

/** Placeholder for `CasProvider` from `@dvizh/cas`. */
export interface CasProvider {
  readonly implementation: Implementation;
  readonly available: boolean;
  /** Runs one CAS operation. Rejects with `CasUnavailableError` when not available. */
  run(operation: string, input: unknown): Promise<unknown>;
}

export const NULL_CAS_PROVIDER: CasProvider = Object.freeze({
  implementation: 'null',
  available: false,
  run: () => Promise.reject(new CasUnavailableError()),
});

/** Hit testing and bounds over the shown page. Placeholder for the scene index (`SceneIndex`). */
export interface SceneQuery {
  readonly implementation: Implementation;
  /** The bounds of everything on `pageId`, or `null` for an empty page. */
  contentBounds(pageId: PageId): Rect | null;
}

export const NULL_SCENE: SceneQuery = Object.freeze({
  implementation: 'null',
  contentBounds: () => null,
});

/** The dynamic input HUD (section 11.6). */
export interface HudHandle {
  readonly implementation: Implementation;
}

export const NULL_HUD: HudHandle = Object.freeze({ implementation: 'null' });

/** Asks the renderer to repaint the overlay layer (L5). */
export interface OverlayHandle {
  invalidate(): void;
}

/** The services a `BoardEngine` can be given in place of the null ones. */
export interface EngineServices {
  readonly graph: MathGraph;
  readonly snap: SnapEngine;
  readonly cas: CasProvider;
  readonly scene: SceneQuery;
  readonly hud: HudHandle;
}

export function nullServices(): EngineServices {
  return {
    graph: NULL_MATH_GRAPH,
    snap: NULL_SNAP_ENGINE,
    cas: NULL_CAS_PROVIDER,
    scene: NULL_SCENE,
    hud: NULL_HUD,
  };
}

/** Names of the services still running on a null implementation. */
export function nullServiceNames(services: EngineServices): string[] {
  return (Object.keys(services) as (keyof EngineServices)[]).filter(
    (name) => services[name].implementation === 'null',
  );
}

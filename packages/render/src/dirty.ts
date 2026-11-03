/**
 * Layer identities and dirty tracking (ARCHITECTURE.md section 10.1).
 *
 * | Layer | Content        | Surface                                        |
 * |-------|----------------|------------------------------------------------|
 * | L0    | Background     | Canvas 2D                                      |
 * | L1    | Static content | Canvas 2D, shared with L2                      |
 * | L2    | Hot content    | Same canvas as L1, drawn after it              |
 * | L3    | Wet ink        | Canvas 2D, separate                            |
 * | L4    | Active 3D      | Host element, `render3d` owns its WebGL canvas |
 * | L5    | Overlay        | Canvas 2D                                      |
 * | L6    | DOM overlay    | Host element for HTML                          |
 */

export const LAYER_IDS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const;
export type LayerId = (typeof LAYER_IDS)[number];

/**
 * Invalidating a layer also invalidates the layers that share its pixels and sit above it. The
 * only such pair is L1 and L2: they share one canvas, and repainting L1 wipes the hot content.
 *
 * The inverse never holds: invalidating a layer must not invalidate any layer BELOW it. A pen
 * sample (L3) or a snap glyph (L5) must never cost a background or content repaint.
 */
const ALSO_INVALIDATES: Readonly<Partial<Record<LayerId, readonly LayerId[]>>> = {
  L1: ['L2'],
};

export class DirtyTracker {
  readonly #dirty = new Set<LayerId>();

  invalidate(layer: LayerId): void {
    this.#dirty.add(layer);
    for (const dependent of ALSO_INVALIDATES[layer] ?? []) this.#dirty.add(dependent);
  }

  invalidateAll(): void {
    for (const layer of LAYER_IDS) this.invalidate(layer);
  }

  isDirty(layer: LayerId): boolean {
    return this.#dirty.has(layer);
  }

  get any(): boolean {
    return this.#dirty.size > 0;
  }

  /** Returns the dirty layers, bottom to top, and clears them. */
  take(): LayerId[] {
    const taken = LAYER_IDS.filter((layer) => this.#dirty.has(layer));
    this.#dirty.clear();
    return taken;
  }
}

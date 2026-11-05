/**
 * A test helper: the stroke-only content source the M06 tests were written against, rebuilt on the
 * item system (`SceneIndex` + `ItemDefRegistry` + `SceneContent`). Production code no longer has a
 * stroke-only path; these tests keep checking that strokes still draw exactly as they did.
 */
import type { SmoothingLevel } from '@dvizh/ink';
import type { StrokeItem, Theme } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { SceneContent, SceneIndex, createItemDefs } from '../src/index';

export interface StrokeContentOptions {
  readonly store: DocStore;
  readonly pageId: () => string | null;
  readonly theme: () => Theme;
  readonly smoothing: () => SmoothingLevel;
}

const EVERYWHERE = { x: -1e12, y: -1e12, w: 2e12, h: 2e12 };

export class StrokeContent extends SceneContent {
  readonly scene: SceneIndex;
  readonly #pageId: () => string | null;

  constructor(options: StrokeContentOptions) {
    const registry = createItemDefs();
    const scene = new SceneIndex({ store: options.store, registry });
    super({
      scene,
      registry,
      pageId: options.pageId as () => never,
      theme: options.theme,
      smoothing: options.smoothing,
    });
    this.scene = scene;
    this.#pageId = options.pageId;
  }

  /** The strokes of the shown page, bottom first. */
  strokes(): readonly StrokeItem[] {
    const pageId = this.#pageId();
    if (pageId === null) return [];
    return this.scene
      .query(pageId as never, EVERYWHERE)
      .filter((item): item is StrokeItem => item.type === 'stroke');
  }
}

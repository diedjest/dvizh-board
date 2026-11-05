import type { DrawContext } from '@dvizh/draw';
import {
  deterministicId,
  encodeStrokePoints,
  getTheme,
  type ItemId,
  type PageId,
  type StrokeItem,
} from '@dvizh/schema';
import { DocStore } from '@dvizh/store';
import { describe, expect, it } from 'vitest';
import { LayerManager, NORMAL_INK_COMPOSITING } from '../src/index';
import { StrokeContent } from './stroke-content';
import { createFakeEnvironment, type FakeCanvas } from './fakes';

const PAGE = deterministicId('page', 1) as PageId;

function stroke(tool: 'pen' | 'highlighter', n = 1): StrokeItem {
  const flat = [0, 0, 0.5, 10, 0, 0.5, 20, 5, 0.5, 40, 5, 0.5];
  return {
    id: deterministicId('item', n) as ItemId,
    typeName: 'item',
    type: 'stroke',
    pageId: PAGE,
    parentId: PAGE,
    index: `a${n}`,
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: {
      tool,
      style: { color: { token: 'highlight.yellow' }, width: 20, dash: 'solid', opacity: 1 },
      pressureEnabled: false,
      points: encodeStrokePoints(flat),
      bounds: [0, 0, 40, 5],
    },
  };
}

/** Records the order of blend changes and fills, and the blend each fill ran under. */
class Recorder implements DrawContext {
  readonly log: string[] = [];
  #blend = 'normal';
  readonly #stack: string[] = [];
  save(): void {
    this.#stack.push(this.#blend);
  }
  restore(): void {
    this.#blend = this.#stack.pop() ?? 'normal';
  }
  transform(): void {}
  clipRect(): void {}
  fillPath(): void {
    this.log.push(`fill:${this.#blend}`);
  }
  strokePath(): void {}
  text(): void {}
  glyphs(): void {}
  image(): void {}
  setBlend(mode: 'normal' | 'multiply'): void {
    this.#blend = mode;
    this.log.push(`blend:${mode}`);
  }
  setAlpha(): void {}
}

function draw(tool: 'pen' | 'highlighter'): string[] {
  const store = new DocStore();
  store.transact((tx) => tx.put(stroke(tool)));
  const content = new StrokeContent({
    store,
    pageId: () => PAGE,
    theme: () => getTheme('light'),
    smoothing: () => 'medium',
  });
  const dc = new Recorder();
  for (const drawable of content.query({ x: -100, y: -100, w: 500, h: 500 })) {
    dc.save();
    drawable.draw(dc);
    dc.restore();
  }
  return dc.log;
}

describe('a committed highlighter stroke (L1)', () => {
  it('is filled once, multiplied with what is under it', () => {
    expect(draw('highlighter')).toEqual(['blend:multiply', 'fill:multiply']);
  });

  it('leaves a pen stroke on normal blending', () => {
    expect(draw('pen')).toEqual(['fill:normal']);
  });
});

describe('the wet-ink canvas blend', () => {
  function setup(hint = false) {
    const env = createFakeEnvironment();
    const layers = new LayerManager(env.container, { document: env.doc, desynchronizedInk: hint });
    const canvases = env.document.canvases;
    const [l0, l1, l3, l5] = canvases as [FakeCanvas, FakeCanvas, FakeCanvas, FakeCanvas];
    const style = (c: FakeCanvas) => c.style as unknown as Record<string, string>;
    return { layers, l0, l1, l3, l5, style };
  }

  it('starts normal and fully opaque', () => {
    const { layers, l3, style } = setup();
    expect(layers.inkCompositing).toEqual(NORMAL_INK_COMPOSITING);
    expect(style(l3)['mixBlendMode']).toBeUndefined();
  });

  it('multiplies only the wet canvas, with the stroke opacity, and puts it back', () => {
    const { layers, l0, l1, l3, l5, style } = setup();
    layers.setInkCompositing({ blend: 'multiply', opacity: 0.6 });
    expect(style(l3)['mixBlendMode']).toBe('multiply');
    expect(style(l3)['opacity']).toBe('0.6');
    for (const other of [l0, l1, l5]) {
      expect(style(other)['mixBlendMode']).toBeUndefined();
      expect(style(other)['opacity']).toBeUndefined();
    }
    layers.setInkCompositing(NORMAL_INK_COMPOSITING);
    expect(style(l3)['mixBlendMode']).toBe('normal');
    expect(style(l3)['opacity']).toBe('1');
  });

  it('writes the style only when it changes', () => {
    const { layers, l3 } = setup();
    let writes = 0;
    const target = l3.style as unknown as Record<string, string>;
    const proxy = new Proxy(target, {
      set(object, key, value) {
        writes += 1;
        (object as Record<string | symbol, unknown>)[key] = value;
        return true;
      },
    });
    (l3 as unknown as { style: unknown }).style = proxy;
    layers.setInkCompositing({ blend: 'multiply', opacity: 1 });
    const first = writes;
    layers.setInkCompositing({ blend: 'multiply', opacity: 1 });
    expect(writes).toBe(first);
  });

  it('does not mark any layer dirty: it changes how L3 is shown, not what is on it', () => {
    const { layers } = setup();
    layers.drawDirty({} as never);
    expect(layers.hasDirty).toBe(false);
    layers.setInkCompositing({ blend: 'multiply', opacity: 1 });
    expect(layers.hasDirty).toBe(false);
  });

  it('reports the context attributes when the browser can, and null when it cannot', () => {
    const { layers } = setup(true);
    // The fake context has no getContextAttributes, so the page-side answer is "unknown".
    expect(layers.inkContextAttributes()).toBeNull();
  });
});

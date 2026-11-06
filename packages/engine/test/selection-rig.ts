/**
 * Helpers for the selection tests: fixtures written to the document without undo steps, and a
 * mouse that drives the real input pipeline of a headless engine.
 */
import { createItemDefs } from '@dvizh/render';
import {
  defaultStrokeStyle,
  encodeStrokePoints,
  newId,
  type ItemId,
  type PageId,
  type ShapeItem,
  type StrokeItem,
} from '@dvizh/schema';
import type { BoardEngine } from '../src/index';
import { ShapeSettingsStore, shapeRecord, topIndexes } from '../src/index';
import { key, raw } from './synthetic';
import type { Rig } from './rig';

export interface Pt {
  x: number;
  y: number;
}

export const registry = createItemDefs();

export function pageOf(engine: BoardEngine): PageId {
  return engine.board.view.currentPageId as PageId;
}

let clock = 1_000;
export function tick(ms = 20): number {
  clock += ms;
  return clock;
}

export interface RectOptions {
  rotation?: number;
  locked?: boolean;
  kind?: ShapeItem['props']['kind'];
  stroke?: Partial<ShapeItem['props']['stroke']>;
}

/** Adds a box shape without an undo step. */
export function addRect(
  rig: Rig,
  x: number,
  y: number,
  w: number,
  h: number,
  options: RectOptions = {},
): ShapeItem {
  const page = pageOf(rig.engine);
  const settings = new ShapeSettingsStore().getState();
  const base = shapeRecord({
    kind: options.kind ?? 'rect',
    geometry: { x, y, w, h },
    settings,
    pageId: page,
    index: topIndexes(rig.engine.store, page, 1)[0] as string,
  });
  const record: ShapeItem = {
    ...base,
    rotation: options.rotation ?? 0,
    locked: options.locked ?? false,
    props: { ...base.props, stroke: { ...base.props.stroke, ...options.stroke } },
  };
  rig.engine.store.transact((tx) => tx.put(record), { origin: 'system' });
  return record;
}

/** Adds a pen stroke through the given local points, without an undo step. */
export function addStroke(
  rig: Rig,
  x: number,
  y: number,
  points: readonly (readonly [number, number])[],
  options: { rotation?: number; locked?: boolean; width?: number } = {},
): StrokeItem {
  const page = pageOf(rig.engine);
  const flat: number[] = [];
  for (const [px, py] of points) flat.push(px, py, 0.5);
  const f = flat.map((v) => Math.fround(v));
  const xs = points.map(([px]) => Math.fround(px));
  const ys = points.map(([, py]) => Math.fround(py));
  const record: StrokeItem = {
    id: newId('item'),
    typeName: 'item',
    type: 'stroke',
    pageId: page,
    parentId: page,
    index: topIndexes(rig.engine.store, page, 1)[0] as string,
    x,
    y,
    rotation: options.rotation ?? 0,
    opacity: 1,
    locked: options.locked ?? false,
    props: {
      tool: 'pen',
      style: { ...defaultStrokeStyle(), width: options.width ?? 4 },
      pressureEnabled: false,
      points: encodeStrokePoints(f),
      bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    },
  };
  rig.engine.store.transact((tx) => tx.put(record), { origin: 'system' });
  return record;
}

export function itemOf<T extends ShapeItem | StrokeItem>(rig: Rig, id: ItemId): T {
  const item = rig.engine.store.get<T>(id as T['id']);
  if (item === undefined) throw new Error(`No item ${id}`);
  return item;
}

export function selection(rig: Rig): readonly ItemId[] {
  return rig.engine.session.getState().selection;
}

/** A mouse. Every call is one real pointer event through the input pipeline. */
export class Mouse {
  #last: Pt = { x: 0, y: 0 };
  #shift = false;
  constructor(
    private readonly rig: Rig,
    private readonly id = 1,
  ) {}

  get pos(): Pt {
    return this.#last;
  }

  down(p: Pt, options: { shift?: boolean; gap?: number } = {}): this {
    this.#shift = options.shift ?? false;
    this.rig.engine.input.pointer(
      raw('down', { ...p, id: this.id, t: tick(options.gap ?? 400), shift: this.#shift }),
    );
    this.#last = p;
    return this;
  }

  move(p: Pt, options: { shift?: boolean } = {}): this {
    if (options.shift !== undefined) this.#shift = options.shift;
    this.rig.engine.input.pointer(
      raw('move', { ...p, id: this.id, t: tick(), shift: this.#shift }),
    );
    this.#last = p;
    return this;
  }

  up(p: Pt = this.#last, options: { shift?: boolean } = {}): this {
    if (options.shift !== undefined) this.#shift = options.shift;
    this.rig.engine.input.pointer(raw('up', { ...p, id: this.id, t: tick(), shift: this.#shift }));
    this.#last = p;
    this.#shift = false;
    return this;
  }

  /** Moves in `steps` equal steps from the last position to `to`. */
  glide(to: Pt, steps = 4, options: { shift?: boolean } = {}): this {
    const from = this.#last;
    for (let i = 1; i <= steps; i += 1) {
      this.move(
        { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps },
        options,
      );
    }
    return this;
  }

  drag(from: Pt, to: Pt, options: { shift?: boolean; steps?: number } = {}): this {
    this.down(from, options);
    this.glide(to, options.steps ?? 4, options);
    return this.up(to, options);
  }

  click(p: Pt, options: { shift?: boolean } = {}): this {
    return this.down(p, options).up(p, options);
  }

  shiftKey(): void {
    this.rig.engine.input.keyDown(key('down', 'Shift', { shiftKey: true, code: 'ShiftLeft' }));
  }
}

export function pressEscape(rig: Rig): void {
  rig.engine.input.keyDown(key('down', 'Escape', { code: 'Escape' }));
}

export function pressDelete(rig: Rig): void {
  rig.engine.input.keyDown(key('down', 'Delete', { code: 'Delete' }));
}

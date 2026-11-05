/**
 * The Pen tool (ARCHITECTURE.md sections 4.3 flow A and 13.1).
 *
 * Pointer down starts a stroke. Every move adds all its coalesced samples, unsmoothed, to a
 * `StrokeBuilder`, and asks for a redraw of the wet layer; the wet layer is drawn in the next frame
 * from the points so far plus the browser's predicted samples (which exist only there and are
 * never stored). Pointer up commits the whole stroke as one transaction, so it is one undo step,
 * and clears the wet layer; the committed stroke appears on L1 and the wet ink goes away in the
 * same frame, because both are redraws requested before that frame's draw phase.
 */
import type { DrawContext, PathData } from '@dvizh/draw';
import {
  ChunkPathCache,
  PressureModel,
  StrokeBuilder,
  penWidth,
  type PressureMode,
  type SmoothingLevel,
  type StrokeRenderOptions,
} from '@dvizh/ink';
import { resolveColor, type Camera } from '@dvizh/render';
import type { StrokeStyle } from '@dvizh/schema';
import type { BoardPointerEvent, PointerSample } from '../input/types';
import { strokeRecords, topIndexes } from '../ink/records';
import type { WetPainter } from '../ink/wet';
import { IDLE, Tool, ToolState, type ToolContext } from './tool';

export const PEN_TOOL_ID = 'pen';

/** The label the pen's transaction carries: what the history shows for the undo step. */
export const STROKE_ADD_LABEL = 'stroke.add';

/** The child state while the pen is down. */
export class PenDrawing extends ToolState {
  #pointerId = -1;
  #builder = new StrokeBuilder();
  #model = new PressureModel('constant');
  #lastPressure = 0.5;
  #predicted: { x: number; y: number; pressure: number }[] = [];
  #style: StrokeStyle = { color: { token: 'ink.default' }, width: 4, dash: 'solid', opacity: 1 };
  #closed: { smoothing: SmoothingLevel; paths: (readonly PathData[])[] } = {
    smoothing: 'medium',
    paths: [],
  };
  /** The paths of the chunk being filled, kept between frames so only its newest part is redone. */
  #live: { origin: object; smoothing: SmoothingLevel; cache: ChunkPathCache } | null = null;
  #painter: WetPainter | null = null;

  constructor(ctx: ToolContext) {
    super(ctx);
    this.cursor = 'crosshair';
  }

  override enter(info?: unknown): void {
    const e = info as BoardPointerEvent;
    const settings = this.ctx.ink.settings.getState();
    this.#pointerId = e.pointerId;
    this.#style = {
      color: settings.color,
      width: penWidth(settings.widthPreset),
      dash: settings.dash,
      opacity: 1,
    };
    const mode: PressureMode = e.hasPressure
      ? 'device'
      : settings.mouseThinning === 'velocity'
        ? 'velocity'
        : 'constant';
    this.#model = new PressureModel(mode);
    this.#builder = new StrokeBuilder();
    this.#closed = { smoothing: 'medium', paths: [] };
    this.#live = null;
    this.#addSamples(e.samples);

    const painter: WetPainter = (dc, camera) => this.#paint(dc, camera);
    this.#painter = painter;
    this.ctx.ink.wet.set(painter);
    this.ctx.ink.wet.markInput();
  }

  override onPointerMove(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId) return;
    this.#addSamples(e.samples);
    // The prediction is replaced by every event and only ever drawn; the builder never sees it.
    this.#predicted = e.predicted.map((sample) => ({
      x: sample.world.x,
      y: sample.world.y,
      pressure: this.#lastPressure,
    }));
    this.ctx.ink.wet.markInput();
  }

  override onPointerUp(e: BoardPointerEvent): void {
    if (e.pointerId !== this.#pointerId) return;
    // Where the pen was lifted counts as a point, but its pressure does not: most pens report 0
    // on release, which would thin the end of every stroke.
    const last = e.samples[e.samples.length - 1];
    if (last !== undefined) this.#builder.append(last.world.x, last.world.y, this.#lastPressure);
    this.#predicted = [];
    this.#commit();
    this.transition(IDLE);
  }

  override onCancel(): void {
    this.#predicted = [];
    this.#builder = new StrokeBuilder();
    this.#closed = { smoothing: 'medium', paths: [] };
    this.#live = null;
    this.#clearWet();
  }

  override exit(): void {
    this.#clearWet();
  }

  /** Stores the samples of one pointer event: all of them, oldest first. */
  #addSamples(samples: readonly PointerSample[]): void {
    for (const sample of samples) {
      const pressure = this.#model.next({
        x: sample.screen.x,
        y: sample.screen.y,
        time: sample.time,
        pressure: sample.pressure,
      });
      if (this.#builder.append(sample.world.x, sample.world.y, pressure)) {
        this.#lastPressure = pressure;
      }
    }
  }

  #renderOptions(): StrokeRenderOptions {
    return {
      size: this.#style.width,
      pressureEnabled: this.#model.enabled,
      smoothing: this.ctx.ink.settings.getState().smoothing,
      dash: this.#style.dash,
    };
  }

  #paint(dc: DrawContext, camera: Camera): void {
    const options = this.#renderOptions();
    const fill = {
      color: resolveColor(this.#style.color, this.ctx.ink.theme()),
      opacity: this.#style.opacity,
    };
    dc.save();
    try {
      dc.transform(camera.matrix());
      // Chunks that are full never change: draw each from paths made once. A chunk that was being
      // filled on the last frame hands over the paths it already has.
      if (this.#closed.smoothing !== options.smoothing) {
        this.#closed = { smoothing: options.smoothing, paths: [] };
      }
      const closed = this.#builder.closedChunks;
      for (let i = 0; i < closed.length; i += 1) {
        const chunk = closed[i];
        if (chunk === undefined) continue;
        let paths = this.#closed.paths[i];
        if (paths === undefined) {
          const live = this.#live;
          const cache =
            live !== null && live.origin === chunk.origin && live.smoothing === options.smoothing
              ? live.cache
              : new ChunkPathCache(options);
          paths = cache.paths(chunk.points, chunk.points.length / 3);
          this.#closed.paths[i] = paths;
        }
        this.#fillChunk(dc, chunk.origin, paths, fill);
      }
      // The chunk being filled: what is already final is kept, the newest dash and the prediction
      // are redone each frame.
      const active = this.#builder.active();
      if (active === null) {
        this.#live = null;
      } else {
        let live = this.#live;
        if (
          live === null ||
          live.origin !== active.origin ||
          live.smoothing !== options.smoothing
        ) {
          live = {
            origin: active.origin,
            smoothing: options.smoothing,
            cache: new ChunkPathCache(options),
          };
          this.#live = live;
        }
        const withPrediction = this.#builder.withPredicted(this.#predicted);
        if (withPrediction !== null) {
          const paths = live.cache.paths(withPrediction.points, active.points.length / 3);
          this.#fillChunk(dc, active.origin, paths, fill);
        }
      }
    } finally {
      dc.restore();
    }
  }

  #fillChunk(
    dc: DrawContext,
    origin: { readonly x: number; readonly y: number },
    paths: readonly PathData[],
    fill: { color: string; opacity: number },
  ): void {
    dc.save();
    dc.transform([1, 0, 0, 1, origin.x, origin.y]);
    for (const path of paths) dc.fillPath(path, fill);
    dc.restore();
  }

  /** Adds the stroke to the document as one transaction (one undo step). */
  #commit(): void {
    const ink = this.ctx.ink;
    const pageId = ink.page();
    const chunks = this.#builder.chunks();
    try {
      if (pageId === null || ink.readOnly() || chunks.length === 0) return;
      const records = strokeRecords({
        chunks,
        pageId,
        tool: 'pen',
        style: this.#style,
        pressureEnabled: this.#model.enabled,
        indexes: topIndexes(this.ctx.store, pageId, chunks.length),
      });
      this.ctx.store.transact(
        (tx) => {
          for (const record of records) tx.put(record);
        },
        { label: STROKE_ADD_LABEL },
      );
    } finally {
      // The store has told its subscribers, so L1 is already marked for a repaint that includes the
      // stroke; clearing the wet layer now puts both in the same frame.
      this.#clearWet();
    }
  }

  #clearWet(): void {
    const painter = this.#painter;
    this.#painter = null;
    if (painter !== null) this.ctx.ink.wet.clear(painter);
  }
}

export class PenTool extends Tool {
  readonly id = PEN_TOOL_ID;
  /** A pen's barrel button or eraser end erases for that stroke (once an eraser exists). */
  override eraserOverride = true;

  constructor(ctx: ToolContext) {
    super(ctx);
    this.children = { drawing: PenDrawing };
    this.cursor = 'crosshair';
  }

  override onPointerDown(e: BoardPointerEvent): void {
    // The primary button, a finger, or a pen tip. A barrel button or eraser end is not a stroke.
    if (e.button !== 0 || e.eraser) return;
    if (this.ctx.ink.readOnly() || this.ctx.ink.page() === null) return;
    this.transition('drawing', e);
  }
}

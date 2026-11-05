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
  PressureModel,
  StrokeBuilder,
  penWidth,
  strokePath,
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
  #closed: { smoothing: SmoothingLevel; paths: PathData[] } = { smoothing: 'medium', paths: [] };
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
      // Chunks that are full never change: draw each from a path made once.
      if (this.#closed.smoothing !== options.smoothing) {
        this.#closed = { smoothing: options.smoothing, paths: [] };
      }
      const closed = this.#builder.closedChunks;
      for (let i = 0; i < closed.length; i += 1) {
        const chunk = closed[i];
        if (chunk === undefined) continue;
        const path = (this.#closed.paths[i] ??= strokePath(chunk.points, options));
        dc.save();
        dc.transform([1, 0, 0, 1, chunk.origin.x, chunk.origin.y]);
        dc.fillPath(path, fill);
        dc.restore();
      }
      // The chunk being filled, plus the prediction, is redrawn whole each frame.
      const live = this.#builder.withPredicted(this.#predicted);
      if (live !== null) {
        dc.save();
        dc.transform([1, 0, 0, 1, live.origin.x, live.origin.y]);
        dc.fillPath(strokePath(live.points, options), fill);
        dc.restore();
      }
    } finally {
      dc.restore();
    }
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

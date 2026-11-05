/**
 * Spike S1 harness (ARCHITECTURE.md 23.1): does `desynchronized: true` lower pen latency, and can
 * wet ink hand off to L1 without flicker?
 *
 * Development only. It opens the real `BoardEngine` on a throwaway board, so the pen, the wet
 * layer and the handoff are the ones the app uses, and it lets a person draw with a real pen while
 * it records:
 *
 * - input to draw time, from the pen event's own time stamp to the end of the wet paint, split
 *   into the time the event waited before reaching the page and the time the page took;
 * - for every committed stroke, whether L1 painted and the wet layer was cleared in the same frame
 *   (what the page can see of the handoff);
 * - every time the person presses "Flicker seen", because only eyes (or a slow motion camera) see
 *   what the compositor presents. The page cannot.
 *
 * `desynchronized` is fixed when a canvas context is created, so the toggle unmounts the engine's
 * canvases and mounts new ones. Nothing here turns the `features.lowLatencyCanvas` flag on for the
 * app, and nothing is saved to the preferences.
 *
 * The strings on this page are developer diagnostics, not product text, so they bypass `t()`
 * (the same exception as the desktop smoke path). Colors are CSS system colors.
 */
import type { Platform } from '@dvizh/platform';
import { createSchemaRegistry } from '@dvizh/schema';
import { BoardEngine, type EngineErrorSite } from '../engine';
import { BoardLibrary } from '../library';
import { STROKE_ADD_LABEL } from '../tools/pen';

// --- Numbers ----------------------------------------------------------------------------------

export interface Stat {
  readonly n: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

/** Median, 95th percentile and maximum of `values` (nearest rank), or null for none. */
export function stat(values: readonly number[]): Stat | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number): number =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] as number;
  const round = (v: number): number => Math.round(v * 100) / 100;
  return {
    n: sorted.length,
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted[sorted.length - 1] as number),
  };
}

// --- Report -----------------------------------------------------------------------------------

export interface HandoffRecord {
  /** 1 for the first stroke of this mode. */
  readonly stroke: number;
  /** The frame in which the stroke reached the store. */
  readonly committedAtFrame: number;
  /** The frame in which the page next painted. */
  readonly paintedInFrame: number;
  /** L1 painted in that frame. */
  readonly l1Painted: boolean;
  /** The wet layer was cleared (painted empty) in that frame. */
  readonly wetCleared: boolean;
  readonly ok: boolean;
}

export interface FlickerMark {
  /** Seconds since the harness opened. */
  readonly atSeconds: number;
  /** The mode that was running (`desynchronized` requested). */
  readonly desynchronized: boolean;
  /** Strokes committed in this mode when it was marked. */
  readonly afterStroke: number;
  readonly note: string;
}

export interface ModeReport {
  readonly desynchronizedRequested: boolean;
  /** What the browser reports for the wet canvas (`getContextAttributes`), or null if it cannot say. */
  readonly desynchronizedGranted: boolean | null;
  readonly strokes: number;
  /** Pen events that reached the wet layer. */
  readonly inputs: number;
  /** Time a real (trusted) pen event waited between its own time stamp and reaching the page. */
  readonly queueMs: Stat | null;
  /** From the event reaching the tool to the end of the wet paint. */
  readonly inputToDrawMs: Stat | null;
  /** The two added: from the event's time stamp to the end of the wet paint, per sample of each. */
  readonly stampToDrawMsEstimate: number | null;
  /** Share of inputs drawn in the very next frame. */
  readonly nextFrameShare: number | null;
  readonly wetPaintMs: Stat | null;
  readonly handoffs: {
    readonly count: number;
    readonly ok: number;
    readonly split: number;
    readonly records: readonly HandoffRecord[];
  };
  readonly flickerMarks: readonly FlickerMark[];
}

export interface S1Report {
  readonly spike: 'S1';
  readonly at: string;
  readonly environment: Readonly<Record<string, unknown>>;
  /** Trusted (not synthetic) pointer events seen, by type: proof that a real pen was used. */
  readonly pointerTypes: Readonly<Record<string, number>>;
  readonly penPressureSeen: boolean;
  /** Mean number of samples the pen delivered per move event (above 1 means a high-rate pen). */
  readonly coalescedPerMove: number | null;
  /** True when synthetic strokes (`Run synthetic strokes`) contributed to the numbers. */
  readonly includesSynthetic: boolean;
  readonly synchronized: ModeReport;
  readonly desynchronized: ModeReport;
}

// --- Harness ----------------------------------------------------------------------------------

export interface LowLatencyHarness {
  readonly ready: true;
  readonly engine: BoardEngine;
  /** Errors the engine reported, as text. */
  readonly errors: string[];
  /** Whether the wet canvas is currently requested as desynchronized. */
  readonly desynchronized: boolean;
  /** Recreates the engine's canvases with the hint on or off. Numbers so far are kept per mode. */
  setDesynchronized(on: boolean): void;
  /** Records that the person saw the wet ink and the committed stroke flicker at the handoff. */
  markFlicker(note?: string): void;
  /** Draws strokes with synthetic pen events, paced by animation frames, in the current mode. */
  runSynthetic(options?: { strokes?: number; points?: number }): Promise<void>;
  /** Clears the numbers of both modes. */
  reset(): void;
  report(): S1Report;
  dispose(): Promise<void>;
}

export interface LowLatencyHarnessOptions {
  readonly platform: Platform;
  /** Receives diagnostic lines (`S1-REPORT {...}`); the desktop app sends them to its native log. */
  readonly log?: (line: string) => void;
  /** Start with the desynchronized hint on. Default off, the shipped setting. */
  readonly desynchronized?: boolean;
}

declare global {
  interface Window {
    __dvizhS1Harness?: LowLatencyHarness;
  }
}

interface Accumulator {
  strokes: number;
  inputs: number;
  queue: number[];
  latency: number[];
  frameGaps: number[];
  paint: number[];
  handoffs: HandoffRecord[];
  flicker: FlickerMark[];
  granted: boolean | null;
}

function emptyAccumulator(): Accumulator {
  return {
    strokes: 0,
    inputs: 0,
    queue: [],
    latency: [],
    frameGaps: [],
    paint: [],
    handoffs: [],
    flicker: [],
    granted: null,
  };
}

const MAX_HANDOFF_RECORDS_IN_REPORT = 40;

/** Opens the harness over `container`. */
export async function mountLowLatencyHarness(
  container: HTMLElement,
  options: LowLatencyHarnessOptions,
): Promise<LowLatencyHarness> {
  const log = options.log ?? ((): void => undefined);
  const errors: string[] = [];
  const platform = options.platform;
  const library = new BoardLibrary(platform);
  const id = await library.create('Spike S1');
  const session = await platform.boards.open(id);

  container.style.position = 'fixed';
  container.style.inset = '0';
  const host = document.createElement('div');
  host.dataset['testid'] = 's1-host';
  host.style.cssText = 'position:absolute;inset:0;background:Canvas;';
  container.append(host);

  const engine = await BoardEngine.open(
    { platform, registries: { schema: createSchemaRegistry() }, board: session },
    {
      initialPageTitle: 'Page 1',
      dev: true,
      onError: (error: unknown, site: EngineErrorSite) => {
        errors.push(`${site}: ${error instanceof Error ? error.message : String(error)}`);
      },
    },
  );

  const startedAt = performance.now();
  const modes: Record<'sync' | 'desync', Accumulator> = {
    sync: emptyAccumulator(),
    desync: emptyAccumulator(),
  };
  const pointerTypes: Record<string, number> = {};
  let pressureSeen = false;
  let coalescedSum = 0;
  let coalescedMoves = 0;
  let includesSynthetic = false;
  let synthetic = false;
  let desync = options.desynchronized === true;
  let detach: (() => void) | null = null;
  let environment: Record<string, unknown> = {};
  let disposed = false;

  const current = (): Accumulator => (desync ? modes.desync : modes.sync);

  // --- Pointer observation (capture phase, before the engine sees the event) ----------------
  const onPointer = (event: Event): void => {
    const e = event as PointerEvent;
    if (!e.isTrusted || synthetic) return;
    const acc = current();
    if (e.type === 'pointermove' && e.buttons !== 0) {
      acc.queue.push(performance.now() - e.timeStamp);
      if (typeof e.getCoalescedEvents === 'function') {
        coalescedSum += Math.max(1, e.getCoalescedEvents().length);
        coalescedMoves += 1;
      }
    }
    if (e.type === 'pointerdown') {
      pointerTypes[e.pointerType] = (pointerTypes[e.pointerType] ?? 0) + 1;
      if (e.pointerType === 'pen' && e.pressure > 0 && e.pressure !== 0.5) pressureSeen = true;
    }
  };
  host.addEventListener('pointerdown', onPointer, { capture: true });
  host.addEventListener('pointermove', onPointer, { capture: true });

  // --- Handoff monitor ------------------------------------------------------------------------
  /** Set when a stroke reaches the store; the next painted frame is the handoff frame. */
  let pendingCommit: { stroke: number; frame: number } | null = null;
  const unsubscribeStore = engine.store.subscribe((batch) => {
    if (batch.label !== STROKE_ADD_LABEL) return;
    const acc = current();
    acc.strokes += 1;
    pendingCommit = { stroke: acc.strokes, frame: engine.renderer.core?.scheduler.frameCount ?? 0 };
  });

  const attachMonitor = (): void => {
    detach?.();
    const core = engine.renderer.core;
    if (core === null) return;
    let previous = core.layers.paintCounts;
    const off = core.scheduler.on('draw', (frame) => {
      const counts = core.layers.paintCounts;
      const l1 = counts.L1 > previous.L1;
      const l3 = counts.L3 > previous.L3;
      previous = counts;
      const commit = pendingCommit;
      if (commit === null) return;
      pendingCommit = null;
      const wetCleared = l3 && !engine.renderer.wet.active;
      const ok = l1 && wetCleared;
      const record: HandoffRecord = {
        stroke: commit.stroke,
        committedAtFrame: commit.frame,
        paintedInFrame: frame.index,
        l1Painted: l1,
        wetCleared,
        ok,
      };
      const acc = current();
      acc.handoffs.push(record);
      if (!ok) log(`S1-HANDOFF-SPLIT ${JSON.stringify(record)}`);
    });
    detach = off;
    current().granted = core.layers.inkContextAttributes()?.desynchronized ?? null;
  };

  /** Moves what the wet layer measured into the running mode's totals and starts it afresh. */
  const harvest = (): void => {
    const wet = engine.renderer.wet;
    const stats = wet.stats();
    const acc = current();
    acc.inputs += stats.inputs;
    acc.latency.push(...stats.latencies);
    acc.frameGaps.push(...stats.frameGaps);
    acc.paint.push(...stats.paintDurations);
    wet.resetStats();
  };

  const mount = (): void => {
    engine.renderer.setLowLatencyCanvas(desync);
    engine.mount(host);
    attachMonitor();
  };
  mount();
  engine.tools.activate('pen');

  const buildMode = (acc: Accumulator, requested: boolean): ModeReport => {
    const queue = stat(acc.queue);
    const draw = stat(acc.latency);
    const next = acc.frameGaps.length === 0 ? null : acc.frameGaps.filter((g) => g <= 1).length;
    return {
      desynchronizedRequested: requested,
      desynchronizedGranted: acc.granted,
      strokes: acc.strokes,
      inputs: acc.inputs,
      queueMs: queue,
      inputToDrawMs: draw,
      stampToDrawMsEstimate:
        queue !== null && draw !== null ? Math.round((queue.p50 + draw.p50) * 100) / 100 : null,
      nextFrameShare:
        next === null ? null : Math.round((next / acc.frameGaps.length) * 1000) / 1000,
      wetPaintMs: stat(acc.paint),
      handoffs: {
        count: acc.handoffs.length,
        ok: acc.handoffs.filter((h) => h.ok).length,
        split: acc.handoffs.filter((h) => !h.ok).length,
        records: acc.handoffs.slice(-MAX_HANDOFF_RECORDS_IN_REPORT),
      },
      flickerMarks: acc.flicker,
    };
  };

  const measureFrame = (): Promise<number> =>
    new Promise((resolve) => {
      const times: number[] = [];
      const step = (time: number): void => {
        times.push(time);
        if (times.length < 31) requestAnimationFrame(step);
        else {
          const gaps = times.slice(1).map((t, i) => t - (times[i] as number));
          resolve(stat(gaps)?.p50 ?? 0);
        }
      };
      requestAnimationFrame(step);
    });

  void measureFrame().then((frameMs) => {
    environment = {
      ...environment,
      frameIntervalMs: frameMs,
      refreshHzEstimate: frameMs > 0 ? Math.round(1000 / frameMs) : null,
    };
  });
  const nav = navigator as Navigator & { ink?: unknown };
  environment = {
    userAgent: navigator.userAgent,
    devicePixelRatio: window.devicePixelRatio,
    screen: `${screen.width}x${screen.height}`,
    maxTouchPoints: navigator.maxTouchPoints,
    pointerFine: window.matchMedia('(pointer: fine)').matches,
    hasCoalescedEvents: typeof PointerEvent.prototype.getCoalescedEvents === 'function',
    hasPredictedEvents: typeof PointerEvent.prototype.getPredictedEvents === 'function',
    inkApi: 'ink' in nav,
    platform: platform.info,
  };

  const buildReport = (): S1Report => {
    harvest();
    return {
      spike: 'S1',
      at: new Date().toISOString(),
      environment,
      pointerTypes: { ...pointerTypes },
      penPressureSeen: pressureSeen,
      coalescedPerMove:
        coalescedMoves === 0 ? null : Math.round((coalescedSum / coalescedMoves) * 100) / 100,
      includesSynthetic,
      synchronized: buildMode(modes.sync, false),
      desynchronized: buildMode(modes.desync, true),
    };
  };

  // --- Panel ----------------------------------------------------------------------------------
  const panel = document.createElement('div');
  panel.dataset['testid'] = 's1-panel';
  panel.style.cssText =
    'position:fixed;top:8px;right:8px;width:380px;max-height:calc(100vh - 16px);overflow:auto;' +
    'z-index:2147483000;background:Canvas;color:CanvasText;border:1px solid GrayText;' +
    'font:12px/1.4 ui-monospace,Consolas,monospace;padding:8px;box-sizing:border-box;';
  const readout = document.createElement('pre');
  readout.dataset['testid'] = 's1-readout';
  readout.style.cssText = 'margin:8px 0 0;white-space:pre-wrap;';
  const buttons = document.createElement('div');
  buttons.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
  const button = (label: string, testId: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.dataset['testid'] = testId;
    b.style.cssText = 'font:inherit;padding:4px 8px;';
    b.addEventListener('click', onClick);
    buttons.append(b);
    return b;
  };

  const flickerMark = (note = ''): void => {
    const acc = current();
    acc.flicker.push({
      atSeconds: Math.round((performance.now() - startedAt) / 10) / 100,
      desynchronized: desync,
      afterStroke: acc.strokes,
      note,
    });
    log(`S1-FLICKER ${JSON.stringify(acc.flicker[acc.flicker.length - 1])}`);
    refresh();
  };

  const setMode = (on: boolean): void => {
    if (on === desync) return;
    harvest();
    engine.unmount();
    desync = on;
    pendingCommit = null;
    mount();
    refresh();
  };

  const emitReport = (): S1Report => {
    const report = buildReport();
    log(`S1-REPORT ${JSON.stringify(report)}`);
    return report;
  };

  const modeButton = button('', 's1-toggle', () => setMode(!desync));
  button('Pen (P)', 's1-pen', () => engine.tools.activate('pen'));
  button('Highlighter (I)', 's1-highlighter', () => engine.tools.activate('highlighter'));
  button('Flicker seen (F)', 's1-flicker', () => flickerMark());
  button('Run synthetic strokes', 's1-synthetic', () => void runSynthetic());
  button('Reset numbers', 's1-reset', () => reset());
  button('Copy report', 's1-copy', () => {
    const report = emitReport();
    void navigator.clipboard?.writeText(JSON.stringify(report, null, 2)).catch(() => undefined);
  });

  const line = (label: string, value: unknown): string => `${label.padEnd(20)}${String(value)}`;
  const fmt = (s: Stat | null): string =>
    s === null ? 'no data' : `p50 ${s.p50}  p95 ${s.p95}  max ${s.max}  (n ${s.n})`;
  const refresh = (): void => {
    if (disposed) return;
    modeButton.textContent = `desynchronized: ${desync ? 'ON' : 'OFF'} (D)`;
    const r = buildReport();
    const m = desync ? r.desynchronized : r.synchronized;
    readout.textContent = [
      line('mode requested', desync ? 'desynchronized' : 'normal'),
      line(
        'browser granted',
        m.desynchronizedGranted === null ? 'unknown' : m.desynchronizedGranted,
      ),
      line(
        'pointers seen',
        JSON.stringify(r.pointerTypes) + (r.penPressureSeen ? ' pressure' : ''),
      ),
      line('samples per move', r.coalescedPerMove ?? 'n/a'),
      line('strokes', m.strokes),
      line('queue ms', fmt(m.queueMs)),
      line('input->draw ms', fmt(m.inputToDrawMs)),
      line('stamp->draw ms', m.stampToDrawMsEstimate ?? 'n/a'),
      line('next-frame share', m.nextFrameShare ?? 'n/a'),
      line('wet paint ms', fmt(m.wetPaintMs)),
      line('handoffs ok/split', `${m.handoffs.ok}/${m.handoffs.split}`),
      line('flicker seen', m.flickerMarks.length),
      line('frame ms', (r.environment['frameIntervalMs'] as number | undefined) ?? '...'),
      line('synthetic input', r.includesSynthetic),
      errors.length > 0 ? line('ERRORS', errors.join(' | ')) : '',
    ]
      .filter((l) => l !== '')
      .join('\n');
  };

  panel.append(buttons, readout);
  container.append(panel);
  refresh();
  const timer = window.setInterval(() => {
    // Rewriting text while a stroke is being drawn would add its own cost to what is measured.
    if (!engine.tools.busy) refresh();
  }, 500);

  const onKey = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      flickerMark();
    } else if (event.key === 'd' || event.key === 'D') {
      event.preventDefault();
      setMode(!desync);
    }
  };
  window.addEventListener('keydown', onKey);

  // --- Synthetic strokes ----------------------------------------------------------------------
  const frame = (): Promise<void> =>
    new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const fire = (type: string, x: number, y: number, buttonsDown: number): void => {
    host.dispatchEvent(
      new PointerEvent(type, {
        pointerId: 7,
        pointerType: 'pen',
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: type === 'pointermove' ? -1 : 0,
        buttons: buttonsDown,
        pressure: buttonsDown === 0 ? 0 : 0.5,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  async function runSynthetic(run: { strokes?: number; points?: number } = {}): Promise<void> {
    const strokes = run.strokes ?? 8;
    const points = run.points ?? 90;
    const rect = host.getBoundingClientRect();
    includesSynthetic = true;
    synthetic = true;
    try {
      for (let s = 0; s < strokes; s += 1) {
        const y0 = rect.top + 120 + (s % 6) * 70;
        const x0 = rect.left + 80;
        fire('pointerdown', x0, y0, 1);
        await frame();
        for (let i = 1; i <= points; i += 1) {
          fire('pointermove', x0 + i * 6, y0 + Math.sin(i / 6 + s) * 24, 1);
          await frame();
        }
        fire('pointerup', x0 + points * 6, y0, 0);
        // Let the handoff frame run and be recorded before the next stroke starts.
        await frame();
        await frame();
      }
    } finally {
      synthetic = false;
    }
    refresh();
  }

  function reset(): void {
    harvest();
    modes.sync = emptyAccumulator();
    modes.desync = emptyAccumulator();
    for (const key of Object.keys(pointerTypes)) delete pointerTypes[key];
    pressureSeen = false;
    coalescedSum = 0;
    coalescedMoves = 0;
    includesSynthetic = false;
    pendingCommit = null;
    attachMonitor();
    refresh();
  }

  const api: LowLatencyHarness = {
    ready: true,
    engine,
    errors,
    get desynchronized() {
      return desync;
    },
    setDesynchronized: setMode,
    markFlicker: flickerMark,
    runSynthetic,
    reset,
    report: emitReport,
    dispose: async () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKey);
      host.removeEventListener('pointerdown', onPointer, { capture: true });
      host.removeEventListener('pointermove', onPointer, { capture: true });
      detach?.();
      unsubscribeStore();
      await engine.dispose();
      panel.remove();
      host.remove();
      await library.delete(id);
      if (window.__dvizhS1Harness === api) delete window.__dvizhS1Harness;
    },
  };
  window.__dvizhS1Harness = api;
  return api;
}

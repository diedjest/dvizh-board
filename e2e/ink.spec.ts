import { expect, test, type Page } from '@playwright/test';

/**
 * The pen in a real browser (M06a). Most tests use the engine harness (`/?harness=engine`): the real
 * `BoardEngine` with its real canvases, over the whole page, and `window.__dvizh` to look inside.
 * The tests that need the React shell (the ink options, saved preferences) use the app itself.
 */

interface WetStats {
  inputs: number;
  paints: number;
  latencies: number[];
  frameGaps: number[];
  paintDurations: number[];
}

interface EngineView {
  tools: { activeId: string | null; busy: boolean; activate(id: string): void };
  store: {
    canUndo: boolean;
    canRedo: boolean;
    undo(): void;
    redo(): void;
    query: { itemsByPage(pageId: string): { type: string; id: string; props: unknown }[] };
  };
  board: { view: { currentPageId: string } };
  ink: { getState(): Record<string, unknown> };
  input: { pointer(raw: unknown): void };
  renderer: {
    wet: { active: boolean; stats(): WetStats; resetStats(): void };
    core: { scheduler: { frameCount: number } } | null;
  };
  dispatch(id: string, args?: unknown): Promise<void>;
}
type W = {
  __dvizh?: EngineView;
  __dvizhEngineHarness?: { ready: true; errors: string[]; dispose(): Promise<void> };
};

async function openHarness(page: Page): Promise<void> {
  await page.goto('/?harness=engine');
  await page.waitForFunction(() => (window as unknown as W).__dvizhEngineHarness?.ready === true);
  await page.evaluate(() => (window as unknown as W).__dvizh!.tools.activate('pen'));
}

async function strokeCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const e = (window as unknown as W).__dvizh!;
    return e.store.query.itemsByPage(e.board.view.currentPageId).filter((i) => i.type === 'stroke')
      .length;
  });
}

async function harnessErrors(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as W).__dvizhEngineHarness!.errors);
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Counts the pixels with some ink on a layer's canvas inside `box` (CSS pixels). */
function inkIn(page: Page, layer: 'L1' | 'L3', box: Box): Promise<number> {
  return page.evaluate(
    ({ layer: l, box: b }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${l}"]`)!;
      const ctx = canvas.getContext('2d')!;
      const k = window.devicePixelRatio;
      const data = ctx.getImageData(b.x * k, b.y * k, b.w * k, b.h * k).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
      return n;
    },
    { layer, box },
  );
}

/** A wavy line across the page, drawn with the real mouse. */
async function drawWave(
  page: Page,
  options: { x: number; y: number; steps?: number; step?: number; hold?: boolean } = {
    x: 200,
    y: 300,
  },
): Promise<void> {
  const steps = options.steps ?? 40;
  const step = options.step ?? 10;
  await page.mouse.move(options.x, options.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(options.x + i * step, options.y + Math.sin(i / 4) * 60);
  }
  if (options.hold !== true) await page.mouse.up();
}

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

test.describe('the pen on the board', () => {
  test('draws a stroke, moves it to L1 when the pen lifts, and undo and redo take it away and back', async ({
    page,
  }) => {
    await openHarness(page);
    const area: Box = { x: 100, y: 150, w: 700, h: 300 };

    await drawWave(page);
    await page.evaluate(NEXT_FRAME);
    expect(await strokeCount(page)).toBe(1);
    expect(await inkIn(page, 'L1', area)).toBeGreaterThan(500);
    expect(await inkIn(page, 'L3', area)).toBe(0);

    await page.evaluate(() => (window as unknown as W).__dvizh!.store.undo());
    await page.evaluate(NEXT_FRAME);
    expect(await strokeCount(page)).toBe(0);
    expect(await inkIn(page, 'L1', area)).toBe(0);
    expect(await inkIn(page, 'L3', area)).toBe(0);

    await page.evaluate(() => (window as unknown as W).__dvizh!.store.redo());
    await page.evaluate(NEXT_FRAME);
    expect(await strokeCount(page)).toBe(1);
    expect(await inkIn(page, 'L1', area)).toBeGreaterThan(500);
    expect(await harnessErrors(page)).toEqual([]);
  });

  test('shows the wet stroke while the pen is down and nothing on L1 yet', async ({ page }) => {
    await openHarness(page);
    const area: Box = { x: 100, y: 150, w: 700, h: 300 };
    await drawWave(page, { x: 200, y: 300, hold: true });
    await page.evaluate(NEXT_FRAME);
    expect(await inkIn(page, 'L3', area)).toBeGreaterThan(500);
    expect(await inkIn(page, 'L1', area)).toBe(0);
    expect(await strokeCount(page)).toBe(0);
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    expect(await inkIn(page, 'L3', area)).toBe(0);
    expect(await inkIn(page, 'L1', area)).toBeGreaterThan(500);
  });

  test('Esc while drawing throws the stroke away: nothing on either layer, nothing to undo', async ({
    page,
  }) => {
    await openHarness(page);
    const area: Box = { x: 100, y: 150, w: 700, h: 300 };
    await drawWave(page, { x: 200, y: 300, hold: true });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    expect(await inkIn(page, 'L3', area)).toBe(0);
    expect(await inkIn(page, 'L1', area)).toBe(0);
    expect(await strokeCount(page)).toBe(0);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh!.store.canUndo)).toBe(false);
  });

  test('wet ink follows the camera when the view changes in the middle of a stroke', async ({
    page,
  }) => {
    await openHarness(page);
    const area: Box = { x: 0, y: 0, w: 1200, h: 700 };
    await drawWave(page, { x: 200, y: 300, hold: true });
    await page.evaluate(NEXT_FRAME);
    const before = await inkIn(page, 'L3', area);
    expect(before).toBeGreaterThan(500);
    // Zoom in about the middle of the view with Ctrl+wheel; the wet layer must be redrawn larger.
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -400);
    await page.keyboard.up('Control');
    await page.evaluate(NEXT_FRAME);
    const after = await inkIn(page, 'L3', area);
    expect(after).toBeGreaterThan(0);
    expect(after).not.toBe(before);
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
    expect(await inkIn(page, 'L3', area)).toBe(0);
    expect(await inkIn(page, 'L1', area)).toBeGreaterThan(0);
  });
});

/**
 * "No visible gap or double frame at commit". A sampler registered before the scheduler's own
 * frame callback runs first in each frame, so what it reads is what the previous frame left on the
 * canvases, i.e. what the screen showed. Every sample classifies the stroke as wet (on L3), committed
 * (on L1), both or neither. Over the whole stroke the sequence must be wet... then committed...
 * with no frame of "neither" (a gap) or "both" (a double) at the hand-off.
 */
test.describe('the hand-off from the wet layer to L1', () => {
  interface Sample {
    wet: number;
    committed: number;
    hash: number;
  }

  async function sampleHandoff(page: Page, options: { holdMs: number }): Promise<Sample[]> {
    await page.evaluate(() => {
      const w = window as unknown as { __samples: unknown[]; __sampling: boolean };
      w.__samples = [];
      w.__sampling = true;
      const box = { x: 100, y: 150, w: 700, h: 300 };
      const read = (layer: string): { n: number; hash: number } => {
        const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${layer}"]`)!;
        const k = window.devicePixelRatio;
        const data = canvas
          .getContext('2d')!
          .getImageData(box.x * k, box.y * k, box.w * k, box.h * k).data;
        let n = 0;
        let hash = 0;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i]! > 0) {
            n += 1;
            hash = (hash * 31 + (i % 100003) + data[i]!) % 2147483647;
          }
        }
        return { n, hash };
      };
      const tick = (): void => {
        if (!w.__sampling) return;
        // Register the next tick first, so this sampler always runs before the scheduler's frame.
        requestAnimationFrame(tick);
        const wet = read('L3');
        const committed = read('L1');
        w.__samples.push({
          wet: wet.n,
          committed: committed.n,
          hash: wet.n > 0 ? wet.hash : committed.hash,
        });
      };
      requestAnimationFrame(tick);
    });
    // Let the sampler run a few frames on an empty board, then draw.
    await page.waitForTimeout(100);
    await drawWave(page, { x: 200, y: 300, hold: true });
    await page.waitForTimeout(options.holdMs);
    await page.mouse.up();
    await page.waitForTimeout(250);
    return page.evaluate(() => {
      const w = window as unknown as { __samples: Sample[]; __sampling: boolean };
      w.__sampling = false;
      return w.__samples;
    });
  }

  function shape(samples: readonly Sample[]): string {
    return samples
      .map((s) =>
        s.wet > 0 && s.committed > 0 ? 'B' : s.wet > 0 ? 'W' : s.committed > 0 ? 'C' : 'N',
      )
      .join('');
  }

  test('the stroke is on exactly one layer in every frame from first ink to the end', async ({
    page,
  }) => {
    await openHarness(page);
    const samples = await sampleHandoff(page, { holdMs: 200 });
    const states = shape(samples);
    const afterFirstInk = states.replace(/^N+/, '');
    expect(afterFirstInk, `frame states: ${states}`).toMatch(/^W+C+$/);
    expect(samples.length).toBeGreaterThan(20);
  });

  test('the committed stroke is pixel for pixel the wet one: it does not change when the pen lifts', async ({
    page,
  }) => {
    await openHarness(page);
    const samples = await sampleHandoff(page, { holdMs: 200 });
    const states = shape(samples);
    const lastWet = states.lastIndexOf('W');
    const firstCommitted = states.indexOf('C');
    expect(lastWet).toBeGreaterThan(0);
    expect(firstCommitted).toBe(lastWet + 1);
    expect(samples[firstCommitted]!.hash).toBe(samples[lastWet]!.hash);
    expect(samples[firstCommitted]!.committed).toBe(samples[lastWet]!.wet);
  });

  test('also when the stroke is long enough to be split into several records', async ({ page }) => {
    await openHarness(page);
    // Draw 12,000 samples quickly through the input pipeline, then lift, while sampling.
    await page.evaluate(() => {
      const w = window as unknown as { __samples: unknown[]; __sampling: boolean };
      w.__samples = [];
      w.__sampling = true;
      const box = { x: 0, y: 0, w: 1200, h: 700 };
      const read = (layer: string): number => {
        const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${layer}"]`)!;
        const data = canvas.getContext('2d')!.getImageData(box.x, box.y, box.w, box.h).data;
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
        return n;
      };
      const tick = (): void => {
        if (!w.__sampling) return;
        requestAnimationFrame(tick);
        w.__samples.push({ wet: read('L3'), committed: read('L1') });
      };
      requestAnimationFrame(tick);
    });
    await page.waitForTimeout(80);
    await page.evaluate(async () => {
      const e = (window as unknown as W).__dvizh!;
      const raw = (
        type: string,
        x: number,
        y: number,
        t: number,
        coalesced?: unknown[],
      ): unknown => ({
        type,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: type === 'move' ? -1 : 0,
        buttons: type === 'up' ? 0 : 1,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        timeStamp: t,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        ...(coalesced === undefined ? {} : { getCoalescedEvents: () => coalesced }),
      });
      const at = (i: number): { x: number; y: number } => ({
        x: 150 + (i % 1000) * 0.9,
        y: 100 + Math.floor(i / 1000) * 40 + Math.sin(i / 9) * 15,
      });
      let t = performance.now();
      e.input.pointer(raw('down', at(0).x, at(0).y, t));
      let i = 1;
      for (let m = 0; m < 120; m += 1) {
        const batch: unknown[] = [];
        for (let k = 0; k < 100; k += 1, i += 1) {
          t += 0.5;
          const p = at(i);
          batch.push({
            clientX: p.x,
            clientY: p.y,
            pressure: 0.5,
            tiltX: 0,
            tiltY: 0,
            timeStamp: t,
          });
        }
        const last = at(i - 1);
        e.input.pointer(raw('move', last.x, last.y, t, batch));
        if (m % 20 === 19) await new Promise((r) => setTimeout(r, 20));
      }
      const last = at(i - 1);
      e.input.pointer(raw('up', last.x, last.y, t + 1));
    });
    await page.waitForTimeout(300);
    const samples = await page.evaluate(() => {
      const w = window as unknown as {
        __samples: { wet: number; committed: number }[];
        __sampling: boolean;
      };
      w.__sampling = false;
      return w.__samples;
    });
    const states = samples
      .map((s) =>
        s.wet > 0 && s.committed > 0 ? 'B' : s.wet > 0 ? 'W' : s.committed > 0 ? 'C' : 'N',
      )
      .join('');
    expect(states.replace(/^N+/, ''), `frame states: ${states}`).toMatch(/^W+C+$/);
    const info = await page.evaluate(() => {
      const e = (window as unknown as W).__dvizh!;
      const items = e.store.query
        .itemsByPage(e.board.view.currentPageId)
        .filter((i) => i.type === 'stroke');
      return { records: items.length, undoSteps: e.store.canUndo };
    });
    expect(info.records).toBe(Math.ceil(12_000 / 4_999));
    // One undo takes the whole stroke away.
    await page.evaluate(() => (window as unknown as W).__dvizh!.store.undo());
    expect(await strokeCount(page)).toBe(0);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh!.store.canUndo)).toBe(false);
  });
});

test.describe('input to pixel on the wet layer', () => {
  test('a dense synthetic stream is drawn in the frame after it arrives, and every sample is stored', async ({
    page,
  }) => {
    await openHarness(page);
    const result = await page.evaluate(async () => {
      const e = (window as unknown as W).__dvizh!;
      const raw = (
        type: string,
        x: number,
        y: number,
        t: number,
        pressure: number,
        coalesced?: unknown[],
      ): unknown => ({
        type,
        pointerId: 3,
        pointerType: 'pen',
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: type === 'move' ? -1 : 0,
        buttons: type === 'up' ? 0 : 1,
        pressure,
        tiltX: 0,
        tiltY: 0,
        timeStamp: t,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        ...(coalesced === undefined ? {} : { getCoalescedEvents: () => coalesced }),
      });
      const pointAt = (i: number): { x: number; y: number } => ({
        x: 120 + ((i * 0.35) % 900),
        y: 350 + Math.sin(i / 40) * 220,
      });
      e.renderer.wet.resetStats();
      // The host's own frame interval during the run: a busy machine stretches frames, and "within
      // one frame" is measured against the frame the machine actually delivers.
      const frameTimes: number[] = [];
      let sampling = true;
      const sampleFrame = (time: number): void => {
        frameTimes.push(time);
        if (sampling) requestAnimationFrame(sampleFrame);
      };
      requestAnimationFrame(sampleFrame);
      const sent: { x: number; y: number }[] = [];
      let t = performance.now();
      const first = pointAt(0);
      sent.push(first);
      e.input.pointer(raw('down', first.x, first.y, t, 0.5));
      let i = 1;
      const MOVES = 700;
      const PER_MOVE = 8; // a 2 kHz pen on a 250 Hz event loop
      for (let m = 0; m < MOVES; m += 1) {
        await new Promise((resolve) => setTimeout(resolve, 4));
        const batch: unknown[] = [];
        for (let k = 0; k < PER_MOVE; k += 1, i += 1) {
          t = performance.now();
          const p = pointAt(i);
          sent.push(p);
          batch.push({
            clientX: p.x,
            clientY: p.y,
            pressure: 0.2 + 0.7 * Math.abs(Math.sin(i / 70)),
            tiltX: 0,
            tiltY: 0,
            timeStamp: t,
          });
        }
        const last = pointAt(i - 1);
        e.input.pointer(raw('move', last.x, last.y, t, 0.5, batch));
      }
      // Wait for the last frame to draw, then lift.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const stats = e.renderer.wet.stats();
      sampling = false;
      const intervals = frameTimes.slice(1).map((time, n) => time - frameTimes[n]!);
      const last = pointAt(i - 1);
      e.input.pointer(raw('up', last.x, last.y, performance.now(), 0));
      const items = e.store.query
        .itemsByPage(e.board.view.currentPageId)
        .filter((item) => item.type === 'stroke');
      return { stats, intervals, sent: sent.length, records: items.length };
    });

    const { stats } = result;
    const sorted = (list: number[]): number[] => [...list].sort((a, b) => a - b);
    const pct = (list: number[], p: number): number =>
      sorted(list)[Math.min(list.length - 1, Math.floor(list.length * p))]!;

    expect(stats.inputs).toBe(701);
    expect(stats.latencies.length).toBe(701);
    // Frames between an event and the frame that drew it; 1 is "the very next frame".
    const gaps = stats.frameGaps;
    expect(gaps.length).toBe(701);
    const next = gaps.filter((g) => g <= 1).length / gaps.length;
    console.log(
      JSON.stringify({
        latencyMs: {
          p50: pct(stats.latencies, 0.5),
          p95: pct(stats.latencies, 0.95),
          max: Math.max(...stats.latencies),
        },
        paintMs: {
          p50: pct(stats.paintDurations, 0.5),
          p95: pct(stats.paintDurations, 0.95),
          max: Math.max(...stats.paintDurations),
        },
        drawnInNextFrame: next,
        gapMax: Math.max(...gaps),
        records: result.records,
      }),
    );
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1);
    expect(next).toBeGreaterThanOrEqual(0.95);
    // Within one frame: an event waits for the next frame and the draw itself, so its latency is
    // at most one frame interval plus the draw. Measured against the interval the host delivered.
    const frame = pct(result.intervals, 0.95);
    console.log(JSON.stringify({ frameIntervalP95: frame }));
    expect(pct(stats.latencies, 0.95)).toBeLessThanOrEqual(Math.max(frame, 1000 / 60) + 4);
    // The wet draw of a 5,000-point chunk fits easily inside a frame.
    expect(pct(stats.paintDurations, 0.95)).toBeLessThanOrEqual(8);

    // And nothing was lost: 1 + 700 * 8 samples, in two records joined at a shared point.
    expect(result.sent).toBe(5601);
    expect(result.records).toBe(2);
    const stored = await page.evaluate(() => {
      const e = (window as unknown as W).__dvizh!;
      const items = e.store.query
        .itemsByPage(e.board.view.currentPageId)
        .filter((item) => item.type === 'stroke') as unknown as { props: { points: Uint8Array } }[];
      return items.reduce((n, item) => n + item.props.points.byteLength / 12, 0);
    });
    expect(stored).toBe(5601 + 1); // the second record repeats the join point
    expect(await harnessErrors(page)).toEqual([]);
  });
});

/** The pen inside the real application shell: the rail, the context bar, the keys, saved choices. */
test.describe('the pen in the application', () => {
  async function openBoard(page: Page): Promise<void> {
    await page.goto('/');
    await page.getByRole('button', { name: 'New board' }).click();
    await expect(page.getByTestId('board')).toBeVisible();
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
  }

  function savedPreferences(page: Page): Promise<string> {
    return page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const open = indexedDB.open('dvizh-board');
          open.onsuccess = () => {
            const db = open.result;
            const request = db.transaction('settings', 'readonly').objectStore('settings').getAll();
            request.onsuccess = () => {
              db.close();
              resolve((request.result as { json: string }[]).map((row) => row.json).join(' '));
            };
          };
        }),
    );
  }

  async function canvasBox(page: Page): Promise<{ x: number; y: number; w: number; h: number }> {
    const box = await page.getByTestId('board-canvas').boundingBox();
    if (box === null) throw new Error('the board canvas has no box');
    return { x: box.x, y: box.y, w: box.width, h: box.height };
  }

  async function scribble(page: Page): Promise<void> {
    const c = await canvasBox(page);
    const x0 = c.x + c.w * 0.3;
    const y0 = c.y + c.h * 0.5;
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 30; i += 1) await page.mouse.move(x0 + i * 8, y0 + Math.sin(i / 3) * 40);
    await page.mouse.up();
    await page.evaluate(NEXT_FRAME);
  }

  const l1Ink = (page: Page): Promise<number> =>
    page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="L1"]')!;
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
      return n;
    });

  test('the pen button works, P selects it, the options appear, and Ctrl+Z takes a stroke away', async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    await openBoard(page);
    await expect(page.getByTestId('tool-pen')).toBeEnabled();
    await expect(page.getByTestId('ink-options')).toHaveCount(0);

    await page.getByTestId('tool-pen').click();
    await expect(page.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ink-options')).toBeVisible();
    await page.getByTestId('tool-select').click();
    await expect(page.getByTestId('ink-options')).toHaveCount(0);
    await page.keyboard.press('p');
    await expect(page.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');

    expect(await l1Ink(page)).toBe(0);
    await scribble(page);
    expect(await l1Ink(page)).toBeGreaterThan(300);
    await page.keyboard.press('Control+z');
    await page.evaluate(NEXT_FRAME);
    expect(await l1Ink(page)).toBe(0);
    await page.keyboard.press('Control+Shift+z');
    await page.evaluate(NEXT_FRAME);
    expect(await l1Ink(page)).toBeGreaterThan(300);
    expect(problems).toEqual([]);
  });

  test('a wider pen draws more ink, and the choices are marked and kept after a reload', async ({
    page,
  }) => {
    await openBoard(page);
    await page.keyboard.press('p');
    await page.getByTestId('ink-width-fine').click();
    await expect(page.getByTestId('ink-width-fine')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ink-width-medium')).toHaveAttribute('aria-pressed', 'false');
    await scribble(page);
    const fine = await l1Ink(page);
    await page.keyboard.press('Control+z');

    await page.getByTestId('ink-width-marker').click();
    await scribble(page);
    const marker = await l1Ink(page);
    expect(marker).toBeGreaterThan(fine * 3);
    await page.keyboard.press('Control+z');

    await page.getByTestId('ink-dash-dashed').click();
    await page.getByTestId('ink-smoothing').selectOption('high');
    await page.getByTestId('ink-mouse').selectOption('constant');
    await scribble(page);
    const dashed = await l1Ink(page);
    expect(dashed).toBeGreaterThan(0);
    expect(dashed).toBeLessThan(marker);

    await expect
      .poll(() => savedPreferences(page))
      .toContain('"pen":{"widthPreset":"marker","dash":"dashed"');

    await page.reload();
    await page.getByRole('button', { name: /^Open/ }).first().click();
    await expect(page.getByTestId('board')).toBeVisible();
    await page.keyboard.press('p');
    await expect(page.getByTestId('ink-width-marker')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ink-dash-dashed')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ink-smoothing')).toHaveValue('high');
    await expect(page.getByTestId('ink-mouse')).toHaveValue('constant');
  });

  test('the drawn stroke is saved with the board and is there after a reload', async ({ page }) => {
    await openBoard(page);
    await page.keyboard.press('p');
    await scribble(page);
    await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
    const before = await l1Ink(page);
    await page.reload();
    await page.getByRole('button', { name: /^Open/ }).first().click();
    await expect(page.getByTestId('board')).toBeVisible();
    await page.evaluate(NEXT_FRAME);
    await expect.poll(() => l1Ink(page)).toBeGreaterThan(before * 0.9);
    expect(await l1Ink(page)).toBeLessThan(before * 1.1);
  });
});

/** What the strokes look like: width presets, dashes, and both themes. Constant width, so timing cannot change it. */
for (const theme of ['light', 'dark'] as const) {
  test.describe(`strokes on the board, ${theme} theme`, () => {
    test.use({ viewport: { width: 1280, height: 800 }, colorScheme: theme });

    test('every width and dash, drawn with the real mouse', async ({ page }) => {
      test.setTimeout(90_000);
      await page.goto('/');
      await page.getByRole('button', { name: 'New board' }).click();
      await expect(page.getByTestId('board')).toBeVisible();
      await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
      await page.keyboard.press('p');
      await page.getByTestId('ink-mouse').selectOption('constant');
      const canvas = (await page.getByTestId('board-canvas').boundingBox())!;
      const widths = ['fine', 'medium', 'bold', 'marker'] as const;
      const dashes = ['solid', 'dashed', 'dotted'] as const;
      let row = 0;
      for (const dash of dashes) {
        await page.getByTestId(`ink-dash-${dash}`).click();
        for (const width of widths) {
          await page.getByTestId(`ink-width-${width}`).click();
          const y = canvas.y + 60 + row * 52;
          const x0 = canvas.x + 80;
          await page.mouse.move(x0, y);
          await page.mouse.down();
          for (let i = 1; i <= 20; i += 1) {
            await page.mouse.move(x0 + i * 28, y + Math.sin(i / 1.5) * 14);
          }
          await page.mouse.up();
          row += 1;
        }
      }
      await page.getByTestId('tool-select').click();
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await page.mouse.move(1200, 700);
      await expect(page.getByTestId('board-canvas')).toHaveScreenshot(`strokes-${theme}.png`, {
        animations: 'disabled',
        caret: 'hide',
        threshold: 0.02,
        maxDiffPixels: 0,
      });
    });
  });
}

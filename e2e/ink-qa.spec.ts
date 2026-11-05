import { expect, test, type Page } from '@playwright/test';

/**
 * QA tests for M06a, in a real browser. They go through real DOM `PointerEvent`s (not
 * `engine.input.pointer`), check that predicted samples show on the wet layer only, that pressure
 * changes the drawn width, and that the hand-off detector of `ink.spec.ts` really would notice a
 * gap or a double frame (the sampler is run against two deliberately broken hand-offs).
 */

type W = {
  __dvizh?: {
    tools: { activate(id: string): void };
    store: {
      undo(): void;
      redo(): void;
      canUndo: boolean;
      query: { itemsByPage(pageId: string): { type: string; props: { points: Uint8Array } }[] };
    };
    board: { view: { currentPageId: string } };
    renderer: { wet: { clear(painter: unknown): void } };
  };
  __dvizhEngineHarness?: { ready: true; errors: string[] };
};

async function openHarness(page: Page): Promise<void> {
  await page.goto('/?harness=engine');
  await page.waitForFunction(() => (window as unknown as W).__dvizhEngineHarness?.ready === true);
  await page.evaluate(() => (window as unknown as W).__dvizh!.tools.activate('pen'));
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function inkIn(page: Page, layer: 'L1' | 'L3', box: Box): Promise<number> {
  return page.evaluate(
    ({ layer: l, box: b }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${l}"]`)!;
      const k = window.devicePixelRatio;
      const data = canvas.getContext('2d')!.getImageData(b.x * k, b.y * k, b.w * k, b.h * k).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
      return n;
    },
    { layer, box },
  );
}

const NEXT_FRAME = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** Sends real DOM pointer events to the engine host. */
async function dom(
  page: Page,
  events: {
    type: 'pointerdown' | 'pointermove' | 'pointerup';
    x: number;
    y: number;
    pressure: number;
    coalesced?: { x: number; y: number; pressure: number }[];
    predicted?: { x: number; y: number; pressure: number }[];
  }[],
  pointerType: 'pen' | 'mouse' = 'pen',
): Promise<void> {
  await page.evaluate(
    ({ events: list, pointerType: kind }) => {
      const host = document.querySelector<HTMLElement>('[data-testid="engine-host"]')!;
      const make = (e: { x: number; y: number; pressure: number }, type: string): PointerEvent =>
        new PointerEvent(type, {
          pointerId: 7,
          pointerType: kind,
          isPrimary: true,
          clientX: e.x,
          clientY: e.y,
          pressure: e.pressure,
          button: type === 'pointermove' ? -1 : 0,
          buttons: type === 'pointerup' ? 0 : 1,
          bubbles: true,
          cancelable: true,
        });
      for (const e of list) {
        const ev = make(e, e.type);
        if (e.coalesced !== undefined) {
          const c = e.coalesced.map((s) => make(s, 'pointermove'));
          Object.defineProperty(ev, 'getCoalescedEvents', { value: () => c });
        }
        if (e.predicted !== undefined) {
          const p = e.predicted.map((s) => make(s, 'pointermove'));
          Object.defineProperty(ev, 'getPredictedEvents', { value: () => p });
        }
        host.dispatchEvent(ev);
      }
    },
    { events, pointerType },
  );
}

test.describe('real DOM pen events', () => {
  test('predicted samples show on the wet layer, are not stored, and leave no trace on L1', async ({
    page,
  }) => {
    await openHarness(page);
    await dom(page, [
      { type: 'pointerdown', x: 200, y: 300, pressure: 0.5 },
      {
        type: 'pointermove',
        x: 300,
        y: 300,
        pressure: 0.5,
        coalesced: [
          { x: 250, y: 300, pressure: 0.5 },
          { x: 300, y: 300, pressure: 0.5 },
        ],
        // The browser guesses the pen will reach x = 700.
        predicted: [
          { x: 500, y: 300, pressure: 0.5 },
          { x: 700, y: 300, pressure: 0.5 },
        ],
      },
    ]);
    await page.evaluate(NEXT_FRAME);
    const real: Box = { x: 190, y: 270, w: 130, h: 60 };
    const guess: Box = { x: 420, y: 270, w: 300, h: 60 };
    expect(await inkIn(page, 'L3', real)).toBeGreaterThan(100);
    expect(await inkIn(page, 'L3', guess)).toBeGreaterThan(100);
    expect(await inkIn(page, 'L1', { x: 0, y: 0, w: 1280, h: 720 })).toBe(0);

    await dom(page, [
      {
        type: 'pointerup',
        x: 300,
        y: 300,
        pressure: 0,
        predicted: [{ x: 700, y: 300, pressure: 0.5 }],
      },
    ]);
    await page.evaluate(NEXT_FRAME);
    expect(await inkIn(page, 'L3', { x: 0, y: 0, w: 1280, h: 720 })).toBe(0);
    expect(await inkIn(page, 'L1', real)).toBeGreaterThan(100);
    expect(await inkIn(page, 'L1', guess)).toBe(0);

    const stored = await page.evaluate(() => {
      const e = (window as unknown as W).__dvizh!;
      return e.store.query
        .itemsByPage(e.board.view.currentPageId)
        .filter((i) => i.type === 'stroke')
        .map((i) => ({ n: i.props.points.byteLength / 12 }));
    });
    // down (200), the coalesced 250 and 300, and the lift-off on the same spot as the last one.
    expect(stored).toEqual([{ n: 3 }]);
    expect(
      await page.evaluate(() => (window as unknown as W).__dvizhEngineHarness!.errors),
    ).toEqual([]);
  });

  test('pen pressure changes the width: a hard press draws far more ink than a light one', async ({
    page,
  }) => {
    await openHarness(page);
    const line = (y: number, pressure: number) => [
      { type: 'pointerdown' as const, x: 200, y, pressure },
      ...Array.from({ length: 20 }, (_, i) => ({
        type: 'pointermove' as const,
        x: 200 + (i + 1) * 20,
        y,
        pressure,
      })),
      { type: 'pointerup' as const, x: 600, y, pressure: 0 },
    ];
    await dom(page, line(200, 0.1));
    await dom(page, line(400, 1));
    await page.evaluate(NEXT_FRAME);
    const light = await inkIn(page, 'L1', { x: 150, y: 150, w: 550, h: 100 });
    const hard = await inkIn(page, 'L1', { x: 150, y: 350, w: 550, h: 100 });
    expect(light).toBeGreaterThan(200);
    expect(hard).toBeGreaterThan(light * 2);
  });

  test('a mouse stroke through DOM events is one undo step and undo/redo repaint L1', async ({
    page,
  }) => {
    await openHarness(page);
    const events = [
      { type: 'pointerdown' as const, x: 300, y: 300, pressure: 0.5 },
      ...Array.from({ length: 30 }, (_, i) => ({
        type: 'pointermove' as const,
        x: 300 + (i + 1) * 8,
        y: 300 + Math.sin(i / 3) * 30,
        pressure: 0.5,
      })),
      { type: 'pointerup' as const, x: 540, y: 300, pressure: 0 },
    ];
    await dom(page, events, 'mouse');
    await page.evaluate(NEXT_FRAME);
    const area: Box = { x: 280, y: 240, w: 300, h: 120 };
    const drawn = await inkIn(page, 'L1', area);
    expect(drawn).toBeGreaterThan(200);
    await page.evaluate(() => (window as unknown as W).__dvizh!.store.undo());
    await page.evaluate(NEXT_FRAME);
    expect(await inkIn(page, 'L1', area)).toBe(0);
    expect(await page.evaluate(() => (window as unknown as W).__dvizh!.store.canUndo)).toBe(false);
    await page.evaluate(() => (window as unknown as W).__dvizh!.store.redo());
    await page.evaluate(NEXT_FRAME);
    expect(await inkIn(page, 'L1', area)).toBe(drawn);
  });
});

/**
 * The same frame sampler as the hand-off tests in `ink.spec.ts`, run against hand-offs that are
 * wrong on purpose. If the detector cannot tell them from the real thing, the tests of the real
 * thing prove nothing.
 */
test.describe('the hand-off detector is not vacuous', () => {
  async function run(page: Page, breakIt: 'none' | 'late-clear' | 'late-commit'): Promise<string> {
    await page.evaluate((mode) => {
      const e = (window as unknown as W).__dvizh!;
      if (mode === 'late-clear') {
        const wet = e.renderer.wet;
        const original = wet.clear.bind(wet);
        wet.clear = (painter) => {
          setTimeout(() => original(painter), 60);
        };
      }
      if (mode === 'late-commit') {
        const store = e.store as unknown as { transact: (...args: unknown[]) => unknown };
        const original = store.transact.bind(store);
        store.transact = (...args: unknown[]) => {
          setTimeout(() => original(...args), 60);
        };
      }
      const w = window as unknown as { __states: string[]; __sampling: boolean };
      w.__states = [];
      w.__sampling = true;
      const read = (layer: string): number => {
        const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${layer}"]`)!;
        const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
        return n;
      };
      const tick = (): void => {
        if (!w.__sampling) return;
        requestAnimationFrame(tick);
        const wet = read('L3');
        const committed = read('L1');
        w.__states.push(wet > 0 && committed > 0 ? 'B' : wet > 0 ? 'W' : committed > 0 ? 'C' : 'N');
      };
      requestAnimationFrame(tick);
    }, breakIt);
    await page.waitForTimeout(100);
    await page.mouse.move(200, 300);
    await page.mouse.down();
    for (let i = 1; i <= 30; i += 1)
      await page.mouse.move(200 + i * 10, 300 + Math.sin(i / 4) * 60);
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(350);
    const states = await page.evaluate(() => {
      const w = window as unknown as { __states: string[]; __sampling: boolean };
      w.__sampling = false;
      return w.__states.join('');
    });
    return states.replace(/^N+/, '');
  }

  test('the real hand-off is wet then committed, with no other frame', async ({ page }) => {
    await openHarness(page);
    expect(await run(page, 'none')).toMatch(/^W+C+$/);
  });

  test('a clear that comes late shows up as frames with both layers', async ({ page }) => {
    await openHarness(page);
    const states = await run(page, 'late-clear');
    expect(states).toContain('B');
    expect(states).not.toMatch(/^W+C+$/);
  });

  test('a commit that comes late shows up as frames with neither layer', async ({ page }) => {
    await openHarness(page);
    const states = await run(page, 'late-commit');
    expect(states).toMatch(/W+N+C+/);
  });
});

test.describe('the hand-off inside the application shell', () => {
  test('with the real mouse, in the React app: wet frames then committed frames only', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'New board' }).click();
    await expect(page.getByTestId('board')).toBeVisible();
    await page.keyboard.press('p');
    await expect(page.getByTestId('tool-pen')).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => {
      const w = window as unknown as { __states: string[]; __sampling: boolean };
      w.__states = [];
      w.__sampling = true;
      const read = (layer: string): number => {
        const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-layer="${layer}"]`)!;
        const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) n += 1;
        return n;
      };
      const tick = (): void => {
        if (!w.__sampling) return;
        requestAnimationFrame(tick);
        const wet = read('L3');
        const committed = read('L1');
        w.__states.push(wet > 0 && committed > 0 ? 'B' : wet > 0 ? 'W' : committed > 0 ? 'C' : 'N');
      };
      requestAnimationFrame(tick);
    });
    const canvas = (await page.getByTestId('board-canvas').boundingBox())!;
    const x0 = canvas.x + canvas.width * 0.3;
    const y0 = canvas.y + canvas.height * 0.5;
    await page.waitForTimeout(100);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 30; i += 1) await page.mouse.move(x0 + i * 9, y0 + Math.sin(i / 3) * 40);
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(350);
    const states = await page.evaluate(() => {
      const w = window as unknown as { __states: string[]; __sampling: boolean };
      w.__sampling = false;
      return w.__states.join('');
    });
    expect(states.replace(/^N+/, ''), `frame states: ${states}`).toMatch(/^W+C+$/);
  });
});

/**
 * An independent view of the hand-off: the frames the browser actually presented, captured through
 * the DevTools screencast, not the canvases read from inside the page. Every presented frame is
 * decoded and the ink in the stroke's area is measured. A gap (the wet ink gone before the stroke
 * appears on L1) is a frame with less ink than the stroke; a double (both layers showing) is a
 * frame with more, because the antialiased edges are laid on twice.
 */
test.describe('the hand-off in the frames the browser presented', () => {
  interface Frame {
    ink: number;
    time: number;
  }

  async function capture(
    page: Page,
    breakIt: 'none' | 'late-commit' | 'late-clear',
  ): Promise<Frame[]> {
    const client = await page.context().newCDPSession(page);
    const frames: { data: string; time: number }[] = [];
    client.on('Page.screencastFrame', (event) => {
      frames.push({ data: event.data, time: event.metadata.timestamp ?? 0 });
      void client.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
    });
    await page.evaluate((mode) => {
      const e = (window as unknown as W).__dvizh!;
      // Chromium predicts the next mouse position. The predicted tail is shown while the pen is
      // down and rightly gone when it lifts, which would make the wet and the committed frame differ
      // by a few percent. Without it they must be equal, so a double or a gap stands out.
      PointerEvent.prototype.getPredictedEvents = () => [];
      if (mode === 'late-clear') {
        const wet = e.renderer.wet;
        const original = wet.clear.bind(wet);
        wet.clear = (painter) => {
          setTimeout(() => original(painter), 150);
        };
      }
      if (mode === 'late-commit') {
        const store = e.store as unknown as { transact: (...args: unknown[]) => unknown };
        const original = store.transact.bind(store);
        store.transact = (...args: unknown[]) => {
          setTimeout(() => original(...args), 150);
        };
      }
    }, breakIt);
    await client.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    await page.waitForTimeout(200);
    await page.mouse.move(200, 300);
    await page.mouse.down();
    for (let i = 1; i <= 30; i += 1) {
      await page.mouse.move(200 + i * 10, 300 + Math.sin(i / 4) * 60);
    }
    // Hold still, so the only thing that can change what is shown is the hand-off.
    await page.waitForTimeout(400);
    await page.mouse.up();
    await page.waitForTimeout(600);
    await client.send('Page.stopScreencast');
    const measured = await page.evaluate(async (list) => {
      const out: { ink: number; time: number }[] = [];
      for (const frame of list) {
        const image = new Image();
        image.src = `data:image/png;base64,${frame.data}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        const scale = image.width / window.innerWidth;
        const data = ctx.getImageData(
          Math.floor(150 * scale),
          Math.floor(200 * scale),
          Math.floor(700 * scale),
          Math.floor(300 * scale),
        ).data;
        // Darkness against the page paper: ink is dark, the paper light.
        let ink = 0;
        for (let i = 0; i < data.length; i += 4) {
          const luma = (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
          ink += 255 - luma;
        }
        out.push({ ink, time: frame.time });
      }
      return out;
    }, frames);
    await client.detach();
    return measured;
  }

  /** Presented frames from the first one with ink on; the ink is a number summed over pixels. */
  function afterFirstInk(frames: readonly Frame[]): number[] {
    const base = frames[0]?.ink ?? 0;
    const inked = frames.map((f) => f.ink - base);
    const first = inked.findIndex((v) => v > 2000);
    return first < 0 ? [] : inked.slice(first);
  }

  test('no presented frame shows less or more ink than the stroke once the pen is held still', async ({
    page,
  }) => {
    await openHarness(page);
    const frames = afterFirstInk(await capture(page, 'none'));
    expect(frames.length).toBeGreaterThanOrEqual(2);
    const final = frames[frames.length - 1]!;
    // The screencast lags the mouse, so the stroke is still growing in the first frames. No frame
    // may ever show more ink than the finished stroke (a double: antialiased edges laid on twice).
    for (const v of frames) {
      expect(v, `frames: ${frames.join(',')}`).toBeLessThanOrEqual(final * 1.001);
    }
    // And once the ink has appeared no frame loses it (a gap). The tip of a growing line is
    // reshaped by each new point, so a frame may be a fraction of a percent lighter than the last.
    for (let i = 1; i < frames.length; i += 1) {
      expect(frames[i]!, `frames: ${frames.join(',')}`).toBeGreaterThanOrEqual(
        frames[i - 1]! * 0.98,
      );
    }
  });

  test('the capture can see a gap: a commit that comes late drops the ink to nothing in a presented frame', async ({
    page,
  }) => {
    await openHarness(page);
    const frames = afterFirstInk(await capture(page, 'late-commit'));
    const peak = Math.max(...frames);
    const afterPeak = frames.slice(frames.indexOf(peak));
    expect(Math.min(...afterPeak), `frames: ${frames.join(',')}`).toBeLessThan(peak * 0.05);
  });

  test('the capture can see a double: a clear that comes late shows more ink in a presented frame', async ({
    page,
  }) => {
    await openHarness(page);
    const frames = afterFirstInk(await capture(page, 'late-clear'));
    const settled = frames[frames.length - 1]!;
    expect(Math.max(...frames), `frames: ${frames.join(',')}`).toBeGreaterThan(settled * 1.003);
  });
});

/**
 * ARCHITECTURE.md 1.4: pen input to pixel on the wet layer takes at most one frame (16 ms) of
 * app-side work. The dashed and dotted options are part of the pen, and the wet layer redraws the
 * chunk being drawn every frame, so the cost of a long dashed line shows up here and not in a solid
 * one. The stroke is handwriting-like (about 4 px between points, loops), fed as a pen would.
 */
test.describe('the wet layer stays within a frame for the dashed and dotted pens', () => {
  for (const [dash, preset, points] of [
    ['dotted', 'fine', 1500],
    ['dashed', 'fine', 3000],
  ] as const) {
    test(`${dash} ${preset}, ${points} points: a wet redraw takes at most one frame`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await openHarness(page);
      const result = await page.evaluate(
        async ({ dash: d, preset: p, points: n }) => {
          const e = (window as unknown as W).__dvizh! as unknown as {
            dispatch(id: string, args?: unknown): Promise<void>;
            input: { pointer(raw: unknown): void };
            renderer: {
              wet: {
                resetStats(): void;
                stats(): { paintDurations: number[] };
              };
            };
          };
          await e.dispatch('pen.set', { dash: d, widthPreset: p });
          e.renderer.wet.resetStats();
          const raw = (
            type: string,
            x: number,
            y: number,
            t: number,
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
            x: 100 + i * 0.6 + Math.sin(i / 6) * 25,
            y: 350 + Math.cos(i / 6) * 25 + Math.sin(i / 90) * 120,
          });
          let t = performance.now();
          e.input.pointer(raw('down', at(0).x, at(0).y, t));
          let i = 1;
          for (let m = 0; m < n / 4; m += 1) {
            await new Promise((resolve) => setTimeout(resolve, 8));
            const batch: unknown[] = [];
            for (let k = 0; k < 4; k += 1, i += 1) {
              t = performance.now();
              const q = at(i);
              batch.push({
                clientX: q.x,
                clientY: q.y,
                pressure: 0.5,
                tiltX: 0,
                tiltY: 0,
                timeStamp: t,
              });
            }
            const last = at(i - 1);
            e.input.pointer(raw('move', last.x, last.y, t, batch));
          }
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const durations = [...e.renderer.wet.stats().paintDurations].sort((a, b) => a - b);
          const last = at(i - 1);
          e.input.pointer(raw('up', last.x, last.y, performance.now()));
          return {
            count: durations.length,
            p50: durations[Math.floor(durations.length * 0.5)]!,
            p95: durations[Math.floor(durations.length * 0.95)]!,
          };
        },
        { dash, preset, points },
      );
      expect(result.count).toBeGreaterThan(20);
      expect(
        result.p95,
        `wet redraw of a ${dash} ${preset} stroke of ${points} points: p50 ${result.p50.toFixed(1)} ms, p95 ${result.p95.toFixed(1)} ms`,
      ).toBeLessThanOrEqual(16);
    });
  }
});

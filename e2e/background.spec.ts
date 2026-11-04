import { expect, test, type Page } from '@playwright/test';

/**
 * Page backgrounds and themes (M04b), driven through the dev-only harness in
 * `apps/web/src/harness/background-harness.ts` (`/?harness=background`).
 */

type Pattern =
  'blank' | 'grid' | 'graph' | 'dots' | 'isometric' | 'isoDots' | 'lined' | 'polar' | 'hex';
type ThemeName = 'light' | 'dark' | 'chalkboard';

interface Stats {
  frames: number;
  armed: boolean;
  dpr: number;
  cssWidth: number;
  cssHeight: number;
  background: Record<string, unknown>;
  theme: { name: string; dark: boolean; paper: string };
  camera: { x: number; y: number; zoom: number };
  lineCount: number;
  dotCount: number;
  lineWidth: number;
  alphas: number[];
  paints: Record<string, number>;
  errors: string[];
}
interface Shift {
  compared: number;
  different: number;
  maxDifference: number;
}
type W = {
  __dvizhBackgroundHarness: {
    ready: true;
    setBackground(patch: Record<string, unknown>): void;
    setCamera(x: number, y: number, zoom: number): void;
    setContent(visible: boolean): void;
    settle(): Promise<void>;
    stats(): Stats;
    angles(): number[];
    inkRecordsJson(): string;
    resolvedInk(): string[];
    pixel(layer: 'L0' | 'L1', x: number, y: number): [number, number, number, number];
    coverage(): number;
    compareShift(dx: number, dy: number, tolerance: number): Promise<Shift>;
  };
};

const PATTERNS: Pattern[] = [
  'blank',
  'grid',
  'graph',
  'dots',
  'isometric',
  'isoDots',
  'lined',
  'polar',
  'hex',
];
const THEMES: ThemeName[] = ['light', 'dark', 'chalkboard'];
/** Three zoom levels: pattern cells wide, narrow, and well into the level-of-detail range. */
const SHOT_ZOOMS = [2, 0.5, 0.1];

const SIZE = { width: 320, height: 200 };

// The first visit after the dev server starts compiles the harness and its dependencies, which can
// take several seconds when many workers ask at once.
test.describe.configure({ timeout: 60_000 });

async function open(page: Page, size = SIZE): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  await page.setViewportSize(size);
  await page.goto('/?harness=background');
  await page.waitForFunction(
    () => (window as unknown as W).__dvizhBackgroundHarness?.ready === true,
  );
  await settle(page);
  return problems;
}

const settle = (page: Page): Promise<void> =>
  page.evaluate(() => (window as unknown as W).__dvizhBackgroundHarness.settle());

const stats = (page: Page): Promise<Stats> =>
  page.evaluate(() => (window as unknown as W).__dvizhBackgroundHarness.stats());

/** Applies a background and a camera that keeps the world origin at the middle of the viewport. */
async function show(
  page: Page,
  patch: Record<string, unknown>,
  zoom: number,
  size = SIZE,
): Promise<void> {
  await page.evaluate(
    ({ patch, zoom, size }) => {
      const h = (window as unknown as W).__dvizhBackgroundHarness;
      h.setBackground(patch);
      h.setCamera(-size.width / 2 / zoom, -size.height / 2 / zoom, zoom);
    },
    { patch, zoom, size },
  );
  await settle(page);
}

function luminance(rgb: number[]): number {
  const lin = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(rgb[0] ?? 0) + 0.7152 * lin(rgb[1] ?? 0) + 0.0722 * lin(rgb[2] ?? 0);
}
function contrast(a: number[], b: number[]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
const rgbOf = (hex: string): number[] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

test.describe('every pattern in every theme at three zoom levels', () => {
  for (const pattern of PATTERNS) {
    for (const theme of THEMES) {
      test(`${pattern} / ${theme}`, async ({ page }) => {
        const problems = await open(page);
        for (const zoom of SHOT_ZOOMS) {
          await show(page, { pattern, theme, spacing: 24, subdivisions: 4 }, zoom);
          const s = await stats(page);
          expect(s.errors).toEqual([]);
          expect(s.theme.name).toBe(theme);
          await expect(page).toHaveScreenshot(`${pattern}-${theme}-zoom-${zoom}.png`, {
            animations: 'disabled',
            // Playwright's default per-pixel threshold (0.2) treats a faint pattern line on paper as
            // equal to bare paper, so every baseline would pass with the pattern removed. Compare
            // exactly (a handful of pixels of slack for anti-aliasing noise).
            threshold: 0,
            maxDiffPixels: 8,
          });
        }
        expect(problems).toEqual([]);
      });
    }
  }
});

test.describe('isometric', () => {
  test('lies at true 30, 90 and 150 degrees at every zoom, spacing and offset', async ({
    page,
  }) => {
    await open(page);
    for (const zoom of [8, 2, 1, 0.37, 0.1, 0.02]) {
      // Spacings that put the lattice at 10, 24 and 97 px on screen, so lines are always in view.
      for (const px of [10, 24, 97.3]) {
        const spacing = px / zoom;
        await page.evaluate(
          ({ spacing, zoom }) => {
            const h = (window as unknown as W).__dvizhBackgroundHarness;
            h.setBackground({ pattern: 'isometric', spacing, subdivisions: 1 });
            h.setCamera(123.456 + spacing, -78.9, zoom);
          },
          { spacing, zoom },
        );
        await settle(page);
        const angles = await page.evaluate(() =>
          (window as unknown as W).__dvizhBackgroundHarness.angles(),
        );
        expect(angles, `zoom ${zoom} px ${px}`).toEqual([30, 90, 150]);
      }
    }
  });

  test('draws visible diagonal lines in the canvas, not only in the plan', async ({ page }) => {
    await open(page, { width: 400, height: 300 });
    await show(page, { pattern: 'isometric', spacing: 60, subdivisions: 1, theme: 'light' }, 1, {
      width: 400,
      height: 300,
    });
    await page.evaluate(() => (window as unknown as W).__dvizhBackgroundHarness.setContent(false));
    await settle(page);
    // The three families all pass through the world origin, at the middle of the viewport. March
    // along each of the three directions from there: every step lands on a drawn pixel.
    const paper = rgbOf((await stats(page)).theme.paper);
    for (const degrees of [30, 90, 150]) {
      const rad = (degrees * Math.PI) / 180;
      const hits = await page.evaluate(
        ({ rad, paper }) => {
          const h = (window as unknown as W).__dvizhBackgroundHarness;
          let n = 0;
          for (let t = 8; t < 120; t += 4) {
            const x = Math.round(200 + t * Math.cos(rad));
            const y = Math.round(150 - t * Math.sin(rad));
            let best = 0;
            for (const [dx, dy] of [
              [0, 0],
              [1, 0],
              [-1, 0],
              [0, 1],
              [0, -1],
            ] as const) {
              const p = h.pixel('L0', x + dx, y + dy);
              best = Math.max(
                best,
                Math.abs(p[0] - paper[0]!) +
                  Math.abs(p[1] - paper[1]!) +
                  Math.abs(p[2] - paper[2]!),
              );
            }
            if (best > 30) n += 1;
          }
          return n;
        },
        { rad, paper },
      );
      expect(hits, `direction ${degrees}`).toBeGreaterThanOrEqual(26);
    }
  });
});

test.describe('level of detail keeps the drawn count bounded', () => {
  /** Upper bound on marks per pattern in a W x H viewport when marks are at least 6 px apart. */
  function bound(pattern: Pattern, w: number, h: number): number {
    const diag = Math.hypot(w, h);
    const perFamily = diag / 6 + 3;
    switch (pattern) {
      case 'blank':
        return 0;
      case 'grid':
      case 'graph':
        return 2 * perFamily;
      case 'lined':
        return perFamily;
      case 'isometric':
        return 3 * perFamily;
      case 'polar':
        return perFamily + 24;
      case 'dots':
        return (w / 6 + 2) * (h / 6 + 2);
      case 'isoDots':
        return 1.2 * (w / 6 + 2) * (h / 6 + 2);
      case 'hex':
        // Cells at least 5.2 px apart across and 6 px down; three edges each; two honeycombs fade.
        return 3 * 2 * (w / 5.2 + 3) * (h / 6 + 3);
    }
  }

  test('at minimum zoom every pattern draws a bounded, visible, non-solid pattern', async ({
    page,
  }) => {
    const size = { width: 1280, height: 720 };
    await open(page, size);
    for (const pattern of PATTERNS) {
      if (pattern === 'blank') continue;
      for (const spacing of [1, 24, 1000]) {
        await show(page, { pattern, spacing, subdivisions: 5, theme: 'light' }, 0.02, size);
        const s = await stats(page);
        const marks = s.lineCount + s.dotCount;
        expect(marks, `${pattern} spacing ${spacing}`).toBeGreaterThan(0);
        expect(marks, `${pattern} spacing ${spacing}`).toBeLessThanOrEqual(
          bound(pattern, size.width, size.height),
        );
        const coverage = await page.evaluate(() =>
          (window as unknown as W).__dvizhBackgroundHarness.coverage(),
        );
        // Visible, and nowhere near a solid wash (which is what an unbounded count would paint).
        expect(coverage, `${pattern} ${spacing}`).toBeGreaterThan(0.001);
        expect(coverage, `${pattern} ${spacing}`).toBeLessThan(0.2);
        expect(s.errors).toEqual([]);
      }
    }
  });
});

test.describe('themes', () => {
  test('a theme change alters no record and repaints every layer', async ({ page }) => {
    await open(page);
    await show(page, { pattern: 'graph', theme: 'light', spacing: 24, subdivisions: 4 }, 1);
    const recordsBefore = await page.evaluate(() =>
      (window as unknown as W).__dvizhBackgroundHarness.inkRecordsJson(),
    );
    expect(recordsBefore).toContain('"token":"ink.default"');
    const seen: Record<string, string[]> = {};
    let paints = (await stats(page)).paints;
    for (const theme of ['dark', 'chalkboard', 'light', 'dark', 'chalkboard'] as ThemeName[]) {
      await show(page, { theme }, 1);
      const s = await stats(page);
      expect(s.theme.name).toBe(theme);
      expect(s.errors).toEqual([]);
      // Every layer painted again.
      for (const layer of ['L0', 'L1', 'L3', 'L5']) {
        expect(s.paints[layer], `${theme} ${layer}`).toBeGreaterThan(paints[layer] ?? 0);
      }
      paints = s.paints;
      expect(
        await page.evaluate(() =>
          (window as unknown as W).__dvizhBackgroundHarness.inkRecordsJson(),
        ),
      ).toBe(recordsBefore);
      seen[theme] = await page.evaluate(() =>
        (window as unknown as W).__dvizhBackgroundHarness.resolvedInk(),
      );
    }
    expect(seen['light']).not.toEqual(seen['dark']);
    expect(seen['dark']).not.toEqual(seen['chalkboard']);
    // The orange record is stored as rgba and is the same in every theme.
    expect(seen['light']?.[3]).toBe('#E8590CFF');
    expect(seen['dark']?.[3]).toBe('#E8590CFF');
    expect(seen['chalkboard']?.[3]).toBe('#E8590CFF');
  });

  test('default ink stays visible on every theme and on custom papers', async ({ page }) => {
    await open(page);
    const papers: (string | null)[] = [null, '#FFFFFFFF', '#000000FF', '#808080FF', '#FFF8DCFF'];
    for (const theme of THEMES) {
      for (const paper of papers) {
        await show(
          page,
          {
            pattern: 'blank',
            theme,
            colorOverride: paper === null ? null : { rgba: paper },
            patternColorOverride: null,
          },
          1,
        );
        // The default-ink line sits above the center of the viewport (see the harness).
        const { ink, back } = await page.evaluate(() => {
          const h = (window as unknown as W).__dvizhBackgroundHarness;
          return { ink: h.pixel('L1', 160, 55), back: h.pixel('L0', 5, 5) };
        });
        expect(ink[3], `${theme} ${paper}`).toBe(255);
        expect(contrast(ink, back), `${theme} ${paper}`).toBeGreaterThanOrEqual(4.5);
        if (paper !== null) expect(back.slice(0, 3)).toEqual(rgbOf(paper));
      }
    }
  });

  test('paper and ink pixels are the colors of the theme files', async ({ page }) => {
    await open(page);
    const expected: Record<ThemeName, { paper: string; ink: string }> = {
      light: { paper: '#FFFFFF', ink: '#1B1B1F' },
      dark: { paper: '#16181D', ink: '#ECECF1' },
      chalkboard: { paper: '#2A3B33', ink: '#F4F1E8' },
    };
    for (const theme of THEMES) {
      await show(page, { pattern: 'blank', theme, colorOverride: null }, 1);
      const { ink, back } = await page.evaluate(() => {
        const h = (window as unknown as W).__dvizhBackgroundHarness;
        return { ink: h.pixel('L1', 160, 55), back: h.pixel('L0', 5, 5) };
      });
      expect(back.slice(0, 3), theme).toEqual(rgbOf(expected[theme].paper));
      expect(ink.slice(0, 3), theme).toEqual(rgbOf(expected[theme].ink));
    }
  });
});

test.describe('pan and zoom', () => {
  const panPatterns: Pattern[] = [
    'grid',
    'graph',
    'dots',
    'isometric',
    'isoDots',
    'lined',
    'polar',
    'hex',
  ];
  /** Zooms across every level-of-detail band for spacing 24: cells of 48, 12, 4, 1.7 and 0.5 px. */
  const panZooms = [2, 0.5, 0.17, 0.07, 0.02];

  for (const dpr of [1, 1.5, 2]) {
    test.describe(`device pixel ratio ${dpr}`, () => {
      test.use({ deviceScaleFactor: dpr });

      test('a pan by whole pixels moves the pattern rigidly: no drift, at any zoom', async ({
        page,
      }) => {
        await open(page, { width: 360, height: 240 });
        for (const pattern of panPatterns) {
          for (const zoom of panZooms) {
            await show(page, { pattern, theme: 'light', spacing: 24, subdivisions: 4 }, zoom, {
              width: 360,
              height: 240,
            });
            await page.evaluate(() =>
              (window as unknown as W).__dvizhBackgroundHarness.setContent(false),
            );
            // Axis-aligned marks sit on whole device pixels and move exactly. Diagonal strokes and
            // circles are anti-aliased from float32 path data, so a pixel where two edges nearly
            // coincide can differ by one coverage sample (about 6%); a real drift of half a pixel
            // would change whole lines by far more.
            const tolerance = ['isometric', 'polar', 'hex'].includes(pattern) ? 24 : 4;
            const result = await page.evaluate(
              (tolerance) =>
                (window as unknown as W).__dvizhBackgroundHarness.compareShift(12, 8, tolerance),
              tolerance,
            );
            expect(result.compared, `${pattern} ${zoom}`).toBeGreaterThan(20_000);
            // Exact for axis-aligned marks. For anti-aliased diagonals and circles a handful of
            // pixels (under 0.05%) may differ where two edges nearly coincide.
            const allowed = ['isometric', 'polar', 'hex'].includes(pattern)
              ? Math.floor(result.compared * 0.0005)
              : 0;
            expect(
              result.different,
              `${pattern} zoom ${zoom} dpr ${dpr}: max diff ${result.maxDifference}`,
            ).toBeLessThanOrEqual(allowed);
          }
        }
      });
    });
  }

  for (const pattern of PATTERNS.filter((p) => p !== 'blank')) {
    test(`${pattern}: a zoom sweep changes the pattern smoothly, with no pop between level-of-detail levels`, async ({
      page,
    }) => {
      const size = { width: 400, height: 260 };
      await open(page, size);
      await page.evaluate((p) => {
        const h = (window as unknown as W).__dvizhBackgroundHarness;
        h.setContent(false);
        h.setBackground({ pattern: p, theme: 'light', spacing: 24, subdivisions: 5 });
      }, pattern);
      // Zoom about the viewport center in steps of 1%, from 60% (12 px cells: about 33 lines per
      // axis, so one line entering the view is a small change) down to the 2% minimum. That crosses
      // the doubling about five times.
      const series = await page.evaluate(async (size) => {
        const h = (window as unknown as W).__dvizhBackgroundHarness;
        const out: { zoom: number; coverage: number }[] = [];
        for (let zoom = 0.6; zoom >= 0.02 - 1e-9; zoom /= 1.01) {
          h.setCamera(-size.width / 2 / zoom, -size.height / 2 / zoom, zoom);
          await h.settle();
          out.push({ zoom, coverage: h.coverage() });
        }
        return out;
      }, size);
      expect(series.length).toBeGreaterThan(300);
      let maxJump = 0;
      let at = 0;
      for (let i = 1; i < series.length; i += 1) {
        const a = series[i - 1]!.coverage;
        const b = series[i]!.coverage;
        const jump = Math.abs(b - a) / Math.max(a, b, 1e-9);
        if (jump > maxJump) {
          maxJump = jump;
          at = series[i]!.zoom;
        }
      }
      // A pop (a family of lines or dots appearing or vanishing in one step) changes the covered
      // area by 50% or more. Smooth fades and the natural change of density stay far below that.
      expect(
        maxJump,
        `${pattern}: largest step ${maxJump.toFixed(3)} at zoom ${at.toFixed(4)}`,
      ).toBeLessThan(0.15);
    });
  }

  test('zoom-sweep screenshots of the hardest patterns', async ({ page }) => {
    const size = { width: 360, height: 240 };
    await open(page, size);
    const sweep = [1, 0.5, 0.35, 0.25, 0.18, 0.13, 0.09, 0.065, 0.045, 0.03, 0.02];
    for (const pattern of ['graph', 'isometric', 'hex'] as Pattern[]) {
      for (const [i, zoom] of sweep.entries()) {
        await show(page, { pattern, theme: 'light', spacing: 24, subdivisions: 5 }, zoom, size);
        await expect(page).toHaveScreenshot(
          `sweep-${pattern}-${String(i).padStart(2, '0')}-zoom-${zoom}.png`,
          { animations: 'disabled', threshold: 0, maxDiffPixels: 8 },
        );
      }
    }
  });
});

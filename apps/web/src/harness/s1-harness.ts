/**
 * Development page for Spike S1 (`/?harness=s1`): the low-latency wet-ink harness from
 * `@dvizh/engine` over the web platform. The same page runs in the desktop app (see
 * `apps/desktop/src/dev-harness.ts`); this one lets the Playwright tests and a browser exercise it.
 *
 * Imported dynamically behind `import.meta.env.DEV`, so production bundles do not contain it.
 */
import { mountLowLatencyHarness } from '@dvizh/engine';
import { createWebPlatform } from '@dvizh/platform-web';

export async function mountS1Harness(container: HTMLElement): Promise<void> {
  await mountLowLatencyHarness(container, { platform: createWebPlatform() });
}

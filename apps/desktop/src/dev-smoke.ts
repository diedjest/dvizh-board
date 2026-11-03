/**
 * Development-only wiring of the storage smoke path. `main.tsx` imports this behind
 * `import.meta.env.DEV`, so production bundles never contain it, and only when the dev server was
 * started with `VITE_DVIZH_SMOKE=1`, for example `VITE_DVIZH_SMOKE=1 pnpm dev:desktop`.
 *
 * The report goes to the page (`#dvizh-smoke`) and, through the debug-only `dev_report` command,
 * to the native log, so a headless run can read the verdict from the process output.
 * These strings are diagnostics for developers, not user-facing text, so they bypass `t()`.
 */
import { createTauriPlatform } from '@dvizh/platform-tauri';
import { invoke } from '@tauri-apps/api/core';
import { formatReport, runSmoke } from './smoke';

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function startSmoke(): Promise<void> {
  const out = document.createElement('pre');
  out.id = 'dvizh-smoke';
  out.style.cssText =
    'position:fixed;inset:0;margin:0;padding:16px;background:#fff;color:#000;z-index:99999;overflow:auto';
  out.textContent = 'smoke: running';
  document.body.append(out);
  let text: string;
  try {
    const platform = await createTauriPlatform();
    const report = await runSmoke(platform, {
      isSecureContext: window.isSecureContext,
      origin: window.location.origin,
      sha256Hex,
    });
    text = formatReport(report);
  } catch (error) {
    text = `SMOKE FAILED\n${String(error)}`;
  }
  out.textContent = text;
  // One call per line: the native log prefixes each message.
  for (const line of text.split('\n')) await invoke('dev_report', { line });
}

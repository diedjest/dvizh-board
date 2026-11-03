import { describe, expect, it } from 'vitest';
import * as api from '../src/index';
import { scriptedShell } from './helpers';

describe('@dvizh/platform-tauri public surface', () => {
  it('exports exactly the documented runtime API', () => {
    expect(Object.keys(api).sort()).toEqual([
      'TauriPlatformError',
      'createTauriPlatform',
      'decodeBinary',
    ]);
  });

  it('builds a desktop Platform with every port of section 16.1', async () => {
    const platform = await api.createTauriPlatform({
      transport: scriptedShell({ app_info: () => ({ os: 'windows', version: '0.0.0' }) }).transport,
    });
    expect(Object.keys(platform).sort()).toEqual([
      'boards',
      'files',
      'info',
      'settings',
      'shell',
      'workers',
    ]);
    expect(platform.info.kind).toBe('desktop');
    for (const method of [
      'list',
      'create',
      'open',
      'delete',
      'duplicate',
      'importFile',
      'exportFile',
    ]) {
      expect(typeof (platform.boards as unknown as Record<string, unknown>)[method]).toBe(
        'function',
      );
    }
  });

  it('does not build a Platform when the shell cannot be reached', async () => {
    const transport = {
      invoke: () => Promise.reject(new Error('no shell')),
    };
    await expect(api.createTauriPlatform({ transport })).rejects.toBeInstanceOf(
      api.TauriPlatformError,
    );
  });
});

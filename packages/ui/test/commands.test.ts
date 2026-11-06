import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_COMMAND_LABEL_KEYS,
  CommandRegistry,
  registerBuiltinCommands,
  type BoardEngine,
  type EngineSnapshot,
} from '@dvizh/engine';
import { newId } from '@dvizh/schema';
import { en, type MessageKey } from '../src/i18n/en';
import { isMessageKey, t, translateKey } from '../src/i18n';
import { PrefsStore } from '../src/stores/prefs-store';
import { UiStore } from '../src/stores/ui-store';
import { UI_COMMAND_LABEL_KEYS, registerUiCommands } from '../src/ui-commands';

const pageA = newId('page');
const pageB = newId('page');

interface Rig {
  readonly registry: CommandRegistry;
  readonly ui: UiStore;
  readonly prefs: PrefsStore;
  readonly boardDispatch: ReturnType<typeof vi.fn>;
  readonly setReadOnly: (value: boolean) => void;
  readonly remove: () => void;
}

function rig(): Rig {
  let readOnly = false;
  const snapshot = (): EngineSnapshot =>
    ({
      session: {},
      pageId: pageA,
      activeTool: 'select',
      toolIds: ['select', 'hand'],
      interacting: false,
      canUndo: false,
      canRedo: false,
      readOnly,
    }) as unknown as EngineSnapshot;
  const boardDispatch = vi.fn(() => ({ ok: true }));
  const view = {
    pages: [
      { id: pageA, title: 'One' },
      { id: pageB, title: 'Two' },
    ],
    currentPageId: pageA,
  };
  const holder: { engine: unknown } = { engine: null };
  const registry = new CommandRegistry({
    get engine() {
      return holder.engine as never;
    },
    snapshot,
  });
  const engine = {
    commands: registry,
    board: { view, dispatch: boardDispatch },
    dispatch: (id: string, args?: unknown) => registry.execute(id, args).then(() => undefined),
  };
  holder.engine = engine;
  registerBuiltinCommands(registry);
  const ui = new UiStore();
  const prefs = new PrefsStore(null);
  const remove = registerUiCommands(engine as unknown as BoardEngine, { ui, prefs });
  return {
    registry,
    ui,
    prefs,
    boardDispatch,
    setReadOnly: (value) => {
      readOnly = value;
    },
    remove,
  };
}

describe('the message catalog', () => {
  it('has a non-empty entry for every label key of every command the app registers (K-M05a-4)', () => {
    const keys = [...BUILTIN_COMMAND_LABEL_KEYS, ...UI_COMMAND_LABEL_KEYS];
    const missing = keys.filter((key) => !isMessageKey(key) || en[key as MessageKey].trim() === '');
    expect(missing).toEqual([]);
  });

  it('covers every command that is actually registered, not only the lists', () => {
    const { registry } = rig();
    const missing = registry
      .list()
      .map((command) => command.labelKey)
      .filter((key) => !isMessageKey(key));
    expect(missing).toEqual([]);
  });

  it('translates a known key, interpolates, and shows an unknown key as it is', () => {
    expect(translateKey('command.edit.undo')).toBe('Undo');
    expect(t('board.defaultPageTitle', { n: 3 })).toBe('Page 3');
    expect(translateKey('command.nothing.here')).toBe('command.nothing.here');
    expect(isMessageKey('toString')).toBe(false);
    expect(isMessageKey('constructor')).toBe(false);
  });

  it('uses each placeholder in a message only if it is a plain {{name}}', () => {
    for (const [key, text] of Object.entries(en)) {
      const opens = text.match(/\{\{/g)?.length ?? 0;
      const closes = text.match(/\}\}/g)?.length ?? 0;
      expect({ key, opens }).toEqual({ key, opens: closes });
    }
  });
});

describe('the UI commands', () => {
  let r: Rig;
  beforeEach(() => {
    r = rig();
  });

  it('registers the command ids the interface dispatches', () => {
    for (const id of [
      'palette.open',
      'panel.algebra',
      'panel.properties',
      'panel.cas',
      'panel.history',
      'panel.scene3d',
      'panel.toggle',
      'view.pageStrip',
      'page.add',
      'page.next',
      'page.prev',
      'page.select',
      'page.rename',
      'theme.system',
      'theme.light',
      'theme.dark',
      'touch.auto',
      'touch.on',
      'touch.off',
    ]) {
      expect(r.registry.has(id), id).toBe(true);
    }
  });

  it('keeps the palette command and the argument-taking commands out of the palette', () => {
    const hidden = r.registry
      .list()
      .filter((c) => c.hidden)
      .map((c) => c.id)
      .sort();
    expect(hidden).toEqual([
      'edit.cancel',
      'page.rename',
      'page.select',
      'palette.open',
      'pen.set',
      'selection.style',
      'shape.set',
    ]);
  });

  it('opens and closes the palette with its shortcut command', async () => {
    expect(r.registry.shortcutsOf('palette.open')).toEqual(['Ctrl+k']);
    expect(r.registry.runShortcut('Ctrl+k')).toBe(true);
    expect(r.ui.getState().paletteOpen).toBe(true);
    await r.registry.execute('palette.open');
    expect(r.ui.getState().paletteOpen).toBe(false);
  });

  it('shows and hides panels', async () => {
    await r.registry.execute('panel.cas');
    expect(r.ui.getState()).toMatchObject({ dockOpen: true, dockTab: 'cas' });
    await r.registry.execute('panel.cas');
    expect(r.ui.getState().dockOpen).toBe(false);
    await r.registry.execute('panel.toggle');
    expect(r.ui.getState().dockOpen).toBe(true);
    await r.registry.execute('view.pageStrip');
    expect(r.ui.getState().pageStripOpen).toBe(false);
  });

  it('sets the theme and the touch mode', async () => {
    await r.registry.execute('theme.dark');
    await r.registry.execute('touch.on');
    expect(r.prefs.getState()).toEqual({ theme: 'dark', touch: 'on' });
  });

  it('adds a page with the next default title, and steps between pages', async () => {
    await r.registry.execute('page.add');
    expect(r.boardDispatch).toHaveBeenLastCalledWith({ type: 'page.add', title: 'Page 3' });
    await r.registry.execute('page.next');
    expect(r.boardDispatch).toHaveBeenLastCalledWith({ type: 'page.select', pageId: pageB });
    r.boardDispatch.mockClear();
    await r.registry.execute('page.prev'); // already on the first page
    expect(r.boardDispatch).not.toHaveBeenCalled();
  });

  it('switches to a page by id, and rejects arguments that are not a page id', async () => {
    await r.registry.execute('page.select', { pageId: pageB });
    expect(r.boardDispatch).toHaveBeenLastCalledWith({ type: 'page.select', pageId: pageB });
    for (const bad of [undefined, null, 5, {}, { pageId: 'nope' }, { pageId: newId('item') }]) {
      await expect(r.registry.execute('page.select', bad)).rejects.toBeInstanceOf(TypeError);
    }
  });

  it('renames a page, and rejects a missing title or id', async () => {
    await r.registry.execute('page.rename', { pageId: pageA, title: 'Quadratics' });
    expect(r.boardDispatch).toHaveBeenLastCalledWith({
      type: 'page.rename',
      pageId: pageA,
      title: 'Quadratics',
    });
    await expect(r.registry.execute('page.rename', { pageId: pageA })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(r.registry.execute('page.rename', { title: 'x' })).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it('reports a rename the board refused instead of ignoring it', async () => {
    r.boardDispatch.mockReturnValueOnce({ ok: false } as never);
    await expect(
      r.registry.execute('page.rename', { pageId: pageA, title: 'x' }),
    ).rejects.toBeInstanceOf(Error);
  });

  it('does not add or rename pages on a read-only board', async () => {
    r.setReadOnly(true);
    expect(await r.registry.execute('page.add')).toBe('disabled');
    expect(await r.registry.execute('page.rename', { pageId: pageA, title: 'x' })).toBe('disabled');
    expect(r.boardDispatch).not.toHaveBeenCalled();
    // Looking at another page changes nothing in the document, so it stays available.
    expect(await r.registry.execute('page.next')).toBe('ran');
  });

  it('removes its commands again, so a remount can register them once more', () => {
    r.remove();
    expect(r.registry.has('palette.open')).toBe(false);
    expect(r.registry.has('page.rename')).toBe(false);
    expect(() => registerUiCommands({ commands: r.registry } as never, r)).not.toThrow();
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_COMMAND_LABEL_KEYS,
  CommandRegistry,
  DEFAULT_SHORTCUTS,
  DuplicateCommandError,
  InvalidChordError,
  UnknownCommandError,
  canonicalChord,
  type Command,
  type CommandHost,
  type EngineSnapshot,
} from '../src/index';

type MutableSnapshot = { -readonly [K in keyof EngineSnapshot]?: EngineSnapshot[K] };

function snapshot(over: MutableSnapshot = {}): EngineSnapshot {
  return {
    session: undefined as never,
    pageId: null,
    activeTool: 'select',
    toolIds: ['select'],
    interacting: false,
    canUndo: false,
    canRedo: false,
    readOnly: false,
    ...over,
  };
}

function rig(snap: MutableSnapshot = {}) {
  const errors: [unknown, string][] = [];
  const engine = { marker: 'engine' } as never;
  const host: CommandHost = {
    engine,
    snapshot: () => snapshot(snap),
    onError: (error, id) => errors.push([error, id]),
  };
  return { registry: new CommandRegistry(host), errors, engine, snap };
}

const cmd = (id: string, over: Partial<Command<unknown>> = {}): Command<unknown> => ({
  id,
  labelKey: `command.${id}`,
  run: () => undefined,
  ...over,
});

describe('CommandRegistry: registering and running', () => {
  it('lists commands with their bindings and whether they apply now', () => {
    const { registry } = rig({ canUndo: false });
    registry.register(cmd('edit.undo', { when: (s) => s.canUndo }));
    registry.register(cmd('custom', { shortcut: ['Ctrl+Alt+Q'] }));
    expect(registry.list()).toEqual([
      {
        id: 'edit.undo',
        labelKey: 'command.edit.undo',
        shortcuts: ['Ctrl+z'],
        enabled: false,
        hidden: false,
      },
      {
        id: 'custom',
        labelKey: 'command.custom',
        shortcuts: ['Ctrl+Alt+q'],
        enabled: true,
        hidden: false,
      },
    ]);
    expect(registry.has('edit.undo')).toBe(true);
    expect(registry.has('nope')).toBe(false);
  });

  it('marks a hidden command so the palette can leave it out, and still runs it', async () => {
    const { registry } = rig();
    const run = vi.fn();
    registry.register(cmd('secret', { hidden: true, run }));
    registry.register(cmd('plain'));
    expect(registry.list().map((c) => [c.id, c.hidden])).toEqual([
      ['secret', true],
      ['plain', false],
    ]);
    await expect(registry.execute('secret')).resolves.toBe('ran');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('rejects a duplicate id and a bad shortcut, registering nothing', () => {
    const { registry } = rig();
    registry.register(cmd('a'));
    expect(() => registry.register(cmd('a'))).toThrow(DuplicateCommandError);
    expect(() => registry.register(cmd('b', { shortcut: 'Ctrl+' }))).toThrow(InvalidChordError);
    expect(registry.has('b')).toBe(false);
  });

  it('removes a command with the function register returns, and only that command', () => {
    const { registry } = rig();
    const remove = registry.register(cmd('a', { shortcut: 'Ctrl+Alt+A' }));
    expect(registry.commandsFor('Ctrl+Alt+A')).toEqual(['a']);
    remove();
    expect(registry.has('a')).toBe(false);
    expect(registry.commandsFor('Ctrl+Alt+A')).toEqual([]);
    registry.register(cmd('a'));
    remove();
    expect(registry.has('a')).toBe(true);
  });

  it('runs a command with the engine and its arguments, immediately', async () => {
    const { registry, engine } = rig();
    const run = vi.fn();
    registry.register(cmd('go', { run }));
    const promise = registry.execute('go', { n: 1 });
    // The effect is visible before anything is awaited.
    expect(run).toHaveBeenCalledWith(engine, { n: 1 });
    await expect(promise).resolves.toBe('ran');
  });

  it('waits for an asynchronous command and passes its failure to the caller', async () => {
    const { registry } = rig();
    let done = false;
    registry.register(
      cmd('slow', {
        run: async () => {
          await Promise.resolve();
          done = true;
        },
      }),
    );
    registry.register(
      cmd('bad', {
        run: () => {
          throw new Error('nope');
        },
      }),
    );
    registry.register(cmd('bad-async', { run: () => Promise.reject(new Error('later')) }));
    await registry.execute('slow');
    expect(done).toBe(true);
    await expect(registry.execute('bad')).rejects.toThrow('nope');
    await expect(registry.execute('bad-async')).rejects.toThrow('later');
  });

  it('rejects an unknown id', async () => {
    const { registry } = rig();
    await expect(registry.execute('missing')).rejects.toBeInstanceOf(UnknownCommandError);
  });

  it('skips a command whose guard says no, and reports it as disabled', async () => {
    const { registry } = rig({ canUndo: false });
    const run = vi.fn();
    registry.register(cmd('edit.undo', { when: (s) => s.canUndo, run }));
    await expect(registry.execute('edit.undo')).resolves.toBe('disabled');
    expect(run).not.toHaveBeenCalled();
    expect(registry.canRun('edit.undo')).toBe(false);
    expect(registry.canRun('missing')).toBe(false);
  });

  it('a guard that throws disables its command and is reported, without breaking others', async () => {
    const { registry, errors } = rig();
    const ok = vi.fn();
    registry.register(
      cmd('broken', {
        when: () => {
          throw new Error('guard');
        },
      }),
    );
    registry.register(cmd('fine', { run: ok }));
    await expect(registry.execute('broken')).resolves.toBe('disabled');
    expect(errors.map(([, id]) => id)).toEqual(['broken']);
    await registry.execute('fine');
    expect(ok).toHaveBeenCalled();
    expect(registry.list().map((c) => c.enabled)).toEqual([false, true]);
  });
});

describe('CommandRegistry: shortcuts', () => {
  it('resolves bindings as: user remap, the command, then Appendix C', () => {
    const { registry } = rig();
    registry.register(cmd('tool.hand'));
    registry.register(cmd('own', { shortcut: 'Ctrl+Alt+O' }));
    registry.register(cmd('unlisted'));
    expect(registry.shortcutsOf('tool.hand')).toEqual(['h']);
    expect(registry.shortcutsOf('own')).toEqual(['Ctrl+Alt+o']);
    expect(registry.shortcutsOf('unlisted')).toEqual([]);

    registry.setShortcuts('tool.hand', ['Ctrl+Alt+H', 'F2']);
    expect(registry.shortcutsOf('tool.hand')).toEqual(['Ctrl+Alt+h', 'F2']);
    expect(registry.commandsFor('h')).toEqual([]);
    expect(registry.commandsFor('F2')).toEqual(['tool.hand']);
    registry.setShortcuts('tool.hand', []);
    expect(registry.shortcutsOf('tool.hand')).toEqual([]);
    registry.setShortcuts('tool.hand', null);
    expect(registry.shortcutsOf('tool.hand')).toEqual(['h']);
  });

  it('rejects a bad remap without changing anything', () => {
    const { registry } = rig();
    registry.register(cmd('tool.hand'));
    expect(() => registry.setShortcuts('tool.hand', ['F2', 'Ctrl+'])).toThrow(InvalidChordError);
    expect(registry.shortcutsOf('tool.hand')).toEqual(['h']);
  });

  it('accepts a remap for a command that is not registered yet', () => {
    const { registry } = rig();
    registry.setShortcuts('late', ['F9']);
    expect(registry.commandsFor('F9')).toEqual([]);
    registry.register(cmd('late'));
    expect(registry.commandsFor('F9')).toEqual(['late']);
  });

  it('runs the first enabled command bound to a chord and says so', async () => {
    const { registry, snap } = rig({ interacting: true });
    const first = vi.fn();
    const second = vi.fn();
    registry.register(
      cmd('first', { shortcut: 'Ctrl+Alt+X', when: (s) => !s.interacting, run: first }),
    );
    registry.register(cmd('second', { shortcut: 'Ctrl+Alt+X', run: second }));
    expect(registry.runShortcut('Ctrl+Alt+x')).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    snap.interacting = false;
    expect(registry.runShortcut('Ctrl+Alt+x')).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('does not handle a chord nobody is bound to, or one whose commands are all off', () => {
    const { registry } = rig();
    registry.register(cmd('off', { shortcut: 'Ctrl+Alt+Z', when: () => false }));
    expect(registry.runShortcut('Ctrl+Alt+z')).toBe(false);
    expect(registry.runShortcut('Ctrl+Alt+y')).toBe(false);
  });

  it('a held key repeats only the commands that ask for it, and swallows the rest', () => {
    const { registry } = rig();
    const once = vi.fn();
    const many = vi.fn();
    registry.register(cmd('once', { shortcut: 'Ctrl+Alt+1', run: once }));
    registry.register(cmd('many', { shortcut: 'Ctrl+Alt+2', run: many, repeatable: true }));
    expect(registry.runShortcut('Ctrl+Alt+1', true)).toBe(true);
    expect(once).not.toHaveBeenCalled();
    expect(registry.runShortcut('Ctrl+Alt+2', true)).toBe(true);
    expect(many).toHaveBeenCalledTimes(1);
  });

  it('reports a failing shortcut command through the host', async () => {
    const { registry, errors } = rig();
    registry.register(
      cmd('bad', {
        shortcut: 'Ctrl+Alt+B',
        run: () => {
          throw new Error('shortcut failed');
        },
      }),
    );
    expect(registry.runShortcut('Ctrl+Alt+b')).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(errors.map(([e, id]) => [(e as Error).message, id])).toEqual([
      ['shortcut failed', 'bad'],
    ]);
  });
});

describe('Appendix C', () => {
  // ARCHITECTURE.md Appendix C, row by row: [key, action]. `Space`, `Shift` and `Alt` are not
  // bindings of a command (see keymap.ts).
  const APPENDIX_C: readonly (readonly [key: string, command: string])[] = [
    ['V', 'tool.select'],
    ['H', 'tool.hand'],
    ['P', 'tool.pen'],
    ['I', 'tool.highlighter'],
    ['E', 'tool.eraser'],
    ['L', 'tool.line'],
    ['R', 'tool.rect'],
    ['O', 'tool.ellipse'],
    ['T', 'tool.text'],
    ['F', 'tool.formula'],
    ['.', 'tool.point'],
    ['G', 'precision.toggle'],
    ['S', 'snap.toggle'],
    ['F5', 'presentation.toggle'],
    ['Ctrl+Shift+E', 'export.open'],
    ['Ctrl+Alt+C', 'panel.cas'],
    ['Ctrl+Z', 'edit.undo'],
    ['Ctrl+Y', 'edit.redo'],
    ['Ctrl+Shift+Z', 'edit.redo'],
    ['Ctrl+K', 'palette.open'],
    ['Ctrl+D', 'selection.duplicate'],
    ['Ctrl+G', 'selection.group'],
    ['Ctrl+0', 'view.zoomFit'],
    ['Ctrl+1', 'view.zoom100'],
    ['Ctrl+Plus', 'view.zoomIn'],
    ['Ctrl+Minus', 'view.zoomOut'],
    ['Escape', 'edit.cancel'],
    ['Delete', 'selection.delete'],
    ['Tab', 'hud.nextField'],
    ['Ctrl+Alt+A', 'panel.algebra'],
    ['Ctrl+Alt+H', 'panel.history'],
  ];

  it('binds every key of the table to its action', () => {
    for (const [key, command] of APPENDIX_C) {
      const bound = (DEFAULT_SHORTCUTS[command] ?? []).map(canonicalChord);
      expect(bound, `${key} -> ${command}`).toContain(canonicalChord(key));
    }
  });

  it('has no binding that the table does not list', () => {
    const listed = new Set(
      APPENDIX_C.map(([key, command]) => `${command}\n${canonicalChord(key)}`),
    );
    for (const [command, chords] of Object.entries(DEFAULT_SHORTCUTS)) {
      for (const chord of chords) {
        // `Ctrl+=` is the unshifted spelling of Ctrl+Plus.
        if (command === 'view.zoomIn' && chord === 'Ctrl+=') continue;
        expect(listed.has(`${command}\n${canonicalChord(chord)}`), `${command} ${chord}`).toBe(
          true,
        );
      }
    }
  });

  it('gives no two commands the same chord', () => {
    const seen = new Map<string, string>();
    for (const [command, chords] of Object.entries(DEFAULT_SHORTCUTS)) {
      for (const chord of chords) {
        const canonical = canonicalChord(chord);
        expect(seen.get(canonical), `${chord} is bound twice`).toBeUndefined();
        seen.set(canonical, command);
      }
    }
  });

  it('gives every built-in command a unique label key', () => {
    expect(new Set(BUILTIN_COMMAND_LABEL_KEYS).size).toBe(BUILTIN_COMMAND_LABEL_KEYS.length);
    for (const key of BUILTIN_COMMAND_LABEL_KEYS) expect(key).toMatch(/^command\./);
  });
});

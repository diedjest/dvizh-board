import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Camera } from '@dvizh/render';
import { createSchemaRegistry } from '@dvizh/schema';
import {
  BoardEngine,
  CasUnavailableError,
  EngineDisposedError,
  UnknownCommandError,
  decodeSession,
  nullServiceNames,
} from '../src/index';
import { key, raw } from './synthetic';
import { groupItem, itemId, newLog, noErrors, openEngine, recordingTool, settle } from './rig';
import { MemoryRepository } from './memory-platform';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

type Engine = Awaited<ReturnType<typeof openEngine>>['engine'];

describe('BoardEngine: the facade of section 8.1', () => {
  it('exposes every part, and the ones that do not exist yet are typed null implementations', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    for (const part of [
      e.store,
      e.session,
      e.graph,
      e.commands,
      e.tools,
      e.camera,
      e.renderer,
      e.snap,
      e.cas,
    ]) {
      expect(part).toBeDefined();
    }
    expect(nullServiceNames({ graph: e.graph, snap: e.snap, cas: e.cas, hud: e.hud })).toEqual([
      'graph',
      'snap',
      'cas',
      'hud',
    ]);
    expect(e.graph.implementation).toBe('null');
    expect(e.snap.query({ x: 1, y: 2 })).toBeNull();
    expect(e.cas.available).toBe(false);
    await expect(e.cas.run('simplify', {})).rejects.toBeInstanceOf(CasUnavailableError);
    expect(e.scene.contentBounds(e.board.view.currentPageId!)).toBeNull();
    expect(e.renderer.mounted).toBe(false);
    expect(e.mounted).toBe(false);
    noErrors(rig);
    await e.dispose();
  });

  it('accepts real services in place of the null ones', async () => {
    const graph = { implementation: 'real', version: 3 } as const;
    const rig = await openEngine({ services: { graph } });
    const e = rig.engine;
    expect(e.graph).toBe(graph);
    expect(
      nullServiceNames({ graph: e.graph, snap: e.snap, cas: e.cas, hud: e.hud }),
    ).not.toContain('graph');
    await e.dispose();
  });

  it('starts on the first page with the Select tool and the default camera', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    expect(e.tools.activeId).toBe('select');
    expect(e.tools.ids).toEqual([
      'select',
      'lasso',
      'hand',
      'pen',
      'highlighter',
      'laser',
      'line',
      'arrow',
      'doubleArrow',
      'rect',
      'roundRect',
      'ellipse',
      'triangle',
      'rightTriangle',
      'polygon',
      'polyline',
    ]);
    expect(e.camera.pageId).toBe(e.board.view.currentPageId);
    expect(e.camera.camera.zoom).toBe(1);
    expect(e.session.getState().currentPageId).toBe(e.board.view.currentPageId);
    await e.dispose();
  });

  it('dispatch rejects an unknown command, and after dispose', async () => {
    const rig = await openEngine();
    await expect(rig.engine.dispatch('no.such.command')).rejects.toBeInstanceOf(
      UnknownCommandError,
    );
    await rig.engine.dispose();
    await expect(rig.engine.dispatch('view.zoom100')).rejects.toBeInstanceOf(EngineDisposedError);
    // Disposing twice is fine.
    await rig.engine.dispose();
    expect(() => rig.engine.mount({} as HTMLElement)).toThrow(EngineDisposedError);
  });

  it('dispose writes the document, closes the session, and leaves nothing pending', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const pageId = e.board.view.currentPageId!;
    e.store.transact((tx) => tx.put(groupItem(pageId, 1)), { label: 'add' });
    await e.dispose();
    expect(rig.board.calls.at(-1)).toBe('close');
    expect(rig.board.snapshot).not.toBeNull();
    noErrors(rig);
  });
});

describe('BoardEngine.openById', () => {
  const deps = (repo: MemoryRepository) => ({
    platform: { boards: repo } as never,
    registries: { schema: createSchemaRegistry() },
  });

  it('opens the board the user picked', async () => {
    const repo = new MemoryRepository();
    const id = await repo.create({ title: 'Algebra', schemaVersion: 1, actorId: 'actor-1' });
    const engine = await BoardEngine.openById(deps(repo), id, { initialPageTitle: 'Page 1' });
    expect(engine.board.view.title).toBe('Algebra');
    expect(engine.board.view.pages).toHaveLength(1);
    await engine.dispose();
  });

  it('rejects for a board that does not exist, without opening a session', async () => {
    const repo = new MemoryRepository();
    await expect(
      BoardEngine.openById(deps(repo), 'board:missing' as never, { initialPageTitle: 'Page 1' }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('closes the session again when loading fails, so the board can be opened later', async () => {
    const repo = new MemoryRepository();
    const id = await repo.create({ title: 'Algebra', schemaVersion: 1, actorId: 'actor-1' });
    const board = repo.boards.get(id)!;
    board.failNext.set('loadState', 1);
    await expect(
      BoardEngine.openById(deps(repo), id, { initialPageTitle: 'Page 1' }),
    ).rejects.toBeDefined();
    expect(board.callsOf('close')).toBe(1);
    const again = await BoardEngine.openById(deps(repo), id, { initialPageTitle: 'Page 1' });
    expect(again.board.view.title).toBe('Algebra');
    await again.dispose();
  });
});

describe('BoardEngine: commands', () => {
  it('runs each built-in command from dispatch', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.camera.setViewport(800, 600);

    await e.dispatch('tool.hand');
    expect(e.tools.activeId).toBe('hand');
    expect(e.session.getState().activeTool).toBe('hand');
    await e.dispatch('tool.select');
    expect(e.tools.activeId).toBe('select');

    await e.dispatch('snap.toggle');
    expect(e.session.getState().snapEnabled).toBe(false);
    await e.dispatch('precision.toggle');
    expect(e.session.getState().precision).toBe(true);

    await e.dispatch('view.zoomIn');
    expect(e.camera.camera.zoom).toBeCloseTo(1.25, 12);
    await e.dispatch('view.zoomOut');
    expect(e.camera.camera.zoom).toBeCloseTo(1, 12);
    await e.dispatch('view.zoomIn');
    await e.dispatch('view.zoomIn');
    await e.dispatch('view.zoom100');
    expect(e.camera.camera.zoom).toBe(1);
    noErrors(rig);
    await e.dispose();
  });

  it('keeps the middle of the viewport fixed when zooming from the keyboard', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.camera.setViewport(1000, 500);
    e.camera.set(e.camera.camera.with({ x: 120, y: -40, zoom: 4 }));
    const centerWorld = e.camera.camera.screenToWorld({ x: 500, y: 250 });
    for (const command of ['view.zoomIn', 'view.zoomOut', 'view.zoom100']) {
      await e.dispatch(command);
      const after = e.camera.camera.screenToWorld({ x: 500, y: 250 });
      expect(after.x, command).toBeCloseTo(centerWorld.x, 9);
      expect(after.y, command).toBeCloseTo(centerWorld.y, 9);
    }
    expect(e.camera.camera.zoom).toBe(1);
    await e.dispose();
  });

  it('zoom to fit frames the given bounds, or returns to the default view on an empty page', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.camera.setViewport(1000, 600);
    await e.dispatch('view.zoomFit', { bounds: { x: 0, y: 0, w: 2000, h: 1000 } });
    const camera = e.camera.camera;
    // 1000x600 minus a 48 px margin on each side fits 2000x1000 at min(904/2000, 504/1000).
    expect(camera.zoom).toBeCloseTo(0.452, 6);
    const topLeft = camera.worldToScreen({ x: 0, y: 0 });
    const bottomRight = camera.worldToScreen({ x: 2000, y: 1000 });
    expect(topLeft.x + bottomRight.x).toBeCloseTo(1000, 6);
    expect(topLeft.y + bottomRight.y).toBeCloseTo(600, 6);
    expect(topLeft.x).toBeGreaterThanOrEqual(48 - 1e-6);

    e.camera.set(camera.panBy(500, 500).with({ zoom: 8 }));
    await e.dispatch('view.zoomFit');
    expect(e.camera.camera.isSame(new Camera())).toBe(true);
    await e.dispose();
  });

  it('undo and redo go through the store, and only apply when there is something to do', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const pageId = e.board.view.currentPageId!;
    await e.dispatch('edit.undo');
    e.store.transact((tx) => tx.put(groupItem(pageId, 1)), { label: 'add' });
    expect(e.commands.canRun('edit.undo')).toBe(true);
    expect(e.commands.canRun('edit.redo')).toBe(false);
    await e.dispatch('edit.undo');
    expect(e.store.get(itemId(1))).toBeUndefined();
    expect(e.commands.canRun('edit.redo')).toBe(true);
    await e.dispatch('edit.redo');
    expect(e.store.get(itemId(1))).toBeDefined();
    await e.dispose();
  });

  it('subscribe reports changes to what snapshot() shows, and stops when unsubscribed', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const pageId = e.board.view.currentPageId!;
    const heard = vi.fn();
    const unsubscribe = e.subscribe(heard);
    e.store.transact((tx) => tx.put(groupItem(pageId, 1)), { label: 'add' });
    expect(heard).toHaveBeenCalled();
    expect(e.snapshot().canUndo).toBe(true);
    heard.mockClear();
    e.session.setSnapEnabled(false);
    expect(heard).toHaveBeenCalledTimes(1);
    heard.mockClear();
    e.board.dispatch({ type: 'page.add', title: 'Page 2' });
    expect(heard).toHaveBeenCalled();
    heard.mockClear();
    unsubscribe();
    e.session.setSnapEnabled(true);
    e.store.undo();
    expect(heard).not.toHaveBeenCalled();
    await e.dispose();
  });

  it('a tool command applies only once that tool exists', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    // The pen exists from M06a, so the formula tool (not built yet) stands for "no such tool".
    expect(e.commands.canRun('tool.pen')).toBe(true);
    expect(e.commands.canRun('tool.formula')).toBe(false);
    await e.dispatch('tool.formula');
    expect(e.tools.activeId).toBe('select');
    expect(e.input.keyDown(key('down', 'f'))).toBe(false);
    expect(e.tools.activeId).toBe('select');

    e.tools.register('formula', recordingTool(newLog(), 'formula'));
    expect(e.commands.canRun('tool.formula')).toBe(true);
    expect(e.input.keyDown(key('down', 'f'))).toBe(true);
    expect(e.tools.activeId).toBe('formula');
    await e.dispose();
  });
});

/** Key and command pairs that must behave the same whichever way they are invoked. */
const SAME_EITHER_WAY: readonly {
  readonly name: string;
  readonly command: string;
  readonly press: ReturnType<typeof key>;
  readonly args?: unknown;
  readonly prepare?: (e: Engine) => void;
  /** The command is expected to change something visible from the prepared start. */
  readonly changes: boolean;
}[] = [
  { name: 'Select', command: 'tool.select', press: key('down', 'v'), changes: false },
  { name: 'Hand', command: 'tool.hand', press: key('down', 'h'), changes: true },
  { name: 'toggle snap', command: 'snap.toggle', press: key('down', 's'), changes: true },
  { name: 'toggle precision', command: 'precision.toggle', press: key('down', 'g'), changes: true },
  {
    name: 'zoom in (Ctrl+Plus)',
    command: 'view.zoomIn',
    press: key('down', '+', { ctrlKey: true, shiftKey: true }),
    changes: true,
  },
  {
    name: 'zoom in (Ctrl+=)',
    command: 'view.zoomIn',
    press: key('down', '=', { ctrlKey: true }),
    changes: true,
  },
  {
    name: 'zoom out',
    command: 'view.zoomOut',
    press: key('down', '-', { ctrlKey: true }),
    changes: true,
  },
  {
    name: 'zoom 100%',
    command: 'view.zoom100',
    press: key('down', '1', { ctrlKey: true }),
    changes: true,
  },
  {
    name: 'zoom to fit',
    command: 'view.zoomFit',
    press: key('down', '0', { ctrlKey: true }),
    changes: true,
  },
  {
    name: 'undo',
    command: 'edit.undo',
    press: key('down', 'z', { ctrlKey: true }),
    prepare: (e) => {
      e.store.transact((tx) => tx.put(groupItem(e.board.view.currentPageId!, 1)));
    },
    changes: true,
  },
  {
    name: 'redo (Ctrl+Y)',
    command: 'edit.redo',
    press: key('down', 'y', { ctrlKey: true }),
    prepare: (e) => {
      e.store.transact((tx) => tx.put(groupItem(e.board.view.currentPageId!, 1)));
      e.store.undo();
    },
    changes: true,
  },
  {
    name: 'redo (Ctrl+Shift+Z)',
    command: 'edit.redo',
    press: key('down', 'Z', { ctrlKey: true, shiftKey: true }),
    prepare: (e) => {
      e.store.transact((tx) => tx.put(groupItem(e.board.view.currentPageId!, 1)));
      e.store.undo();
    },
    changes: true,
  },
  {
    name: 'cancel (focused plane)',
    command: 'edit.cancel',
    press: key('down', 'Escape'),
    prepare: (e) => e.session.setFocusedPlane(itemId(3)),
    changes: true,
  },
];

async function prepared(scenario: (typeof SAME_EITHER_WAY)[number]) {
  const rig = await openEngine();
  rig.engine.camera.setViewport(900, 700);
  rig.engine.camera.set(rig.engine.camera.camera.with({ x: 33, y: -12, zoom: 2 }));
  scenario.prepare?.(rig.engine);
  return rig;
}

/** Everything observable about an engine; page ids are random per board, so they are masked. */
function observable(e: Engine): unknown {
  const state = {
    session: e.session.getState(),
    camera: { x: e.camera.camera.x, y: e.camera.camera.y, zoom: e.camera.camera.zoom },
    tool: e.tools.activeId,
    records: e.store.getSnapshot().records,
    canUndo: e.store.canUndo,
    canRedo: e.store.canRedo,
  };
  return JSON.parse(JSON.stringify(state).replaceAll(e.board.view.currentPageId!, 'page:PAGE'));
}

describe('BoardEngine: commands run identically from a shortcut and from dispatch', () => {
  for (const scenario of SAME_EITHER_WAY) {
    it(scenario.name, async () => {
      const viaKey = await prepared(scenario);
      const viaDispatch = await prepared(scenario);
      const untouched = await prepared(scenario);

      expect(viaKey.engine.input.keyDown(scenario.press)).toBe(true);
      await viaDispatch.engine.dispatch(scenario.command, scenario.args);

      expect(observable(viaKey.engine)).toEqual(observable(viaDispatch.engine));
      // Not two no-ops that happen to be equal.
      if (scenario.changes) {
        expect(observable(viaKey.engine)).not.toEqual(observable(untouched.engine));
      }
      for (const rig of [viaKey, viaDispatch, untouched]) noErrors(rig);
      await Promise.all([viaKey, viaDispatch, untouched].map((rig) => rig.engine.dispose()));
    });
  }

  it('a command that does not apply does nothing from either path, and its key is left to the browser', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const before = observable(e);
    // Nothing to undo.
    expect(e.input.keyDown(key('down', 'z', { ctrlKey: true }))).toBe(false);
    await e.dispatch('edit.undo');
    expect(observable(e)).toEqual(before);
    await e.dispose();
  });

  it('ignores a held key for a command that does not repeat, and repeats zoom', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.camera.setViewport(800, 600);
    expect(e.input.keyDown(key('down', 's'))).toBe(true);
    expect(e.session.getState().snapEnabled).toBe(false);
    expect(e.input.keyDown(key('down', 's', { repeat: true }))).toBe(true);
    expect(e.session.getState().snapEnabled).toBe(false);
    e.input.keyDown(key('down', '=', { ctrlKey: true }));
    e.input.keyDown(key('down', '=', { ctrlKey: true, repeat: true }));
    expect(e.camera.camera.zoom).toBeCloseTo(1.25 * 1.25, 12);
    await e.dispose();
  });

  it('does not run a tool-switching shortcut in the middle of a stroke', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    e.input.pointer(raw('down', { x: 10, y: 10, t: 0 }));
    expect(e.tools.busy).toBe(true);
    e.input.keyDown(key('down', 'v'));
    expect(e.tools.activeId).toBe('hand');
    e.input.pointer(raw('up', { x: 10, y: 10, t: 10 }));
    e.input.keyDown(key('down', 'v'));
    expect(e.tools.activeId).toBe('select');
    await e.dispose();
  });
});

describe('BoardEngine: Esc', () => {
  it('cancels the active state of every registered tool', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    e.tools.register('rec', recordingTool(newLog(), 'rec'));
    expect(e.tools.ids.length).toBeGreaterThanOrEqual(3);
    for (const id of e.tools.ids) {
      e.tools.activate(id);
      // Put the tool into whatever state a press-and-drag puts it in.
      e.input.pointer(raw('down', { x: 100, y: 100, t: 0 }));
      e.input.pointer(raw('move', { x: 130, y: 120, t: 16 }));
      const wasBusy = e.tools.busy;
      expect(e.input.keyDown(key('down', 'Escape'))).toBe(true);
      expect(e.tools.busy, `${id} is idle after Esc`).toBe(false);
      expect(e.tools.active?.stateName).toBe('idle');
      // Select has no states yet; every tool that has one must have been in it.
      if (id !== 'select') expect(wasBusy, `${id} was mid-interaction before Esc`).toBe(true);
      // The pointer that started it is still down; its release must not revive anything.
      e.input.pointer(raw('up', { x: 130, y: 120, t: 32 }));
      expect(e.tools.busy, `${id} stays idle after the release`).toBe(false);
    }
    noErrors(rig);
    await e.dispose();
  });

  it('cancels a pan in progress without undoing what was panned', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    e.input.pointer(raw('down', { x: 0, y: 0, t: 0 }));
    e.input.pointer(raw('move', { x: 40, y: 10, t: 16 }));
    expect(e.camera.camera.x).toBe(-40);
    e.input.keyDown(key('down', 'Escape'));
    expect(e.tools.busy).toBe(false);
    expect(e.camera.camera.x).toBe(-40);
    // Further movement with the button still down is not a pan any more.
    e.input.pointer(raw('move', { x: 90, y: 10, t: 32 }));
    expect(e.camera.camera.x).toBe(-40);
    await e.dispose();
  });

  it('ends a Space-drag first, then leaves the focused plane, then does nothing', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const plane = itemId(7);
    e.session.setFocusedPlane(plane);
    e.input.keyDown(key('down', ' '));
    e.input.pointer(raw('down', { x: 0, y: 0, t: 0 }));
    e.input.pointer(raw('move', { x: 10, y: 0, t: 16 }));
    expect(e.camera.camera.x).toBe(-10);
    e.input.keyDown(key('down', 'Escape'));
    e.input.pointer(raw('move', { x: 50, y: 0, t: 32 }));
    expect(e.camera.camera.x).toBe(-10);
    // The plane is still focused: that Esc only ended the pan.
    expect(e.session.getState().focusedPlaneId).toBe(plane);
    e.input.pointer(raw('up', { x: 50, y: 0, t: 48 }));
    e.input.keyDown(key('up', ' '));
    expect(e.cancelInteraction()).toBe(true);
    expect(e.session.getState().focusedPlaneId).toBeNull();
    expect(e.cancelInteraction()).toBe(false);
    await e.dispose();
  });
});

describe('BoardEngine: the session', () => {
  it('saves to board meta on a debounce, and restores on the next open', async () => {
    const rig = await openEngine();
    const first = rig.engine;
    const pageId = first.board.view.currentPageId!;
    await first.dispatch('tool.hand');
    await first.dispatch('snap.toggle');
    first.camera.set(first.camera.camera.with({ x: 250, y: -80, zoom: 3 }));
    await settle(400);
    expect(rig.board.sessionState).toBeNull();
    await settle(200);
    expect(rig.board.sessionState).not.toBeNull();
    expect(decodeSession(rig.board.sessionState)).toMatchObject({
      activeTool: 'hand',
      snapEnabled: false,
      cameras: { [pageId]: { x: 250, y: -80, zoom: 3 } },
    });
    await first.dispose();

    const second = await openEngine({}, { repo: rig.repo, id: rig.board.id });
    expect(second.engine.tools.activeId).toBe('hand');
    expect(second.engine.session.getState().snapEnabled).toBe(false);
    expect(second.engine.camera.camera).toMatchObject({ x: 250, y: -80, zoom: 3 });
    noErrors(second);
    await second.engine.dispose();
  });

  it('saves a change made just before dispose', async () => {
    const rig = await openEngine();
    await rig.engine.dispatch('precision.toggle');
    await rig.engine.dispose();
    expect(decodeSession(rig.board.sessionState).precision).toBe(true);
  });

  it('a camera movement is not a document change: no record, no op, no undo step', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await settle(1000);
    const records = e.store.getSnapshot().records;
    const opsBefore = rig.board.ops.length;
    e.camera.panBy(100, 100);
    await e.dispatch('tool.hand');
    await settle(2000);
    expect(e.store.getSnapshot().records).toEqual(records);
    expect(rig.board.ops.length).toBe(opsBefore);
    expect(e.store.canUndo).toBe(false);
    await e.dispose();
  });

  it('opens a board whose saved session is damaged, using the defaults', async () => {
    const rig = await openEngine();
    await rig.engine.dispose();
    rig.board.sessionState = new TextEncoder().encode('{"v":1,"activeTool":');
    const again = await openEngine({}, { repo: rig.repo, id: rig.board.id });
    expect(again.engine.tools.activeId).toBe('select');
    expect(again.engine.camera.camera.zoom).toBe(1);
    noErrors(again);
    await again.engine.dispose();
  });

  it('falls back to Select when the saved tool no longer exists, keeping the other settings', async () => {
    const rig = await openEngine();
    await rig.engine.dispose();
    rig.board.sessionState = new TextEncoder().encode(
      JSON.stringify({ v: 1, activeTool: 'eraser', snapEnabled: false }),
    );
    const again = await openEngine({}, { repo: rig.repo, id: rig.board.id });
    expect(again.engine.tools.activeId).toBe('select');
    expect(again.engine.session.getState().snapEnabled).toBe(false);
    await again.engine.dispose();
  });

  it('forgets saved cameras, selections and focus that point at things that are gone', async () => {
    const rig = await openEngine();
    const pageId = rig.engine.board.view.currentPageId!;
    const item = groupItem(pageId, 1);
    rig.engine.store.transact((tx) => tx.put(item));
    await rig.engine.dispose();
    rig.board.sessionState = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        cameras: {
          [pageId]: { x: 5, y: 6, zoom: 2 },
          'page:00000000000000000000000099': { x: 1, y: 1, zoom: 1 },
        },
        selection: [item.id, 'item:00000000000000000000000099'],
        focusedPlaneId: 'item:00000000000000000000000099',
      }),
    );
    const again = await openEngine({}, { repo: rig.repo, id: rig.board.id });
    const state = again.engine.session.getState();
    expect(Object.keys(state.cameras)).toEqual([pageId]);
    expect(state.selection).toEqual([item.id]);
    expect(state.focusedPlaneId).toBeNull();
    await again.engine.dispose();
  });

  it('drops a selected item when it is deleted, and does not bring it back with undo', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const pageId = e.board.view.currentPageId!;
    e.store.transact((tx) => tx.put(groupItem(pageId, 1)));
    e.store.transact((tx) => tx.put(groupItem(pageId, 2)));
    e.session.setSelection([itemId(1), itemId(2)]);
    e.store.transact((tx) => tx.remove(itemId(1)));
    expect(e.session.getState().selection).toEqual([itemId(2)]);
    e.store.undo();
    expect(e.store.get(itemId(1))).toBeDefined();
    expect(e.session.getState().selection).toEqual([itemId(2)]);
    e.store.undo();
    expect(e.session.getState().selection).toEqual([]);
    await e.dispose();
  });

  it('does not write session state for a read-only board', async () => {
    const rig = await openEngine();
    await rig.engine.dispose();
    rig.board.schemaVersion = 99;
    const again = await openEngine({}, { repo: rig.repo, id: rig.board.id });
    expect(again.engine.board.view.readOnly).toBe(true);
    const before = rig.board.sessionState;
    const writes = () => rig.board.calls.filter((c) => c === 'setMeta:session_state').length;
    const writesBefore = writes();
    await again.engine.dispatch('snap.toggle');
    await again.engine.dispose();
    expect(rig.board.sessionState).toBe(before);
    expect(writes()).toBe(writesBefore);
  });
});

describe('BoardEngine: pages', () => {
  it('remembers a camera for each page and restores it when coming back', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    const first = e.board.view.currentPageId!;
    e.camera.set(e.camera.camera.with({ x: 10, y: 20, zoom: 2 }));
    e.board.dispatch({ type: 'page.add', title: 'Page 2' });
    const second = e.board.view.currentPageId!;
    expect(second).not.toBe(first);
    expect(e.camera.pageId).toBe(second);
    expect(e.camera.camera.zoom).toBe(1);
    expect(e.session.getState().currentPageId).toBe(second);
    e.camera.set(e.camera.camera.with({ x: -5, y: -5, zoom: 0.5 }));
    e.board.dispatch({ type: 'page.select', pageId: first });
    expect(e.camera.camera).toMatchObject({ x: 10, y: 20, zoom: 2 });
    e.board.dispatch({ type: 'page.select', pageId: second });
    expect(e.camera.camera).toMatchObject({ x: -5, y: -5, zoom: 0.5 });
    await e.dispose();
  });

  it('changing page cancels the tool and clears the selection', async () => {
    const rig = await openEngine();
    const e = rig.engine;
    await e.dispatch('tool.hand');
    e.input.pointer(raw('down', { x: 0, y: 0, t: 0 }));
    expect(e.tools.busy).toBe(true);
    e.session.setSelection([itemId(1)]);
    e.board.dispatch({ type: 'page.add', title: 'Page 2' });
    expect(e.tools.busy).toBe(false);
    expect(e.session.getState().selection).toEqual([]);
    await e.dispose();
  });

  it('reopens on the page the user left', async () => {
    const rig = await openEngine();
    rig.engine.board.dispatch({ type: 'page.add', title: 'Page 2' });
    const second = rig.engine.board.view.currentPageId;
    await rig.engine.dispose();
    const again = await openEngine({}, { repo: rig.repo, id: rig.board.id });
    expect(again.engine.board.view.currentPageId).toBe(second);
    expect(again.engine.camera.pageId).toBe(second);
    await again.engine.dispose();
  });
});

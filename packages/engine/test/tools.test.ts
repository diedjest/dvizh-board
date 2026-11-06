import { describe, expect, it, vi } from 'vitest';
import {
  IDLE,
  SessionStore,
  Tool,
  ToolManager,
  ToolState,
  UnknownToolError,
  type BoardPointerEvent,
  type ToolContext,
  type ToolErrorSite,
} from '../src/index';
import { board } from './synthetic';

function context(): ToolContext & { invalidations: number } {
  const state = { invalidations: 0 };
  return {
    store: undefined as never,
    graph: undefined as never,
    session: new SessionStore(),
    snap: undefined as never,
    scene: undefined as never,
    commands: undefined as never,
    camera: undefined as never,
    overlay: {
      invalidate: () => {
        state.invalidations += 1;
      },
    },
    hud: undefined as never,
    ink: undefined as never,
    shapes: undefined as never,
    selection: undefined as never,
    get invalidations() {
      return state.invalidations;
    },
  };
}

class Probe {
  readonly log: string[] = [];
  toolClass(id = 't', over: { eraserOverride?: boolean } = {}) {
    const log = this.log;
    class A extends ToolState {
      override enter(info?: unknown): void {
        log.push(`${id}.A.enter(${String(info)})`);
      }
      override exit(): void {
        log.push(`${id}.A.exit`);
      }
      override onCancel(): void {
        log.push(`${id}.A.cancel`);
      }
      override onPointerMove(e: BoardPointerEvent): void {
        log.push(`${id}.A.move@${e.screen.x}`);
      }
      override onPointerUp(): void {
        log.push(`${id}.A.up`);
        this.transition(IDLE);
      }
    }
    class B extends ToolState {
      override exit(): void {
        log.push(`${id}.B.exit`);
      }
    }
    /** Forgets to implement `onCancel`: Esc must still end it. */
    class Forgetful extends ToolState {
      override exit(): void {
        log.push(`${id}.F.exit`);
      }
    }
    class T extends Tool {
      readonly id = id;
      override eraserOverride = over.eraserOverride ?? false;
      constructor(ctx: ToolContext) {
        super(ctx);
        this.children = { a: A, b: B, forgetful: Forgetful };
      }
      override enter(): void {
        log.push(`${id}.enter`);
      }
      override exit(): void {
        log.push(`${id}.exit`);
      }
      override onPointerDown(e: BoardPointerEvent): void {
        log.push(`${id}.down`);
        this.transition('a', e.screen.x);
      }
      override onDoubleClick(): void {
        log.push(`${id}.dblclick`);
      }
      override onCancel(): void {
        log.push(`${id}.root.cancel`);
      }
      override drawOverlay(): void {
        log.push(`${id}.overlay`);
      }
    }
    return T;
  }
}

describe('Tool: hierarchical state machine', () => {
  it('enters and leaves child states in order, handing over the info', () => {
    const p = new Probe();
    const tool = new (p.toolClass())(context());
    expect(tool.stateName).toBe(IDLE);
    expect(tool.busy).toBe(false);
    expect(tool.current).toBe(tool);

    tool.transition('a', 42);
    expect(tool.stateName).toBe('a');
    expect(tool.busy).toBe(true);
    expect(tool.current).not.toBe(tool);
    tool.transition('b');
    expect(tool.stateName).toBe('b');
    tool.transition(IDLE);
    expect(tool.busy).toBe(false);
    expect(p.log).toEqual(['t.A.enter(42)', 't.A.exit', 't.B.exit']);
  });

  it('a child state ends itself with transition', () => {
    const p = new Probe();
    const tool = new (p.toolClass())(context());
    tool.current.onPointerDown(board('down', { x: 7 }));
    expect(tool.stateName).toBe('a');
    tool.current.onPointerMove(board('move', { x: 9 }));
    tool.current.onPointerUp(board('up'));
    expect(tool.stateName).toBe(IDLE);
    expect(p.log).toEqual(['t.down', 't.A.enter(7)', 't.A.move@9', 't.A.up', 't.A.exit']);
  });

  it('refuses an unknown state and stays where it was', () => {
    const p = new Probe();
    const tool = new (p.toolClass())(context());
    tool.transition('a', 1);
    expect(() => tool.transition('nope')).toThrow(RangeError);
    expect(() => tool.transition('toString')).toThrow(RangeError);
    expect(tool.stateName).toBe('a');
    expect(p.log).toEqual(['t.A.enter(1)']);
  });

  it('a state that has no tool cannot transition', () => {
    class Lonely extends ToolState {
      go(): void {
        this.transition('x');
      }
    }
    expect(() => new Lonely(context()).go()).toThrow(/belongs to a tool/);
  });

  it('cancelActive calls onCancel, then leaves the state', () => {
    const p = new Probe();
    const tool = new (p.toolClass())(context());
    tool.transition('a', 1);
    p.log.length = 0;
    expect(tool.cancelActive()).toBe(true);
    expect(p.log).toEqual(['t.A.cancel', 't.A.exit']);
    expect(tool.stateName).toBe(IDLE);
  });

  it('cancelActive returns the tool to idle even when the state forgot onCancel', () => {
    const p = new Probe();
    const tool = new (p.toolClass())(context());
    tool.transition('forgetful');
    expect(tool.cancelActive()).toBe(true);
    expect(tool.stateName).toBe(IDLE);
    expect(p.log).toEqual(['t.F.exit']);
  });

  it('cancelActive still leaves the state if onCancel throws', () => {
    class Bad extends ToolState {
      override onCancel(): void {
        throw new Error('boom');
      }
    }
    class T extends Tool {
      readonly id = 't';
      constructor(ctx: ToolContext) {
        super(ctx);
        this.children = { bad: Bad };
      }
    }
    const tool = new T(context());
    tool.transition('bad');
    expect(() => tool.cancelActive()).toThrow('boom');
    expect(tool.stateName).toBe(IDLE);
  });

  it('cancelActive at idle reports nothing to cancel but still offers the tool its own onCancel', () => {
    const p = new Probe();
    const tool = new (p.toolClass())(context());
    expect(tool.cancelActive()).toBe(false);
    expect(p.log).toEqual(['t.root.cancel']);
  });

  it('a state that transitions away inside onCancel is not left twice', () => {
    const log: string[] = [];
    class Self extends ToolState {
      override onCancel(): void {
        log.push('cancel');
        this.transition(IDLE);
      }
      override exit(): void {
        log.push('exit');
      }
    }
    class T extends Tool {
      readonly id = 't';
      constructor(ctx: ToolContext) {
        super(ctx);
        this.children = { s: Self };
      }
    }
    const tool = new T(context());
    tool.transition('s');
    tool.cancelActive();
    expect(log).toEqual(['cancel', 'exit']);
  });

  it('asks for an overlay repaint when the state changes', () => {
    const ctx = context();
    const tool = new (new Probe().toolClass())(ctx);
    const before = ctx.invalidations;
    tool.transition('a');
    expect(ctx.invalidations).toBeGreaterThan(before);
  });
});

function manager(over: { onError?: (e: unknown, site: ToolErrorSite, id: string) => void } = {}) {
  const ctx = context();
  const m = new ToolManager({ context: ctx, session: ctx.session, ...over });
  return { m, ctx };
}

describe('ToolManager', () => {
  it('activates a registered tool, records it in the session, and refuses an unknown one', () => {
    const p = new Probe();
    const { m, ctx } = manager();
    m.register('t', (c) => new (p.toolClass('t'))(c));
    expect(m.activeId).toBeNull();
    m.activate('t');
    expect(m.activeId).toBe('t');
    expect(m.baseId).toBe('t');
    expect(ctx.session.getState().activeTool).toBe('t');
    expect(() => m.activate('missing')).toThrow(UnknownToolError);
    expect(m.activeId).toBe('t');
    expect(m.has('t')).toBe(true);
    expect(m.ids).toEqual(['t']);
    expect(() => m.register('t', (c) => new (p.toolClass('t'))(c))).toThrow(/already registered/);
  });

  it('switching tools cancels and leaves the old one before entering the new one', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('one', (c) => new (p.toolClass('one'))(c));
    m.register('two', (c) => new (p.toolClass('two'))(c));
    m.activate('one');
    m.pointer(board('down', { x: 1 }));
    expect(m.busy).toBe(true);
    p.log.length = 0;
    m.activate('two');
    expect(p.log).toEqual(['one.A.cancel', 'one.A.exit', 'one.exit', 'two.enter']);
    expect(m.busy).toBe(false);
  });

  it('activating the chosen tool again does nothing', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('t', (c) => new (p.toolClass('t'))(c));
    m.activate('t');
    const first = m.active;
    m.pointer(board('down'));
    m.activate('t');
    expect(m.active).toBe(first);
    expect(m.busy).toBe(true);
  });

  it('rejects a factory that builds a tool with a different id, leaving the old tool active', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('good', (c) => new (p.toolClass('good'))(c));
    m.register('liar', (c) => new (p.toolClass('other'))(c));
    m.activate('good');
    expect(() => m.activate('liar')).toThrow(/built a tool/);
    expect(m.activeId).toBe('good');
  });

  it('routes pointer events to the current state', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('t', (c) => new (p.toolClass('t'))(c));
    m.activate('t');
    p.log.length = 0;
    m.pointer(board('down', { x: 3 }));
    m.pointer(board('move', { x: 4 }));
    m.pointer(board('up', { x: 4 }));
    expect(p.log).toEqual(['t.down', 't.A.enter(3)', 't.A.move@4', 't.A.up', 't.A.exit']);
  });

  it('does not pass `leave` to tools, and treats a pointer `cancel` as Esc', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('t', (c) => new (p.toolClass('t'))(c));
    m.activate('t');
    m.pointer(board('down'));
    p.log.length = 0;
    m.pointer(board('leave'));
    expect(p.log).toEqual([]);
    m.pointer(board('cancel'));
    expect(p.log).toEqual(['t.A.cancel', 't.A.exit']);
    expect(m.busy).toBe(false);
  });

  it('cancel() reports whether a state was active', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('t', (c) => new (p.toolClass('t'))(c));
    expect(m.cancel()).toBe(false);
    m.activate('t');
    expect(m.cancel()).toBe(false);
    m.pointer(board('down'));
    expect(m.cancel()).toBe(true);
    expect(m.busy).toBe(false);
  });

  it('sends a double click after the second release when the pointer stayed put', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('t', (c) => new (p.toolClass('t'))(c));
    m.activate('t');
    p.log.length = 0;
    m.pointer(board('down', { clickCount: 2 }));
    m.pointer(board('up', { clickCount: 2, travel: 2 }));
    expect(p.log).toContain('t.dblclick');
    p.log.length = 0;
    m.pointer(board('down', { clickCount: 2 }));
    m.pointer(board('up', { clickCount: 2, travel: 50 }));
    expect(p.log).not.toContain('t.dblclick');
    m.pointer(board('down', { clickCount: 1 }));
    m.pointer(board('up', { clickCount: 1 }));
    expect(p.log).not.toContain('t.dblclick');
    m.pointer(board('down', { clickCount: 2, button: 2 }));
    m.pointer(board('up', { clickCount: 2, button: 2 }));
    expect(p.log).not.toContain('t.dblclick');
  });

  it('reports a throwing handler and returns the tool to idle so input keeps working', () => {
    const errors: [unknown, ToolErrorSite, string][] = [];
    class Bad extends ToolState {
      override onPointerMove(): void {
        throw new Error('handler failed');
      }
    }
    class T extends Tool {
      readonly id = 'bad';
      constructor(ctx: ToolContext) {
        super(ctx);
        this.children = { bad: Bad };
      }
      override onPointerDown(): void {
        this.transition('bad');
      }
    }
    const { m } = manager({ onError: (e, s, id) => errors.push([e, s, id]) });
    m.register('bad', (c) => new T(c));
    m.activate('bad');
    m.pointer(board('down'));
    expect(m.busy).toBe(true);
    m.pointer(board('move'));
    expect(errors).toHaveLength(1);
    expect(errors[0]?.[1]).toBe('pointer');
    expect(errors[0]?.[2]).toBe('bad');
    expect(m.busy).toBe(false);
    m.pointer(board('down'));
    expect(m.busy).toBe(true);
  });

  it('draws the tool overlay, then the state overlay, and reports an overlay that throws', () => {
    const log: string[] = [];
    class S extends ToolState {
      override drawOverlay(): void {
        log.push('state');
      }
    }
    class T extends Tool {
      readonly id = 't';
      constructor(ctx: ToolContext) {
        super(ctx);
        this.children = { s: S };
      }
      override drawOverlay(): void {
        log.push('tool');
      }
    }
    const errors: ToolErrorSite[] = [];
    const { m } = manager({ onError: (_e, site) => errors.push(site) });
    m.register('t', (c) => new T(c));
    m.activate('t');
    const dc = {} as never;
    m.drawOverlay(dc);
    expect(log).toEqual(['tool']);
    (m.active as T).transition('s');
    log.length = 0;
    m.drawOverlay(dc);
    expect(log).toEqual(['tool', 'state']);
    class Throws extends Tool {
      readonly id = 'throws';
      override drawOverlay(): void {
        throw new Error('overlay');
      }
    }
    m.register('throws', (c) => new Throws(c));
    m.activate('throws');
    m.drawOverlay(dc);
    expect(errors).toEqual(['overlay']);
  });

  it('exposes the cursor of the current state', () => {
    class S extends ToolState {
      constructor(ctx: ToolContext) {
        super(ctx);
        this.cursor = 'grabbing';
      }
    }
    class T extends Tool {
      readonly id = 't';
      constructor(ctx: ToolContext) {
        super(ctx);
        this.children = { s: S };
        this.cursor = 'grab';
      }
    }
    const { m } = manager();
    expect(m.cursor).toBe('default');
    m.register('t', (c) => new T(c));
    m.activate('t');
    expect(m.cursor).toBe('grab');
    (m.active as T).transition('s');
    expect(m.cursor).toBe('grabbing');
  });

  it('dispose cancels and leaves the active tool', () => {
    const p = new Probe();
    const { m } = manager();
    m.register('t', (c) => new (p.toolClass('t'))(c));
    m.activate('t');
    m.pointer(board('down'));
    p.log.length = 0;
    m.dispose();
    expect(p.log).toEqual(['t.A.cancel', 't.A.exit', 't.exit']);
    expect(m.active).toBeNull();
  });

  it('delivers key presses to the current state', () => {
    const onKeyDown = vi.fn();
    class T extends Tool {
      readonly id = 't';
      override onKeyDown = onKeyDown;
    }
    const { m } = manager();
    m.register('t', (c) => new T(c));
    m.activate('t');
    const e = { type: 'down', key: 'q', code: 'KeyQ', repeat: false } as never;
    m.keyDown(e);
    expect(onKeyDown).toHaveBeenCalledWith(e);
  });
});

describe('ToolManager: the eraser end of a pen', () => {
  function setup(eraserOverride = true) {
    const p = new Probe();
    const { m } = manager();
    m.register('pen', (c) => new (p.toolClass('pen', { eraserOverride }))(c));
    m.register('eraser', (c) => new (p.toolClass('eraser'))(c));
    m.activate('pen');
    p.log.length = 0;
    return { p, m };
  }

  it('switches to the eraser for that stroke only, then back', () => {
    const { p, m } = setup();
    m.pointer(board('down', { pointerType: 'pen', eraser: true }));
    expect(m.activeId).toBe('eraser');
    expect(m.baseId).toBe('pen');
    m.pointer(board('move', { pointerType: 'pen', eraser: true }));
    m.pointer(board('up', { pointerType: 'pen', eraser: true }));
    expect(m.activeId).toBe('pen');
    expect(p.log.filter((l) => l.startsWith('pen.'))).toEqual([]);
    m.pointer(board('down', { pointerType: 'pen' }));
    expect(m.activeId).toBe('pen');
  });

  it('does not switch a tool that has not asked for it, or when there is no eraser', () => {
    const noOverride = setup(false);
    noOverride.m.pointer(board('down', { pointerType: 'pen', eraser: true }));
    expect(noOverride.m.activeId).toBe('pen');

    const p = new Probe();
    const { m } = manager();
    m.register('pen', (c) => new (p.toolClass('pen', { eraserOverride: true }))(c));
    m.activate('pen');
    m.pointer(board('down', { pointerType: 'pen', eraser: true }));
    expect(m.activeId).toBe('pen');
  });

  it('Esc ends the override', () => {
    const { m } = setup();
    m.pointer(board('down', { pointerType: 'pen', eraser: true }));
    expect(m.cancel()).toBe(true);
    expect(m.activeId).toBe('pen');
  });

  it('choosing a tool during an override drops the override', () => {
    const { m } = setup();
    m.register('hand', (c) => new (new Probe().toolClass('hand'))(c));
    m.pointer(board('down', { pointerType: 'pen', eraser: true }));
    m.activate('hand');
    expect(m.activeId).toBe('hand');
    expect(m.baseId).toBe('hand');
  });
});

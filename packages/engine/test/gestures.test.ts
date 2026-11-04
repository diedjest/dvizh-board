import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Camera } from '@dvizh/render';
import {
  GestureRecognizer,
  MAX_WHEEL_ZOOM_DELTA,
  NO_MODIFIERS,
  type BoardKeyEvent,
  type BoardWheelEvent,
  type Modifiers,
} from '../src/index';
import { board } from './synthetic';

/** A gesture recognizer driving a real `Camera`, with calls recorded. */
function rig(start = new Camera()) {
  const state = { camera: start, takeovers: 0 };
  const gestures = new GestureRecognizer(
    {
      panBy: (dx, dy) => {
        state.camera = state.camera.panBy(dx, dy);
      },
      zoomAbout: (anchor, factor) => {
        state.camera = state.camera.zoomAbout(anchor, factor);
      },
    },
    {
      onTakeover: () => {
        state.takeovers += 1;
      },
    },
  );
  return { state, gestures };
}

const mods = (over: Partial<Modifiers> = {}): Modifiers => ({ ...NO_MODIFIERS, ...over });

function wheelEvent(init: Partial<BoardWheelEvent> = {}): BoardWheelEvent {
  return {
    screen: { x: 100, y: 100 },
    world: { x: 100, y: 100 },
    dx: 0,
    dy: 0,
    modifiers: NO_MODIFIERS,
    ...init,
  };
}

function keyEvent(type: 'down' | 'up', k: string, modifiers = NO_MODIFIERS): BoardKeyEvent {
  return {
    type,
    key: k,
    code: k === ' ' ? 'Space' : `Key${k.toUpperCase()}`,
    repeat: false,
    modifiers,
  };
}

describe('GestureRecognizer: wheel', () => {
  it('pans: wheel down moves the camera down the page', () => {
    const { state, gestures } = rig(new Camera({ zoom: 2 }));
    gestures.wheel(wheelEvent({ dy: 100 }));
    // 100 px of wheel is 100 screen px, which is 50 world units at zoom 2.
    expect(state.camera.y).toBe(50);
    expect(state.camera.x).toBe(0);
    gestures.wheel(wheelEvent({ dx: -40 }));
    expect(state.camera.x).toBe(-20);
  });

  it('Shift turns a vertical wheel into a horizontal pan, but leaves a horizontal one alone', () => {
    const { state, gestures } = rig();
    gestures.wheel(wheelEvent({ dy: 30, modifiers: mods({ shift: true }) }));
    expect(state.camera.x).toBe(30);
    expect(state.camera.y).toBe(0);
    gestures.wheel(wheelEvent({ dx: 10, dy: 5, modifiers: mods({ shift: true }) }));
    expect(state.camera.x).toBe(40);
    expect(state.camera.y).toBe(5);
  });

  it('Ctrl+wheel zooms about the cursor: scrolling up zooms in, down zooms out', () => {
    const { state, gestures } = rig();
    gestures.wheel(wheelEvent({ dy: -100, modifiers: mods({ ctrl: true }) }));
    expect(state.camera.zoom).toBeGreaterThan(1);
    const after = state.camera.zoom;
    gestures.wheel(wheelEvent({ dy: 100, modifiers: mods({ ctrl: true }) }));
    expect(state.camera.zoom).toBeLessThan(after);
    expect(state.camera.zoom).toBeCloseTo(1, 12);
  });

  it('a zero wheel changes nothing, and a huge flick is capped', () => {
    const { state, gestures } = rig();
    const before = state.camera;
    gestures.wheel(wheelEvent());
    gestures.wheel(wheelEvent({ modifiers: mods({ ctrl: true }) }));
    expect(state.camera).toBe(before);
    gestures.wheel(wheelEvent({ dy: -1e9, modifiers: mods({ ctrl: true }) }));
    expect(state.camera.zoom).toBeCloseTo(Math.exp(MAX_WHEEL_ZOOM_DELTA * 0.002), 9);
  });

  it('Cmd+wheel zooms too', () => {
    const { state, gestures } = rig();
    gestures.wheel(wheelEvent({ dy: -100, modifiers: mods({ meta: true }) }));
    expect(state.camera.zoom).toBeGreaterThan(1);
  });

  it('keeps the world point under the cursor fixed (property)', () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
          y: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
          zoom: fc.double({ min: 0.05, max: 40, noNaN: true }),
        }),
        fc.record({
          x: fc.double({ min: 0, max: 2000, noNaN: true }),
          y: fc.double({ min: 0, max: 2000, noNaN: true }),
        }),
        fc.double({ min: -400, max: 400, noNaN: true }),
        (cam, cursor, dy) => {
          const { state, gestures } = rig(new Camera(cam));
          const before = state.camera.screenToWorld(cursor);
          gestures.wheel(wheelEvent({ screen: cursor, dy, modifiers: mods({ ctrl: true }) }));
          const after = state.camera.screenToWorld(cursor);
          const scale = Math.max(1, Math.abs(before.x), Math.abs(before.y));
          expect(Math.abs(after.x - before.x)).toBeLessThan(1e-9 * scale);
          expect(Math.abs(after.y - before.y)).toBeLessThan(1e-9 * scale);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('GestureRecognizer: Space-drag and middle-drag', () => {
  it('Space-drag pans and consumes the whole press, then lets tools have the next one', () => {
    const { state, gestures } = rig();
    expect(gestures.key(keyEvent('down', ' '))).toBe(true);
    expect(gestures.spaceHeld).toBe(true);
    expect(gestures.pointer(board('down', { x: 10, y: 10 }))).toBe('consume');
    expect(gestures.dragging).toBe(true);
    expect(gestures.pointer(board('move', { x: 30, y: 25 }))).toBe('consume');
    expect(state.camera.x).toBe(-20);
    expect(state.camera.y).toBe(-15);
    // Space released mid-drag: the drag carries on until the pointer lifts.
    gestures.key(keyEvent('up', ' '));
    expect(gestures.pointer(board('move', { x: 40, y: 25 }))).toBe('consume');
    expect(state.camera.x).toBe(-30);
    expect(gestures.pointer(board('up', { x: 40, y: 25 }))).toBe('consume');
    expect(gestures.dragging).toBe(false);
    expect(gestures.pointer(board('down', { x: 0, y: 0 }))).toBe('pass');
  });

  it('without Space a left press passes to the tool', () => {
    const { gestures } = rig();
    expect(gestures.pointer(board('down'))).toBe('pass');
    expect(gestures.pointer(board('move', { x: 5, y: 5 }))).toBe('pass');
    expect(gestures.pointer(board('up'))).toBe('pass');
  });

  it('middle-drag pans without Space, and a right press does not', () => {
    const { state, gestures } = rig();
    expect(gestures.pointer(board('down', { button: 1, x: 0, y: 0 }))).toBe('consume');
    gestures.pointer(board('move', { x: 7, y: 9, buttons: 4 }));
    expect(state.camera.x).toBe(-7);
    expect(state.camera.y).toBe(-9);
    gestures.pointer(board('up', { button: 1, x: 7, y: 9 }));
    expect(gestures.pointer(board('down', { button: 2 }))).toBe('pass');
  });

  it('Space with Ctrl/Alt/Meta is a shortcut, not a pan key', () => {
    const { gestures } = rig();
    expect(gestures.key(keyEvent('down', ' ', mods({ ctrl: true })))).toBe(false);
    expect(gestures.spaceHeld).toBe(false);
  });

  it('blur forgets a held Space whose release will never arrive', () => {
    const { gestures } = rig();
    gestures.key(keyEvent('down', ' '));
    gestures.blur();
    expect(gestures.spaceHeld).toBe(false);
    expect(gestures.pointer(board('down'))).toBe('pass');
  });

  it('cancel stops a drag and swallows the rest of that press', () => {
    const { state, gestures } = rig();
    gestures.key(keyEvent('down', ' '));
    gestures.pointer(board('down', { x: 0, y: 0 }));
    expect(gestures.cancel()).toBe(true);
    expect(gestures.dragging).toBe(false);
    const camera = state.camera;
    expect(gestures.pointer(board('move', { x: 50, y: 50 }))).toBe('consume');
    expect(state.camera).toBe(camera);
    expect(gestures.pointer(board('up', { x: 50, y: 50 }))).toBe('consume');
    expect(gestures.cancel()).toBe(false);
    gestures.key(keyEvent('up', ' '));
    expect(gestures.pointer(board('down'))).toBe('pass');
  });
});

const finger = (type: 'down' | 'move' | 'up' | 'cancel', id: number, x: number, y: number) =>
  board(type, { pointerType: 'touch', pointerId: id, x, y, isPrimary: id === 1 });

describe('GestureRecognizer: two-finger pan and zoom', () => {
  it('a single finger belongs to the tool', () => {
    const { state, gestures } = rig();
    expect(gestures.pointer(finger('down', 1, 100, 100))).toBe('pass');
    expect(gestures.pointer(finger('move', 1, 120, 100))).toBe('pass');
    expect(gestures.pointer(finger('up', 1, 120, 100))).toBe('pass');
    expect(state.takeovers).toBe(0);
    expect(state.camera).toEqual(new Camera());
  });

  it('the second finger takes over from the tool and the pair pans together', () => {
    const { state, gestures } = rig();
    gestures.pointer(finger('down', 1, 100, 100));
    expect(gestures.pointer(finger('down', 2, 200, 100))).toBe('consume');
    expect(state.takeovers).toBe(1);
    expect(gestures.active).toBe(true);
    // Both fingers move 30 px right and 10 px down: a pure pan, no zoom.
    gestures.pointer(finger('move', 1, 130, 110));
    gestures.pointer(finger('move', 2, 230, 110));
    expect(state.camera.zoom).toBeCloseTo(1, 12);
    expect(state.camera.x).toBeCloseTo(-30, 9);
    expect(state.camera.y).toBeCloseTo(-10, 9);
  });

  it('spreading the fingers zooms about their midpoint', () => {
    const { state, gestures } = rig();
    gestures.pointer(finger('down', 1, 100, 100));
    gestures.pointer(finger('down', 2, 200, 100));
    const mid = { x: 150, y: 100 };
    const worldAtMid = state.camera.screenToWorld(mid);
    // Move finger 2 only: spread by 100 px (distance 100 -> 200) and the midpoint shifts 50 px.
    gestures.pointer(finger('move', 2, 300, 100));
    expect(state.camera.zoom).toBeGreaterThan(1.5);
    // The world point that was under the old midpoint is under the new midpoint (200, 100).
    const now = state.camera.worldToScreen(worldAtMid);
    expect(now.x).toBeCloseTo(200, 6);
    expect(now.y).toBeCloseTo(100, 6);
  });

  it('pinching in zooms out, and the zoom stays within the camera limits', () => {
    const { state, gestures } = rig();
    gestures.pointer(finger('down', 1, 0, 0));
    gestures.pointer(finger('down', 2, 400, 0));
    gestures.pointer(finger('move', 2, 100, 0));
    expect(state.camera.zoom).toBeLessThan(0.5);
    for (let i = 0; i < 40; i += 1) {
      gestures.pointer(finger('move', 2, 1, 0));
      gestures.pointer(finger('move', 2, 400, 0));
    }
    expect(state.camera.zoom).toBeLessThanOrEqual(64);
    expect(state.camera.zoom).toBeGreaterThanOrEqual(0.02);
  });

  it('after the pinch, the finger that is left cannot start a tool stroke', () => {
    const { state, gestures } = rig();
    gestures.pointer(finger('down', 1, 100, 100));
    gestures.pointer(finger('down', 2, 200, 100));
    expect(gestures.pointer(finger('up', 2, 200, 100))).toBe('consume');
    expect(gestures.active).toBe(false);
    const camera = state.camera;
    expect(gestures.pointer(finger('move', 1, 150, 150))).toBe('consume');
    expect(state.camera).toBe(camera);
    expect(gestures.pointer(finger('up', 1, 150, 150))).toBe('consume');
    // Everything is up again: a new finger belongs to the tool.
    expect(gestures.pointer(finger('down', 3, 10, 10))).toBe('pass');
  });

  it('a third finger is consumed and the pair that remains keeps pinching', () => {
    const { state, gestures } = rig();
    gestures.pointer(finger('down', 1, 100, 100));
    gestures.pointer(finger('down', 2, 200, 100));
    expect(gestures.pointer(finger('down', 3, 300, 300))).toBe('consume');
    gestures.pointer(finger('up', 1, 100, 100));
    expect(gestures.active).toBe(true);
    const before = state.camera;
    gestures.pointer(finger('move', 2, 220, 100));
    gestures.pointer(finger('move', 3, 320, 300));
    expect(state.camera).not.toBe(before);
  });

  it('two fingers on the same spot do not blow up the zoom', () => {
    const { state, gestures } = rig();
    gestures.pointer(finger('down', 1, 100, 100));
    gestures.pointer(finger('down', 2, 100, 100));
    gestures.pointer(finger('move', 2, 100, 100));
    gestures.pointer(finger('move', 1, 90, 100));
    expect(Number.isFinite(state.camera.zoom)).toBe(true);
    gestures.pointer(finger('move', 2, 110, 100));
    expect(Number.isFinite(state.camera.zoom)).toBe(true);
  });

  it('cancel ends the pinch and swallows both fingers until they lift', () => {
    const { state, gestures } = rig();
    gestures.pointer(finger('down', 1, 100, 100));
    gestures.pointer(finger('down', 2, 200, 100));
    expect(gestures.cancel()).toBe(true);
    const camera = state.camera;
    expect(gestures.pointer(finger('move', 1, 150, 100))).toBe('consume');
    expect(state.camera).toBe(camera);
    gestures.pointer(finger('up', 1, 150, 100));
    gestures.pointer(finger('up', 2, 200, 100));
    expect(gestures.pointer(finger('down', 5, 0, 0))).toBe('pass');
  });

  it('after a pinch, the world point under the fingers midpoint is the same before and after each step (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            f: fc.constantFrom(1, 2),
            x: fc.integer({ min: 0, max: 1000 }),
            y: fc.integer({ min: 0, max: 800 }),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        (moves) => {
          const { state, gestures } = rig();
          const pos = new Map<number, { x: number; y: number }>([
            [1, { x: 300, y: 300 }],
            [2, { x: 500, y: 300 }],
          ]);
          gestures.pointer(finger('down', 1, 300, 300));
          gestures.pointer(finger('down', 2, 500, 300));
          for (const move of moves) {
            const a = pos.get(1)!;
            const b = pos.get(2)!;
            const oldMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            const worldBefore = state.camera.screenToWorld(oldMid);
            pos.set(move.f, { x: move.x, y: move.y });
            gestures.pointer(finger('move', move.f, move.x, move.y));
            const na = pos.get(1)!;
            const nb = pos.get(2)!;
            const newMid = { x: (na.x + nb.x) / 2, y: (na.y + nb.y) / 2 };
            const back = state.camera.worldToScreen(worldBefore);
            expect(Math.abs(back.x - newMid.x)).toBeLessThan(1e-6);
            expect(Math.abs(back.y - newMid.y)).toBeLessThan(1e-6);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('GestureRecognizer: mouse and pen are unaffected by touch state', () => {
  it('passes pen events while no gesture is active, and lets a mouse press through during a pinch', () => {
    const { gestures } = rig();
    expect(gestures.pointer(board('down', { pointerType: 'pen', pointerId: 4 }))).toBe('pass');
    gestures.pointer(board('up', { pointerType: 'pen', pointerId: 4 }));
    gestures.pointer(finger('down', 1, 0, 0));
    gestures.pointer(finger('down', 2, 100, 0));
    expect(gestures.pointer(board('down', { pointerId: 9 }))).toBe('pass');
  });
});

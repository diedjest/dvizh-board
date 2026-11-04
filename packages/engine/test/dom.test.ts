import { describe, expect, it, vi } from 'vitest';
import {
  CommandRegistry,
  EventNormalizer,
  GestureRecognizer,
  InputPipeline,
  PalmRejector,
  SessionStore,
  ToolManager,
  attachInput,
  hostOrigin,
  isEditableElement,
  type BoardPointerEvent,
  type InputHost,
  type ToolContext,
} from '../src/index';

/** A host that is an `EventTarget` with the few extra members `attachInput` uses. */
class FakeHost extends EventTarget {
  readonly style = { touchAction: '', cursor: '', outline: 'auto', userSelect: '' };
  tabIndex = -1;
  readonly captured: number[] = [];
  focused = 0;
  readonly listenerOptions = new Map<string, unknown>();

  getBoundingClientRect(): { left: number; top: number } {
    return { left: 10, top: 20 };
  }
  setPointerCapture(id: number): void {
    this.captured.push(id);
  }
  focus(): void {
    this.focused += 1;
  }
  override addEventListener(type: string, listener: never, options?: unknown): void {
    this.listenerOptions.set(type, options);
    super.addEventListener(type, listener, options as AddEventListenerOptions);
  }
}

/** Sets fields on an Event, including the ones (`target`, `timeStamp`) that only have a getter. */
function withFields<E extends Event>(event: E, fields: Record<string, unknown>): E {
  for (const [name, value] of Object.entries(fields)) {
    Object.defineProperty(event, name, { value, configurable: true, writable: true });
  }
  return event;
}

function pointerEvent(type: string, over: Record<string, unknown> = {}): Event {
  return withFields(new Event(type, { cancelable: true }), {
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    clientX: 110,
    clientY: 220,
    button: 0,
    buttons: 1,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...over,
  });
}

function keyEvent(type: string, k: string, over: Record<string, unknown> = {}): Event {
  return withFields(new Event(type, { cancelable: true }), {
    key: k,
    code: `Key${k.toUpperCase()}`,
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    target: null,
    ...over,
  });
}

function rig(host = new FakeHost()) {
  const session = new SessionStore();
  const received: BoardPointerEvent[] = [];
  const ctx = { overlay: { invalidate: () => undefined }, session } as unknown as ToolContext;
  const tools = new ToolManager({ context: ctx, session });
  const camera = { x: 0, y: 0, panned: 0, zoomed: 0 };
  const gestures = new GestureRecognizer({
    panBy: () => {
      camera.panned += 1;
    },
    zoomAbout: () => {
      camera.zoomed += 1;
    },
  });
  const commands = new CommandRegistry({
    engine: {} as never,
    snapshot: () => ({}) as never,
  });
  const ran = vi.fn();
  commands.register({ id: 'tool.hand', labelKey: 'x', run: ran });
  const pipeline = new InputPipeline({
    normalizer: new EventNormalizer({
      origin: () => hostOrigin(host),
      toWorld: (p) => p,
    }),
    palm: new PalmRejector(),
    gestures,
    tools,
    commands,
  });
  // Observe what reaches the tool layer.
  const original = tools.pointer.bind(tools);
  tools.pointer = (e) => {
    received.push(e);
    original(e);
  };
  const detach = attachInput(host as unknown as InputHost, pipeline);
  return { host, pipeline, received, camera, ran, detach };
}

describe('attachInput', () => {
  it('sets touch-action and restores every style it touched when detached', () => {
    const host = new FakeHost();
    host.style.cursor = 'crosshair';
    host.style.outline = '2px solid red';
    host.style.touchAction = 'auto';
    const { detach } = rig(host);
    expect(host.style.touchAction).toBe('none');
    expect(host.style.userSelect).toBe('none');
    expect(host.style.outline).toBe('none');
    expect(host.tabIndex).toBe(0);
    detach();
    expect(host.style.touchAction).toBe('auto');
    expect(host.style.outline).toBe('2px solid red');
    expect(host.style.cursor).toBe('crosshair');
    expect(host.tabIndex).toBe(-1);
  });

  it('turns pointer events into host-relative events, takes capture, and focuses the host', () => {
    const { host, received } = rig();
    host.dispatchEvent(pointerEvent('pointerdown', { pointerId: 4 }));
    expect(host.captured).toEqual([4]);
    expect(host.focused).toBe(1);
    expect(received[0]?.screen).toEqual({ x: 100, y: 200 });
    expect(received[0]?.type).toBe('down');
    host.dispatchEvent(pointerEvent('pointermove', { pointerId: 4, clientX: 120, clientY: 230 }));
    host.dispatchEvent(pointerEvent('pointerup', { pointerId: 4, buttons: 0 }));
    expect(received.map((e) => e.type)).toEqual(['down', 'move', 'up']);
  });

  it('does not steal focus for a touch', () => {
    const { host } = rig();
    host.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'touch' }));
    expect(host.focused).toBe(0);
  });

  it('survives a pointer that cannot be captured', () => {
    const { host, received } = rig();
    host.setPointerCapture = () => {
      throw new DOMException('gone', 'InvalidStateError');
    };
    host.dispatchEvent(pointerEvent('pointerdown'));
    expect(received).toHaveLength(1);
  });

  it('offers coalesced and predicted events only when the browser has them', () => {
    const { host, received } = rig();
    host.dispatchEvent(pointerEvent('pointerdown'));
    const sample = (x: number) => ({
      clientX: x,
      clientY: 220,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      timeStamp: x,
    });
    host.dispatchEvent(pointerEvent('pointermove', { clientX: 130 }));
    host.dispatchEvent(
      pointerEvent('pointermove', {
        clientX: 130,
        getCoalescedEvents: () => [sample(110), sample(120), sample(130)],
        getPredictedEvents: () => [sample(140)],
      }),
    );
    expect(received[1]?.samples).toHaveLength(1);
    expect(received[1]?.predicted).toEqual([]);
    expect(received[2]?.samples.map((s) => s.screen.x)).toEqual([100, 110, 120]);
    expect(received[2]?.predicted).toHaveLength(1);
  });

  it('treats pointerleave as the pen leaving, which ends palm rejection', () => {
    const { host, received } = rig();
    host.dispatchEvent(
      pointerEvent('pointermove', { pointerId: 1, pointerType: 'pen', buttons: 0, timeStamp: 1 }),
    );
    host.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 2, pointerType: 'touch', timeStamp: 2 }),
    );
    expect(received.filter((e) => e.pointerType === 'touch')).toHaveLength(0);
    host.dispatchEvent(
      pointerEvent('pointerleave', { pointerId: 1, pointerType: 'pen', timeStamp: 3 }),
    );
    host.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 2, pointerType: 'touch', timeStamp: 4 }),
    );
    host.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 3, pointerType: 'touch', timeStamp: 5 }),
    );
    expect(received.filter((e) => e.pointerType === 'touch')).toHaveLength(1);
  });

  it('stops the page from scrolling on the wheel, and registers the listener as non-passive', () => {
    const { host, camera } = rig();
    const event = withFields(new Event('wheel', { cancelable: true }), {
      clientX: 50,
      clientY: 60,
      deltaX: 0,
      deltaY: 30,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
    });
    host.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(camera.panned).toBe(1);
    expect(host.listenerOptions.get('wheel')).toEqual({ passive: false });
  });

  it('prevents the context menu a pen button would open', () => {
    const { host } = rig();
    const event = new Event('contextmenu', { cancelable: true });
    host.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('prevents the browser default only for keys it handled', () => {
    const { host, ran } = rig();
    const handled = keyEvent('keydown', 'h');
    host.dispatchEvent(handled);
    expect(handled.defaultPrevented).toBe(true);
    expect(ran).toHaveBeenCalledTimes(1);
    const unhandled = keyEvent('keydown', 'q');
    host.dispatchEvent(unhandled);
    expect(unhandled.defaultPrevented).toBe(false);
    const space = keyEvent('keydown', ' ', { code: 'Space' });
    host.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(true);
  });

  it('passes the DOM event code through, so a Russian layout reaches the shortcut (K-M05a-1)', () => {
    const { host, ran } = rig();
    // `rig` binds H; on a Russian layout the physical H key types `р` with code KeyH.
    const russian = keyEvent('keydown', 'р', { code: 'KeyH' });
    host.dispatchEvent(russian);
    expect(russian.defaultPrevented).toBe(true);
    expect(ran).toHaveBeenCalledTimes(1);
    // A Cyrillic letter on a key with no shortcut is not handled.
    const other = keyEvent('keydown', 'й', { code: 'KeyQ' });
    host.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it('leaves keys typed into a text field alone', () => {
    const { host, ran } = rig();
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'MATH-FIELD']) {
      const event = keyEvent('keydown', 'h', { target: { tagName } });
      host.dispatchEvent(event);
      expect(event.defaultPrevented, tagName).toBe(false);
    }
    host.dispatchEvent(
      keyEvent('keydown', 'h', { target: { tagName: 'DIV', isContentEditable: true } }),
    );
    host.dispatchEvent(keyEvent('keydown', ' ', { target: { tagName: 'INPUT' } }));
    expect(ran).not.toHaveBeenCalled();
    expect(isEditableElement(null)).toBe(false);
    expect(isEditableElement({ tagName: 'CANVAS' })).toBe(false);
  });

  it('stops listening when detached', () => {
    const { host, received, detach } = rig();
    detach();
    host.dispatchEvent(pointerEvent('pointerdown'));
    expect(received).toHaveLength(0);
  });
});

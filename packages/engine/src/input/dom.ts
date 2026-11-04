/**
 * `attachInput`: the DOM side of the input pipeline (ARCHITECTURE.md section 11.1).
 *
 * It listens on the canvas host, turns DOM events into the `Raw*` shapes, and calls the pipeline.
 * It sets `touch-action: none` and takes pointer capture, so a drag that leaves the host still
 * ends on it. It is written against the small `InputHost` interface rather than `HTMLElement`, so
 * it is tested with a fake host in Node.
 */
import type { Vec2 } from '@dvizh/geom2d';
import type { InputPipeline } from './pipeline';
import type { RawKeyEvent, RawPointerEvent, RawPointerType, RawWheelEvent } from './types';

/** The part of a DOM element `attachInput` uses. An `HTMLElement` satisfies it. */
export interface InputHost {
  addEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
  getBoundingClientRect(): { readonly left: number; readonly top: number };
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  focus?(options?: { preventScroll?: boolean }): void;
  tabIndex?: number;
  readonly style: { touchAction: string; cursor: string; outline: string; userSelect: string };
}

export interface AttachInputOptions {
  /** Keyboard events whose target is a text field belong to the field. Default checks the DOM. */
  readonly isEditableTarget?: (target: unknown) => boolean;
}

interface DomPointerLike {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly buttons: number;
  readonly pressure: number;
  readonly tiltX: number;
  readonly tiltY: number;
  readonly timeStamp: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  getCoalescedEvents?(): readonly DomPointerLike[];
  getPredictedEvents?(): readonly DomPointerLike[];
  preventDefault(): void;
}

interface DomWheelLike extends RawWheelEvent {
  preventDefault(): void;
}

interface DomKeyLike {
  readonly key: string;
  readonly code: string;
  readonly repeat: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly target: unknown;
  preventDefault(): void;
}

/** True for an input, textarea, select, contenteditable element or a MathLive field. */
export function isEditableElement(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const element = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
  };
  if (element.isContentEditable === true) return true;
  const tag = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
  return tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'math-field';
}

function toRaw(e: DomPointerLike, type: RawPointerType): RawPointerEvent {
  return {
    type,
    pointerId: e.pointerId,
    pointerType: e.pointerType,
    isPrimary: e.isPrimary,
    clientX: e.clientX,
    clientY: e.clientY,
    button: e.button,
    buttons: e.buttons,
    pressure: e.pressure,
    tiltX: e.tiltX,
    tiltY: e.tiltY,
    timeStamp: e.timeStamp,
    shiftKey: e.shiftKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    metaKey: e.metaKey,
    // Feature detection: only offer the method when the browser has it.
    ...(typeof e.getCoalescedEvents === 'function'
      ? { getCoalescedEvents: () => e.getCoalescedEvents!() }
      : {}),
    ...(typeof e.getPredictedEvents === 'function'
      ? { getPredictedEvents: () => e.getPredictedEvents!() }
      : {}),
  };
}

function toRawKey(e: DomKeyLike, type: 'down' | 'up'): RawKeyEvent {
  return {
    type,
    key: e.key,
    code: e.code,
    repeat: e.repeat,
    shiftKey: e.shiftKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    metaKey: e.metaKey,
  };
}

/** The host's top-left corner in client coordinates, as the normalizer's `origin`. */
export function hostOrigin(host: Pick<InputHost, 'getBoundingClientRect'>): Vec2 {
  const rect = host.getBoundingClientRect();
  return { x: rect.left, y: rect.top };
}

/**
 * Starts feeding `host`'s events to `pipeline`. Returns a function that stops and restores the
 * host's styles.
 */
export function attachInput(
  host: InputHost,
  pipeline: InputPipeline,
  options: AttachInputOptions = {},
): () => void {
  const isEditable = options.isEditableTarget ?? isEditableElement;
  const saved = {
    touchAction: host.style.touchAction,
    outline: host.style.outline,
    userSelect: host.style.userSelect,
    cursor: host.style.cursor,
    tabIndex: host.tabIndex,
  };
  host.style.touchAction = 'none';
  host.style.userSelect = 'none';
  host.style.outline = 'none';
  if (host.tabIndex !== undefined && host.tabIndex < 0) host.tabIndex = 0;

  const applyCursor = (): void => {
    const cursor = pipeline.cursor;
    if (host.style.cursor !== cursor) host.style.cursor = cursor;
  };

  type Listener = (event: never) => void;
  const listeners: [string, Listener, unknown][] = [];
  const on = <E>(type: string, handler: (event: E) => void, options?: unknown): void => {
    const listener = handler as unknown as Listener;
    listeners.push([type, listener, options]);
    host.addEventListener(type, listener, options);
  };

  const pointer = (type: RawPointerType) => (e: DomPointerLike) => {
    if (type === 'down') {
      try {
        host.setPointerCapture?.(e.pointerId);
      } catch {
        // Capture can fail for a pointer that already ended; the event is still valid.
      }
      if (e.pointerType !== 'touch') host.focus?.({ preventScroll: true });
    }
    pipeline.pointer(toRaw(e, type));
    applyCursor();
  };

  on('pointerdown', pointer('down'));
  on('pointermove', pointer('move'));
  on('pointerup', pointer('up'));
  on('pointercancel', pointer('cancel'));
  on('pointerleave', pointer('leave'));
  // The browser's own context menu would open under a pen's barrel button.
  on('contextmenu', (e: { preventDefault(): void }) => e.preventDefault());
  on(
    'wheel',
    (e: DomWheelLike) => {
      e.preventDefault();
      pipeline.wheel(e);
      applyCursor();
    },
    { passive: false },
  );
  on('keydown', (e: DomKeyLike) => {
    if (isEditable(e.target)) return;
    if (pipeline.keyDown(toRawKey(e, 'down'))) e.preventDefault();
    applyCursor();
  });
  on('keyup', (e: DomKeyLike) => {
    if (isEditable(e.target)) return;
    if (pipeline.keyUp(toRawKey(e, 'up'))) e.preventDefault();
    applyCursor();
  });
  on('blur', () => {
    pipeline.blur();
    applyCursor();
  });

  applyCursor();

  return () => {
    for (const [type, listener, listenerOptions] of listeners) {
      host.removeEventListener(type, listener, listenerOptions);
    }
    listeners.length = 0;
    host.style.touchAction = saved.touchAction;
    host.style.userSelect = saved.userSelect;
    host.style.outline = saved.outline;
    host.style.cursor = saved.cursor;
    if (saved.tabIndex !== undefined) host.tabIndex = saved.tabIndex;
  };
}

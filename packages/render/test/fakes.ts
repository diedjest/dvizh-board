/**
 * Minimal stand-ins for the DOM and Canvas 2D so the render package can be unit-tested in plain
 * Node. They record calls; pixel behaviour is covered by the Playwright tests in `e2e/`.
 */

import type { FrameHost } from '../src/index';

export interface Call {
  readonly name: string;
  readonly args: readonly unknown[];
}

export interface RecordingContext {
  readonly ctx: CanvasRenderingContext2D;
  readonly calls: Call[];
  readonly props: Record<string, unknown>;
  names(): string[];
}

/** A context whose every method records its call and whose properties read back what was set. */
export function createRecordingContext(canvas?: unknown): RecordingContext {
  const calls: Call[] = [];
  const props: Record<string, unknown> = {};
  const proxy = new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'symbol') return undefined;
        if (key === 'canvas') return canvas;
        if (key in props) return props[key];
        return (...args: unknown[]) => {
          calls.push({ name: key, args });
        };
      },
      set(_target, key, value) {
        if (typeof key === 'string') {
          props[key] = value;
          calls.push({ name: `set:${key}`, args: [value] });
        }
        return true;
      },
    },
  );
  return {
    ctx: proxy as unknown as CanvasRenderingContext2D,
    calls,
    props,
    names: () => calls.map((c) => c.name),
  };
}

export class FakeCanvas {
  readonly style = { cssText: '' };
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  readonly recording: RecordingContext;
  contextOptions: unknown;
  #width = 300;
  #height = 150;
  widthWrites = 0;
  heightWrites = 0;

  constructor() {
    this.recording = createRecordingContext(this);
  }

  get width(): number {
    return this.#width;
  }
  set width(value: number) {
    this.#width = value;
    this.widthWrites += 1;
  }
  get height(): number {
    return this.#height;
  }
  set height(value: number) {
    this.#height = value;
    this.heightWrites += 1;
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  getContext(_kind: string, options?: unknown): CanvasRenderingContext2D {
    this.contextOptions = options;
    return this.recording.ctx;
  }
}

export class FakeElement {
  readonly style: Record<string, string> = { cssText: '' };
  clientWidth = 0;
  clientHeight = 0;
  readonly dataset: Record<string, string> = {};
  readonly children: unknown[] = [];
  removed = false;
  readonly ownerDocument: FakeDocument;

  constructor(ownerDocument: FakeDocument) {
    this.ownerDocument = ownerDocument;
  }
  appendChild(child: unknown): unknown {
    this.children.push(child);
    return child;
  }
  remove(): void {
    this.removed = true;
  }
  getBoundingClientRect(): { width: number; height: number } {
    return { width: this.clientWidth, height: this.clientHeight };
  }
}

export class FakeMediaQuery {
  readonly listeners: (() => void)[] = [];
  constructor(readonly media: string) {}
  addEventListener(_type: string, listener: () => void): void {
    this.listeners.push(listener);
  }
  removeEventListener(_type: string, listener: () => void): void {
    const at = this.listeners.indexOf(listener);
    if (at >= 0) this.listeners.splice(at, 1);
  }
  /** Fires the registered listeners once, like `{ once: true }` does. */
  fire(): void {
    for (const listener of this.listeners.splice(0)) listener();
  }
}

export class FakeResizeObserver {
  static readonly all: FakeResizeObserver[] = [];
  disconnected = false;
  observed: { options?: { box?: string } }[] = [];
  constructor(readonly callback: (entries: unknown[]) => void) {
    FakeResizeObserver.all.push(this);
  }
  observe(_target: unknown, options?: { box?: string }): void {
    this.observed.push(options === undefined ? {} : { options });
  }
  disconnect(): void {
    this.disconnected = true;
  }
  /** Delivers one entry the way a browser does. */
  deliver(css: { w: number; h: number }, devicePx?: { w: number; h: number }): void {
    this.callback([
      {
        contentRect: { width: css.w, height: css.h },
        contentBoxSize: [{ inlineSize: css.w, blockSize: css.h }],
        devicePixelContentBoxSize:
          devicePx === undefined ? undefined : [{ inlineSize: devicePx.w, blockSize: devicePx.h }],
      },
    ]);
  }
}

export class FakeView {
  devicePixelRatio = 1;
  readonly queries: FakeMediaQuery[] = [];
  readonly ResizeObserver = FakeResizeObserver;
  position = 'relative';
  matchMedia(media: string): FakeMediaQuery {
    const query = new FakeMediaQuery(media);
    this.queries.push(query);
    return query;
  }
  getComputedStyle(): { position: string } {
    return { position: this.position };
  }
}

export class FakeDocument {
  readonly defaultView = new FakeView();
  readonly canvases: FakeCanvas[] = [];
  readonly elements: FakeElement[] = [];
  createElement(tag: string): unknown {
    if (tag === 'canvas') {
      const canvas = new FakeCanvas();
      this.canvases.push(canvas);
      return canvas;
    }
    const element = new FakeElement(this);
    this.elements.push(element);
    return element;
  }
}

export interface FakeEnvironment {
  readonly document: FakeDocument;
  readonly container: HTMLElement;
  readonly doc: Document;
}

export function createFakeEnvironment(): FakeEnvironment {
  const document = new FakeDocument();
  const container = new FakeElement(document);
  return {
    document,
    container: container as unknown as HTMLElement,
    doc: document as unknown as Document,
  };
}

/** A manual rAF: nothing runs until the test calls `flush`. */
export class ManualHost implements FrameHost {
  clock = 0;
  requests = 0;
  cancelled = 0;
  #next = 1;
  readonly #pending = new Map<number, (time: number) => void>();

  requestFrame(callback: (time: number) => void): number {
    this.requests += 1;
    const handle = this.#next++;
    this.#pending.set(handle, callback);
    return handle;
  }
  cancelFrame(handle: number): void {
    this.cancelled += 1;
    this.#pending.delete(handle);
  }
  now(): number {
    return this.clock;
  }
  get pending(): number {
    return this.#pending.size;
  }
  /** Runs the armed frame, if any. Returns whether one ran. */
  flush(): boolean {
    const first = this.#pending.entries().next();
    if (first.done === true) return false;
    const [handle, callback] = first.value;
    this.#pending.delete(handle);
    callback(this.clock);
    return true;
  }
}

/** A `Path2D` stand-in that accepts every path command and does nothing. */
export function createInertPath2D(): Path2D {
  const noop = (): void => undefined;
  return {
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    closePath: noop,
  } as unknown as Path2D;
}

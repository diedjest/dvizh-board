/**
 * `BoardEngine`: the facade the UI and the tests drive (ARCHITECTURE.md section 8.1).
 *
 * It composes the open board (document and persistence), the session store, the camera, the
 * renderer, the tool manager, the command registry and the input pipeline, and wires them to each
 * other. The UI calls `dispatch`, `mount` and `unmount`; it never touches the store.
 *
 * Construction is asynchronous (`BoardEngine.open`) because loading a board is: the document must
 * be read before any of these parts can exist. Parts that do not exist yet (graph, snap, cas, the
 * HUD) are null implementations; see `services.ts`. The item definitions and the scene index
 * (spatial index and hit testing) are real.
 */
import type { BoardId, Platform, BoardSession } from '@dvizh/platform';
import {
  SceneContent,
  SceneIndex,
  createItemDefs,
  resolvePageTheme,
  type ItemDefRegistry,
} from '@dvizh/render';
import {
  getTheme,
  type ItemId,
  type PageRecord,
  type SchemaRegistry,
  type Theme,
} from '@dvizh/schema';
import type { DocStore, PatchBatch } from '@dvizh/store';
import { OpenBoard, type OpenBoardOptions } from './board';
import { CameraController } from './camera/controller';
import { attachClipboard, type ClipboardDocument } from './clipboard/dom';
import { sharedClipboard, type InternalClipboard } from './clipboard/payload';
import { ClipboardService } from './clipboard/service';
import { registerBuiltinCommands } from './commands/builtin';
import { CommandRegistry } from './commands/registry';
import type { CommandEngine, CommandId, EngineSnapshot } from './commands/types';
import { DEFAULT_FEATURES, type EngineFeatures } from './features';
import { ImageStore, browserImageDecoder, type ImageDecoder } from './images/images';
import { InkSettingsStore } from './ink/settings';
import { GestureRecognizer } from './input/gestures';
import { attachInput, hostOrigin, type InputHost } from './input/dom';
import { EventNormalizer, WHEEL_PAGE_PX } from './input/normalizer';
import { PalmRejector } from './input/palm';
import { InputPipeline } from './input/pipeline';
import { flushOnLifecycle } from './persistence/lifecycle';
import { BoardRenderer } from './renderer';
import {
  nullServices,
  type CasProvider,
  type EngineServices,
  type HudHandle,
  type MathGraph,
  type SnapEngine,
} from './services';
import { describeSelection, sameSelectionInfo, type SelectionInfo } from './selection/info';
import { ShapeSettingsStore } from './shapes/settings';
import { SessionPersistence, type SessionPersistenceOptions } from './session/persist';
import { decodeSession, type PersistedSession } from './session/state';
import { SessionStore } from './session/store';
import { HandTool } from './tools/hand';
import { ToolManager } from './tools/manager';
import { LaserTool } from './tools/laser';
import { HighlighterTool, PenTool } from './tools/pen';
import { LassoTool, SELECTION_TOOL_IDS, SelectTool } from './tools/select';
import { SHAPE_TOOLS, ShapeTool } from './tools/shape';
import type { ToolContext } from './tools/tool';

declare global {
  interface Window {
    /** Set by `BoardEngine.mount` in dev builds, for end-to-end tests and debugging. */
    __dvizh?: BoardEngine;
  }
}

/** The registries a board is opened with (section 18). More arrive with items and node kinds. */
export interface Registries {
  readonly schema: SchemaRegistry;
  /** How each item type is bounded, hit, drawn and snapped. Default: the built-in definitions. */
  readonly items?: ItemDefRegistry;
}

export interface EngineDeps {
  readonly platform: Platform;
  readonly registries: Registries;
  readonly board: BoardSession;
}

export type EngineErrorSite = 'input' | 'tool' | 'command' | 'render' | 'session' | 'page';

export interface EngineOptions extends OpenBoardOptions {
  /** Dev build: `mount` sets `window.__dvizh`. The composition root passes `import.meta.env.DEV`. */
  readonly dev?: boolean;
  /**
   * Feature flags (see `features.ts`). Every flag is off unless the caller turns it on; the app
   * reads them from the preferences key `features`.
   */
  readonly features?: Partial<EngineFeatures>;
  /** Real services in place of the null ones. */
  readonly services?: Partial<EngineServices>;
  /** Tuning of the debounced session save. */
  readonly session?: Omit<SessionPersistenceOptions, 'save' | 'onError'>;
  /**
   * The clipboard cut, copy and paste go through. Default: the one shared by every engine in this
   * window, which is how a copy on one board pastes into another.
   */
  readonly clipboard?: InternalClipboard;
  /** Decodes image bytes for drawing and pasting. Default: the browser's `createImageBitmap`. */
  readonly imageDecoder?: ImageDecoder;
  /** Receives errors thrown by tools, commands, rendering and saves. Default: rethrow asynchronously. */
  readonly onError?: (error: unknown, site: EngineErrorSite) => void;
}

export class EngineDisposedError extends Error {
  constructor() {
    super('The board engine has been disposed');
    this.name = 'EngineDisposedError';
  }
}

function rethrowAsync(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

export class BoardEngine implements CommandEngine {
  readonly store: DocStore;
  readonly session: SessionStore;
  readonly graph: MathGraph;
  readonly commands: CommandRegistry;
  readonly tools: ToolManager;
  readonly camera: CameraController;
  readonly renderer: BoardRenderer;
  /** The pen's settings: width, dash, smoothing, mouse thinning. Not document state. */
  readonly ink: InkSettingsStore;
  /** The style new shapes are created with. Not document state. */
  readonly shapeSettings: ShapeSettingsStore;
  /** The flags this engine was opened with. */
  readonly features: EngineFeatures;
  readonly snap: SnapEngine;
  readonly cas: CasProvider;
  /** Spatial index and hit testing over the document's items, kept in step with the store. */
  readonly scene: SceneIndex;
  /** The item definitions in use. */
  readonly items: ItemDefRegistry;
  readonly hud: HudHandle;
  /** Pixels of the image items, decoded from the board's blobs on demand. */
  readonly images: ImageStore;
  /** Cut, copy, paste and duplicate. */
  readonly clipboard: ClipboardService;

  readonly platform: Platform;
  readonly registries: Registries;
  /** The open board: its view (title, pages, save status) and the page commands. */
  readonly board: OpenBoard;
  /** The input pipeline. The DOM feeds it through `mount`; tests feed it synthetic events. */
  readonly input: InputPipeline;
  readonly gestures: GestureRecognizer;

  readonly #dev: boolean;
  readonly #onError: (error: unknown, site: EngineErrorSite) => void;
  readonly #persistence: SessionPersistence;
  readonly #unbindLifecycle: () => void;
  readonly #unsubscribes: (() => void)[] = [];
  #unwatchPage: (() => void) | null = null;
  #unbindSessionLifecycle: (() => void) | null = null;
  #pageId: PageRecord['id'] | null;
  #host: HTMLElement | null = null;
  #detachInput: (() => void) | null = null;
  #detachClipboard: (() => void) | null = null;
  #selectionInfo: {
    selection: readonly ItemId[];
    version: number;
    readOnly: boolean;
    pageId: PageRecord['id'] | null;
    info: SelectionInfo;
  } | null = null;
  #docVersion = 0;
  #themeCache: { background: PageRecord['background']; theme: Theme } | null = null;
  #disposed = false;
  #disposing: Promise<void> | null = null;

  private constructor(
    deps: EngineDeps,
    board: OpenBoard,
    unbindLifecycle: () => void,
    options: EngineOptions,
  ) {
    this.platform = deps.platform;
    this.registries = deps.registries;
    this.board = board;
    this.store = board.store;
    this.#unbindLifecycle = unbindLifecycle;
    this.#dev = options.dev === true;
    this.#onError = options.onError ?? rethrowAsync;

    const services = { ...nullServices(), ...options.services };
    this.graph = services.graph;
    this.snap = services.snap;
    this.cas = services.cas;
    this.hud = services.hud;
    this.items = deps.registries.items ?? createItemDefs();
    // Built before anything else subscribes to the store, so the index is up to date whenever a
    // later listener asks it a question.
    this.scene = new SceneIndex({
      store: this.store,
      registry: this.items,
      onError: (error) => this.#onError(error, 'render'),
    });

    this.images = new ImageStore({
      load: (hash) => deps.board.getBlob(hash),
      decode: options.imageDecoder ?? browserImageDecoder,
      onReady: () => this.renderer.invalidateContent(),
      onError: (error) => this.#onError(error, 'render'),
    });

    // Session: restore what the last run saved, then follow the open board's page.
    this.session = new SessionStore();
    this.#restoreSession(decodeSession(board.savedSessionState));
    this.#pageId = board.view.currentPageId;
    this.session.setCurrentPage(this.#pageId);

    this.camera = new CameraController(this.session);
    this.camera.bindPage(this.#pageId);
    this.ink = new InkSettingsStore();
    this.shapeSettings = new ShapeSettingsStore();
    this.features = Object.freeze({ ...DEFAULT_FEATURES, ...options.features });

    this.commands = new CommandRegistry({
      engine: this,
      snapshot: () => this.snapshot(),
      onError: (error) => this.#onError(error, 'command'),
    });

    this.renderer = new BoardRenderer({
      camera: this.camera,
      drawOverlay: (dc) => this.tools.drawOverlay(dc),
      content: new SceneContent({
        scene: this.scene,
        registry: this.items,
        pageId: () => this.#pageId,
        theme: () => this.renderer.theme,
        smoothing: () => this.ink.getState().smoothing,
        images: this.images,
      }),
      onError: (error) => this.#onError(error, 'render'),
      lowLatencyCanvas: this.features.lowLatencyCanvas,
    });

    const context: ToolContext = {
      store: this.store,
      graph: this.graph,
      session: this.session,
      snap: this.snap,
      scene: this.scene,
      commands: this.commands,
      camera: this.camera,
      overlay: this.renderer.overlay,
      hud: this.hud,
      ink: {
        settings: this.ink,
        wet: this.renderer.wet,
        page: () => this.#pageId,
        readOnly: () => this.board.view.readOnly,
        theme: () => this.renderer.theme,
        now: () => globalThis.performance.now(),
      },
      shapes: {
        settings: this.shapeSettings,
        page: () => this.#pageId,
        readOnly: () => this.board.view.readOnly,
        draw: (item, dc) =>
          this.items.draw(item, dc, {
            theme: this.renderer.theme,
            smoothing: this.ink.getState().smoothing,
          }),
      },
      selection: {
        registry: this.items,
        page: () => this.#pageId,
        readOnly: () => this.board.view.readOnly,
        theme: () => this.renderer.theme,
      },
    };
    this.tools = new ToolManager({
      context,
      session: this.session,
      onError: (error) => this.#onError(error, 'tool'),
    });
    this.tools.register('select', (ctx) => new SelectTool(ctx));
    this.tools.register('lasso', (ctx) => new LassoTool(ctx));
    this.tools.register('hand', (ctx) => new HandTool(ctx));
    this.tools.register('pen', (ctx) => new PenTool(ctx));
    this.tools.register('highlighter', (ctx) => new HighlighterTool(ctx));
    this.tools.register('laser', (ctx) => new LaserTool(ctx));
    for (const spec of SHAPE_TOOLS) this.tools.register(spec.id, (ctx) => new ShapeTool(ctx, spec));
    const wanted = this.session.getState().activeTool;
    this.tools.activate(this.tools.has(wanted) ? wanted : 'select');

    this.clipboard = new ClipboardService({
      store: this.store,
      session: this.session,
      tools: this.tools,
      schema: deps.registries.schema,
      items: this.items,
      itemCtx: this.scene.ctx,
      clipboard: options.clipboard ?? sharedClipboard,
      blobs: {
        get: (hash) => deps.board.getBlob(hash),
        put: (h, m, d) => deps.board.putBlob(h, m, d),
      },
      images: this.images,
      decode: options.imageDecoder ?? browserImageDecoder,
      boardId: () => board.view.id,
      page: () => this.#pageId,
      readOnly: () => this.board.view.readOnly,
      view: () => {
        const { zoom } = this.camera.camera;
        const { width, height } = this.camera.viewport;
        return {
          center: this.camera.camera.screenToWorld(this.camera.center),
          width: width / zoom,
          height: height / zoom,
        };
      },
    });

    registerBuiltinCommands(this.commands);

    this.gestures = new GestureRecognizer(this.camera, {
      // A second finger ends whatever the first one started in the active tool.
      onTakeover: () => {
        this.tools.cancel();
      },
    });
    this.input = new InputPipeline({
      normalizer: new EventNormalizer({
        origin: () => (this.#host === null ? { x: 0, y: 0 } : hostOrigin(this.#host)),
        toWorld: (screen) => this.camera.camera.screenToWorld(screen),
        pageHeight: () =>
          this.camera.viewport.height > 0 ? this.camera.viewport.height : WHEEL_PAGE_PX,
      }),
      palm: new PalmRejector(),
      gestures: this.gestures,
      tools: this.tools,
      commands: this.commands,
      onError: (error) => this.#onError(error, 'input'),
    });

    this.#persistence = new SessionPersistence(this.session, {
      ...options.session,
      save: (bytes) => board.saveSessionState(bytes),
      onError: (error) => this.#onError(error, 'session'),
    });
    if (options.lifecycle !== undefined) {
      this.#unbindSessionLifecycle = flushOnLifecycle(this.#persistence, options.lifecycle);
    }

    this.renderer.setBackground(this.#pageBackground());
    this.#watchPage(this.#pageId);
    this.#unsubscribes.push(
      board.subscribe(() => this.#syncPage()),
      this.store.subscribe((batch) => this.#onBatch(batch)),
      this.store.subscribe(() => {
        this.#docVersion += 1;
      }),
      // The selection is shown by the selection tools only; leaving them clears it, so Delete
      // never acts on a selection nobody can see.
      this.session.subscribe((state, previous) => {
        if (state.activeTool === previous.activeTool) return;
        if (SELECTION_TOOL_IDS.has(state.activeTool) || state.selection.length === 0) return;
        this.session.setSelection([]);
      }),
      this.ink.subscribe((state, previous) => {
        // Smoothing shapes every stroke's outline, so everything drawn is redrawn.
        if (state.smoothing === previous.smoothing) return;
        this.renderer.invalidateContent();
        this.renderer.wet.invalidate();
      }),
    );
  }

  /**
   * Loads the board in `deps.board` and builds the engine over it. The caller owns the session
   * and closes it if this rejects (as for `OpenBoard.open`); after success `dispose()` closes it.
   */
  static async open(deps: EngineDeps, options: EngineOptions): Promise<BoardEngine> {
    const { board, unbindLifecycle } = await OpenBoard.openSession(deps.board, options);
    try {
      return new BoardEngine(deps, board, unbindLifecycle, options);
    } catch (error) {
      await board.close(unbindLifecycle).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Opens board `id` from the platform's repository and builds the engine over it: what the app
   * does when the user picks a board. If anything fails the board session is closed again, so a
   * failed open leaves the board free to be opened. Rejects with what the repository or the
   * loader rejects with (`busy`, `not_found`, `BoardLoadError`).
   */
  static async openById(
    deps: Omit<EngineDeps, 'board'>,
    id: BoardId,
    options: EngineOptions,
  ): Promise<BoardEngine> {
    const board = await deps.platform.boards.open(id);
    try {
      return await BoardEngine.open({ ...deps, board }, options);
    } catch (error) {
      await board.close().catch(() => undefined);
      throw error;
    }
  }

  // --- Commands ------------------------------------------------------------------------------

  /**
   * Runs a command by id. UI buttons, shortcuts, the palette and tests all end up here (a
   * shortcut reaches the same registry `execute`). Rejects for an unknown id; resolves without
   * doing anything when the command's `when` guard is false.
   */
  dispatch(id: CommandId, args?: unknown): Promise<void> {
    if (this.#disposed) return Promise.reject(new EngineDisposedError());
    return this.commands.execute(id, args).then(() => undefined);
  }

  /** A read-only picture of the engine for `when` guards. */
  snapshot(): EngineSnapshot {
    return {
      session: this.session.getState(),
      pageId: this.camera.pageId,
      activeTool: this.tools.activeId,
      toolIds: this.tools.ids,
      interacting: this.tools.busy || this.gestures.active,
      canUndo: this.store.canUndo,
      canRedo: this.store.canRedo,
      readOnly: this.board.view.readOnly,
    };
  }

  /**
   * The theme the shown page is drawn in (its named theme with the page's color overrides). Read
   * from the document, so it is current as soon as the page record changes; the same object comes
   * back while the page background is unchanged.
   */
  pageTheme(): Theme {
    const background = this.#pageBackground();
    if (background === undefined) return getTheme('light');
    if (this.#themeCache?.background !== background) {
      this.#themeCache = { background, theme: resolvePageTheme(background) };
    }
    return this.#themeCache.theme;
  }

  /**
   * What can be done with the selection and the style it shares (see `SelectionInfo`). The same
   * object comes back while the selection and the document are unchanged, so a UI can compare by
   * reference.
   */
  selectionInfo(): SelectionInfo {
    const { selection } = this.session.getState();
    const readOnly = this.board.view.readOnly;
    const cached = this.#selectionInfo;
    if (
      cached !== null &&
      cached.selection === selection &&
      cached.version === this.#docVersion &&
      cached.readOnly === readOnly &&
      cached.pageId === this.#pageId
    ) {
      return cached.info;
    }
    const fresh = describeSelection(this.store, selection, this.#pageId, readOnly);
    // An equal description keeps its identity across edits that did not change it.
    const info = cached !== null && sameSelectionInfo(cached.info, fresh) ? cached.info : fresh;
    this.#selectionInfo = {
      selection,
      version: this.#docVersion,
      readOnly,
      pageId: this.#pageId,
      info,
    };
    return info;
  }

  /**
   * Calls `listener` after anything `snapshot()` reports may have changed: a document change
   * (undo availability), a session change (tool, selection, snapping) or a change of the open
   * board (page, read-only). It is how a UI re-reads `snapshot()` without polling. Pointer-rate
   * camera moves reach `session` too (the page's camera is saved there); a selector that does
   * not read the camera simply returns the same value and nothing re-renders. Returns the
   * unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    const unsubscribes = [
      this.store.subscribe(() => listener()),
      this.session.subscribe(() => listener()),
      this.board.subscribe(() => listener()),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }

  /**
   * Esc: ends a pan or pinch, else cancels the active tool's current state, else leaves the plane
   * in focus, else clears the selection. Returns true when something was cancelled.
   */
  cancelInteraction(): boolean {
    const gesture = this.gestures.cancel();
    const tool = this.tools.cancel();
    if (gesture || tool) return true;
    if (this.session.getState().focusedPlaneId !== null) {
      this.session.setFocusedPlane(null);
      return true;
    }
    if (this.session.getState().selection.length > 0) {
      this.session.setSelection([]);
      return true;
    }
    return false;
  }

  // --- Mounting ------------------------------------------------------------------------------

  get mounted(): boolean {
    return this.#host !== null;
  }

  /** Attaches the canvases and the input listeners to `host`. */
  mount(host: HTMLElement): void {
    if (this.#disposed) throw new EngineDisposedError();
    if (this.#host !== null) throw new Error('The engine is already mounted');
    this.renderer.mount(host);
    this.#host = host;
    this.#detachInput = attachInput(host as unknown as InputHost, this.input);
    this.#detachClipboard = attachClipboard(host.ownerDocument as unknown as ClipboardDocument, {
      hasSelection: () => this.session.getState().selection.length > 0,
      copy: () => this.#clipboardJob(() => this.clipboard.copy(this.session.getState().selection)),
      cut: () => this.#clipboardJob(() => this.clipboard.cut(this.session.getState().selection)),
      paste: () => this.#clipboardJob(() => this.clipboard.paste()),
      pasteImage: (bytes) => this.#clipboardJob(() => this.clipboard.pasteImage(bytes)),
      onError: (error) => this.#onError(error, 'command'),
    });
    if (this.#dev) {
      const view = host.ownerDocument.defaultView;
      if (view !== null) view.__dvizh = this;
    }
  }

  unmount(): void {
    const host = this.#host;
    if (host === null) return;
    this.#detachInput?.();
    this.#detachInput = null;
    this.#detachClipboard?.();
    this.#detachClipboard = null;
    this.input.reset();
    this.tools.cancel();
    this.renderer.unmount();
    this.#host = null;
    const view = host.ownerDocument.defaultView;
    if (view !== null && view.__dvizh === this) delete view.__dvizh;
  }

  // --- Lifetime ------------------------------------------------------------------------------

  /** Flushes the session and the document, and closes the board. Safe to call twice. */
  dispose(): Promise<void> {
    this.#disposing ??= this.#dispose();
    return this.#disposing;
  }

  async #dispose(): Promise<void> {
    this.#disposed = true;
    this.unmount();
    this.tools.dispose();
    for (const unsubscribe of this.#unsubscribes) unsubscribe();
    this.#unsubscribes.length = 0;
    this.#unwatchPage?.();
    this.#unwatchPage = null;
    this.#unbindSessionLifecycle?.();
    this.images.dispose();
    // The session goes first: closing the board closes the session it is written through.
    try {
      await this.#persistence.flush('close');
    } catch (error) {
      this.#onError(error, 'session');
    }
    this.#persistence.dispose();
    await this.board.close(this.#unbindLifecycle);
  }

  // --- Internals -----------------------------------------------------------------------------

  /** A clipboard event's work: not while a tool is mid-gesture, not after dispose. */
  #clipboardJob(work: () => Promise<unknown>): Promise<unknown> {
    if (this.#disposed || this.tools.busy || this.gestures.active) return Promise.resolve();
    return work();
  }

  /** Applies a decoded `session_state`, keeping only what still exists in the document. */
  #restoreSession(saved: Partial<PersistedSession>): void {
    const pages = new Set<string>(this.board.view.pages.map((page) => page.id));
    const exists = (id: ItemId): boolean => this.store.get(id) !== undefined;
    const keep: { -readonly [K in keyof PersistedSession]?: PersistedSession[K] } = {};
    if (saved.cameras !== undefined) {
      keep.cameras = Object.fromEntries(
        Object.entries(saved.cameras).filter(([pageId]) => pages.has(pageId)),
      );
    }
    // The selection is shown by the selection tools only, so it comes back only with them.
    const selectionTool = SELECTION_TOOL_IDS.has(saved.activeTool ?? 'select');
    if (saved.selection !== undefined)
      keep.selection = selectionTool ? saved.selection.filter(exists) : [];
    if (saved.focusedPlaneId !== undefined) {
      keep.focusedPlaneId =
        saved.focusedPlaneId !== null && exists(saved.focusedPlaneId) ? saved.focusedPlaneId : null;
    }
    if (saved.activeTool !== undefined) keep.activeTool = saved.activeTool;
    if (saved.snapEnabled !== undefined) keep.snapEnabled = saved.snapEnabled;
    if (saved.precision !== undefined) keep.precision = saved.precision;
    this.session.hydrate(keep);
    // Reopen on the page the user left, when it still exists.
    if (typeof saved.currentPageId === 'string' && pages.has(saved.currentPageId)) {
      this.board.dispatch({ type: 'page.select', pageId: saved.currentPageId });
    }
  }

  #pageBackground(): PageRecord['background'] | undefined {
    return this.#pageId === null ? undefined : this.store.get<PageRecord>(this.#pageId)?.background;
  }

  #watchPage(pageId: PageRecord['id'] | null): void {
    this.#unwatchPage?.();
    this.#unwatchPage = null;
    if (pageId === null) return;
    this.#unwatchPage = this.store.subscribeRecord(pageId, () => {
      this.renderer.setBackground(this.#pageBackground());
    });
  }

  /** The open board switched page (or lost the page it was showing). */
  #syncPage(): void {
    const next = this.board.view.currentPageId;
    if (next === this.#pageId) return;
    this.#pageId = next;
    try {
      this.gestures.cancel();
      this.tools.cancel();
      this.session.patch({ currentPageId: next, selection: [], focusedPlaneId: null });
      this.camera.bindPage(next);
      this.#watchPage(next);
      this.renderer.setBackground(this.#pageBackground());
      this.renderer.invalidateContent();
    } catch (error) {
      this.#onError(error, 'page');
    }
  }

  /** A document change: repaint the content when an item changed, and forget vanished selections. */
  #onBatch(batch: PatchBatch): void {
    if (batch.reset || batch.ids.some((id) => id.startsWith('item:'))) {
      this.renderer.invalidateContent();
    }
    const { selection, focusedPlaneId } = this.session.getState();
    if (selection.length === 0 && focusedPlaneId === null) return;
    if (!batch.reset && !batch.ops.some((op) => op.o === 'remove')) return;
    const alive = selection.filter((id) => this.store.get(id) !== undefined);
    if (alive.length !== selection.length) this.session.setSelection(alive);
    if (focusedPlaneId !== null && this.store.get(focusedPlaneId) === undefined) {
      this.session.setFocusedPlane(null);
    }
  }
}

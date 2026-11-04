/**
 * Session state: the device-local tier of ARCHITECTURE.md section 8 (camera per page, selection,
 * active tool, snap toggles, focused plane, replay step). It is not undoable, not in the op log
 * and not synced (section 6.7); it is saved to board `meta` as `session_state`.
 */
import type { ItemId, PageId } from '@dvizh/schema';

export type ToolId = string;

export interface CameraSnapshot {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface SessionState {
  /** The page being shown, mirrored from the open board. `null` for a board without pages. */
  readonly currentPageId: PageId | null;
  /** The camera of each page that has been viewed, by page id. */
  readonly cameras: Readonly<Record<string, CameraSnapshot>>;
  readonly selection: readonly ItemId[];
  /** The tool the user chose. A temporary override (the eraser end of a pen) does not change it. */
  readonly activeTool: ToolId;
  readonly snapEnabled: boolean;
  /** Precision mode (shortcut `G`). */
  readonly precision: boolean;
  /** The plane being edited in place (section 11.5), or `null`. */
  readonly focusedPlaneId: ItemId | null;
  /** The step shown by the history replay, or `null` when not replaying. Never saved. */
  readonly replayStep: number | null;
}

export const DEFAULT_TOOL: ToolId = 'select';

export function initialSessionState(): SessionState {
  return {
    currentPageId: null,
    cameras: {},
    selection: [],
    activeTool: DEFAULT_TOOL,
    snapEnabled: true,
    precision: false,
    focusedPlaneId: null,
    replayStep: null,
  };
}

/** The part of the session that survives a restart. */
export type PersistedSession = Omit<SessionState, 'replayStep'>;

export const SESSION_FORMAT_VERSION = 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Serialises the persisted part of `state` for `meta.session_state`. */
export function encodeSession(state: SessionState): Uint8Array {
  const persisted: PersistedSession & { v: number } = {
    v: SESSION_FORMAT_VERSION,
    currentPageId: state.currentPageId,
    cameras: state.cameras,
    selection: state.selection,
    activeTool: state.activeTool,
    snapEnabled: state.snapEnabled,
    precision: state.precision,
    focusedPlaneId: state.focusedPlaneId,
  };
  return encoder.encode(JSON.stringify(persisted));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const ID_RE = /^[a-z]+:[A-Za-z0-9_-]+$/;
const MAX_TOOL_ID = 64;
const MAX_SELECTION = 100_000;
const MAX_CAMERAS = 100_000;

function idOf<P extends string>(value: unknown, prefix: P): `${P}:${string}` | null {
  if (typeof value !== 'string' || !ID_RE.test(value) || !value.startsWith(`${prefix}:`)) {
    return null;
  }
  return value as `${P}:${string}`;
}

/**
 * Reads `meta.session_state`. Never throws: the bytes came from a file that may be damaged or
 * written by another version, and a bad session must never stop a board from opening. Anything
 * that does not validate is left out, so the caller keeps its defaults for it.
 */
export function decodeSession(bytes: Uint8Array | null): Partial<PersistedSession> {
  if (bytes === null || bytes.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    return {};
  }
  if (!isRecord(parsed) || parsed['v'] !== SESSION_FORMAT_VERSION) return {};

  const out: {
    -readonly [K in keyof PersistedSession]?: PersistedSession[K];
  } = {};

  const page = parsed['currentPageId'];
  if (page === null) out.currentPageId = null;
  else {
    const id = idOf(page, 'page');
    if (id !== null) out.currentPageId = id;
  }

  const cameras = parsed['cameras'];
  if (isRecord(cameras)) {
    const clean: Record<string, CameraSnapshot> = {};
    let count = 0;
    for (const [key, value] of Object.entries(cameras)) {
      if (++count > MAX_CAMERAS) break;
      if (idOf(key, 'page') === null || !isRecord(value)) continue;
      const { x, y, zoom } = value;
      if (isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(zoom) && zoom > 0) {
        clean[key] = { x, y, zoom };
      }
    }
    out.cameras = clean;
  }

  const selection = parsed['selection'];
  if (Array.isArray(selection)) {
    const ids: ItemId[] = [];
    const seen = new Set<string>();
    for (const value of selection.slice(0, MAX_SELECTION)) {
      const id = idOf(value, 'item');
      if (id !== null && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    out.selection = ids;
  }

  const tool = parsed['activeTool'];
  if (typeof tool === 'string' && tool.length > 0 && tool.length <= MAX_TOOL_ID) {
    out.activeTool = tool;
  }
  if (typeof parsed['snapEnabled'] === 'boolean') out.snapEnabled = parsed['snapEnabled'];
  if (typeof parsed['precision'] === 'boolean') out.precision = parsed['precision'];

  const focused = parsed['focusedPlaneId'];
  if (focused === null) out.focusedPlaneId = null;
  else {
    const id = idOf(focused, 'item');
    if (id !== null) out.focusedPlaneId = id;
  }
  return out;
}

/**
 * True when no saved field differs between `a` and `b`. Every field is replaced, never mutated,
 * so reference equality is exact, and cheap enough to run on every pointer-rate camera update.
 */
export function samePersisted(a: SessionState, b: SessionState): boolean {
  return (
    a.currentPageId === b.currentPageId &&
    a.cameras === b.cameras &&
    a.selection === b.selection &&
    a.activeTool === b.activeTool &&
    a.snapEnabled === b.snapEnabled &&
    a.precision === b.precision &&
    a.focusedPlaneId === b.focusedPlaneId
  );
}

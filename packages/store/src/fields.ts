/**
 * Field paths and record diffing (ARCHITECTURE.md section 7.2, rule 1).
 *
 * A path is a top-level field (`x`) or one level inside `props`, `def` or `style`
 * (`props.view`). Only the first dot splits, so a field name may itself contain dots. Values
 * deeper than one level, such as `points`, always change atomically.
 */
import { deepEqual, hasOwn, isPlainObject, withKey } from './data';
import type { DocRecord, FieldPath } from './types';

export const NESTED_FIELDS = ['props', 'def', 'style'] as const;
export type NestedField = (typeof NESTED_FIELDS)[number];

export function isNestedField(name: string): name is NestedField {
  return (NESTED_FIELDS as readonly string[]).includes(name);
}

export interface ParsedPath {
  readonly container: NestedField | null;
  readonly key: string;
}

export function parsePath(path: FieldPath): ParsedPath {
  const dot = path.indexOf('.');
  if (dot < 0) {
    if (path === '') throw new RangeError('A field path cannot be empty');
    return { container: null, key: path };
  }
  const head = path.slice(0, dot);
  const key = path.slice(dot + 1);
  if (!isNestedField(head)) {
    throw new RangeError(`Invalid field path "${path}": only props, def and style have sub-fields`);
  }
  if (key === '') throw new RangeError(`Invalid field path "${path}": empty field name`);
  return { container: head, key };
}

export function pathOf(container: NestedField | null, key: string): FieldPath {
  return container === null ? key : `${container}.${key}`;
}

type Fields = Readonly<Record<string, unknown>>;

/** The current value at `parsed`, or `undefined` when absent (including a missing container). */
export function readField(rec: DocRecord, parsed: ParsedPath): unknown {
  const top = rec as unknown as Fields;
  if (parsed.container === null) return hasOwn(top, parsed.key) ? top[parsed.key] : undefined;
  const container = top[parsed.container];
  if (!isPlainObject(container)) return undefined;
  return hasOwn(container, parsed.key) ? container[parsed.key] : undefined;
}

/** True when the container a nested path points into exists and can hold fields. */
export function hasContainer(rec: DocRecord, parsed: ParsedPath): boolean {
  if (parsed.container === null) return true;
  return isPlainObject((rec as unknown as Fields)[parsed.container]);
}

/** A frozen copy of `rec` with one field written. `val` must be ingested; `undefined` removes. */
export function writeField(rec: DocRecord, parsed: ParsedPath, val: unknown): DocRecord {
  const top = rec as unknown as Fields;
  if (parsed.container === null) return withKey(top, parsed.key, val) as unknown as DocRecord;
  const container = top[parsed.container] as Fields;
  const next = withKey(container, parsed.key, val);
  return withKey(top, parsed.container, next) as unknown as DocRecord;
}

/**
 * Whether a write is view state, which is persisted but never undoable (ADR-021):
 * `PlaneItem.props.view` and `Scene3DItem.props.camera`.
 */
export function isViewPath(rec: DocRecord, path: FieldPath): boolean {
  return path === viewPathOf(rec);
}

/** The field that holds view state on `rec`, or `null` when the record has none. */
export function viewPathOf(rec: DocRecord): FieldPath | null {
  if (rec.typeName !== 'item') return null;
  const type = (rec as { type?: unknown }).type;
  if (type === 'plane') return 'props.view';
  return type === 'scene3d' ? 'props.camera' : null;
}

/** The current view state of `rec` (a plane's `view`, a scene's `camera`), if it has any. */
export function readViewState(rec: DocRecord): unknown {
  const path = viewPathOf(rec);
  return path === null ? undefined : readField(rec, parsePath(path));
}

/** A field write: the shape shared by forward ops (minus the clock) and inverse history. */
export interface SetEdit {
  readonly o: 'set';
  readonly id: string;
  readonly path: FieldPath;
  readonly val: unknown;
}

/**
 * The `set` edits that change field `key` of `old` to `val` (ingested; `undefined` removes it).
 * For `props`, `def` and `style` holding objects on both sides the diff goes one level deep.
 */
export function fieldEdits(old: DocRecord, key: string, val: unknown): SetEdit[] {
  const id = old.id;
  const before = hasOwn(old, key) ? (old as unknown as Fields)[key] : undefined;
  if (deepEqual(before, val)) return [];
  if (isNestedField(key) && isPlainObject(before) && isPlainObject(val)) {
    const edits: SetEdit[] = [];
    for (const name of Object.keys(val)) {
      if (!hasOwn(before, name) || !deepEqual(before[name], val[name])) {
        edits.push({ o: 'set', id, path: pathOf(key, name), val: val[name] });
      }
    }
    for (const name of Object.keys(before)) {
      if (!hasOwn(val, name)) edits.push({ o: 'set', id, path: pathOf(key, name), val: undefined });
    }
    return edits;
  }
  return [{ o: 'set', id, path: key, val }];
}

/** The `set` edits that turn `old` into `next` (same id). Field order is deterministic. */
export function diffRecords(old: DocRecord, next: DocRecord): SetEdit[] {
  const edits: SetEdit[] = [];
  const a = old as unknown as Fields;
  const b = next as unknown as Fields;
  for (const key of Object.keys(b)) {
    if (key === 'id') continue;
    const val = b[key];
    // Unchanged fields share their value with `old` (records are copied on write), so most of a
    // large record is skipped here without a deep comparison.
    if (val !== undefined && hasOwn(a, key) && Object.is(a[key], val)) continue;
    edits.push(...fieldEdits(old, key, val));
  }
  for (const key of Object.keys(a)) {
    if (key !== 'id' && !hasOwn(b, key)) edits.push(...fieldEdits(old, key, undefined));
  }
  return edits;
}

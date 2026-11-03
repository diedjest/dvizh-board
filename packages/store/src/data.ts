/**
 * Plain-data helpers: ownership (copy and freeze), structural equality and safe key writes.
 *
 * Records are JSON-like trees whose only non-JSON leaf is `Uint8Array` (stroke points). The store
 * copies anything it is given and freezes the copy, so a caller can neither alias nor mutate a
 * stored record. Values the store produced itself are remembered in `owned` and are reused as they
 * are, which keeps `put({...record})` and `update(id, {def: record.def})` cheap.
 *
 * A `Uint8Array` cannot be frozen. The store never mutates one and callers must treat the bytes
 * of a stored record as read-only.
 */

const owned = new WeakSet<object>();
const MAX_DEPTH = 256;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isBytes(value: unknown): value is Uint8Array {
  return (
    typeof value === 'object' &&
    value !== null &&
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === '[object Uint8Array]'
  );
}

function adopt<T extends object>(value: T): T {
  owned.add(value);
  return value;
}

/** Freezes `value` shallowly and marks it as store-owned. */
export function seal<T extends object>(value: T): Readonly<T> {
  return adopt(Object.freeze(value));
}

/**
 * Returns a frozen, store-owned deep copy of `value`. `undefined` is returned as is (callers give
 * it a meaning: "remove this field"); inside objects an `undefined` field is dropped and inside
 * arrays it is an error, as in JSON.
 */
export function ingest(value: unknown, depth = 0): unknown {
  switch (typeof value) {
    case 'string':
    case 'boolean':
    case 'number':
    case 'undefined':
      return value;
    case 'object':
      break;
    default:
      throw new TypeError(`A ${typeof value} cannot be stored in a record`);
  }
  if (value === null) return null;
  if (owned.has(value)) return value;
  if (depth > MAX_DEPTH) throw new RangeError('Record is nested too deeply (or is cyclic)');

  if (Array.isArray(value)) {
    const out: unknown[] = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = ingest(value[i], depth + 1);
      if (item === undefined) throw new TypeError('undefined cannot be stored inside an array');
      out[i] = item;
    }
    return seal(out);
  }
  if (isBytes(value)) return adopt(new Uint8Array(value));
  if (isPlainObject(value)) {
    const entries: [string, unknown][] = [];
    for (const key of Object.keys(value)) {
      const field = ingest(value[key], depth + 1);
      if (field !== undefined) entries.push([key, field]);
    }
    // fromEntries defines own properties, so a key named `__proto__` stays plain data.
    return seal(Object.fromEntries(entries));
  }
  throw new TypeError('Only plain objects, arrays and Uint8Array can be stored in a record');
}

/** Structural equality over ingested values. `NaN` equals `NaN`; `0` and `-0` differ. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;

  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;

  if (isBytes(a)) {
    if (!isBytes(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  if (isBytes(b)) return false;

  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqual(a[key], b[key])) return false;
  }
  return true;
}

/**
 * A frozen copy of `obj` with `key` set to `val` (or removed when `val` is `undefined`). `val` must
 * already be ingested.
 */
export function withKey(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  val: unknown,
): Readonly<Record<string, unknown>> {
  const copy: Record<string, unknown> = { ...obj };
  if (val === undefined) {
    delete copy[key];
  } else if (key !== '__proto__') {
    copy[key] = val; // Plain assignment is much cheaper; only `__proto__` needs the explicit form.
  } else {
    Object.defineProperty(copy, key, {
      value: val,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return seal(copy);
}

/** True when `obj` has `key` as an own property. */
export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

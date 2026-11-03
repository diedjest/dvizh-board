/**
 * Board validation (ARCHITECTURE.md section 7.4) and the dev-mode record check.
 *
 * The store does not enforce cross-record integrity, because remote merges can legally produce
 * dangling references. `validateBoard` reports them, and bad records, without ever throwing. It
 * repairs only what has exactly one correct fix:
 *
 * - entries of `board.pageOrder` naming a page that does not exist, or repeating a page, are dropped;
 * - a `page.defaultPlaneId` naming an item that does not exist becomes `null` (the plane is created
 *   lazily on first use, so `null` is a valid state).
 *
 * Everything else is reported and left alone: a missing parent, host or node reference, a parent
 * cycle, a duplicate node name or a schema violation each has several plausible fixes, and a
 * reference that dangles now may be satisfied by the next sync.
 *
 * Issues carry codes and fields, not text. User-facing wording is the UI's job (`t()`).
 */
import { createSchemaRegistry, type SchemaRegistry } from '@dvizh/schema';
import { isPlainObject } from './data';
import type { DocRecord } from './types';

export type IssueSeverity = 'error' | 'warning';

export type IssueCode =
  /** The record fails its schema. */
  | 'bad-record'
  /** An item type or node kind nobody registered (for example from a newer app version). */
  | 'unknown-kind'
  /** A reference names a record that does not exist. */
  | 'dangling-ref'
  /** `board.pageOrder` lists a page twice. */
  | 'duplicate-page-order'
  /** A page the board's `pageOrder` does not list. */
  | 'page-not-listed'
  /** Items whose parents lead back to themselves. */
  | 'parent-cycle'
  /** Two nodes on one page share a name. */
  | 'duplicate-node-name'
  /** More than one board record. */
  | 'multiple-boards'
  /** The validator itself failed on a record. */
  | 'validator-error'
  /** A repair was found but could not be applied. */
  | 'repair-failed';

export interface BoardIssue {
  readonly code: IssueCode;
  readonly severity: IssueSeverity;
  /** The record the issue is about. */
  readonly recordId: string;
  /** The field that holds the problem, when there is one (`parentId`, `def`, `pageOrder`...). */
  readonly field?: string;
  /** The id a dangling reference points at, or the other party of a duplicate or cycle. */
  readonly refId?: string;
  /** Developer-facing detail, such as the first schema violation. Not for display. */
  readonly detail?: string;
}

/** The one fix for unambiguous issues: write `val` into top-level field `field` of record `id`. */
export interface BoardRepair {
  /** The issues this write resolves. */
  readonly issues: readonly BoardIssue[];
  readonly id: string;
  readonly field: string;
  readonly val: unknown;
}

export interface BoardReport {
  /** True when the document, after any repair, has no `error` issue. */
  readonly ok: boolean;
  /** Everything found, in record-id order. Includes the issues that were repaired. */
  readonly issues: readonly BoardIssue[];
  /** The issues fixed by `repair: true`; empty for a plain check. */
  readonly repaired: readonly BoardIssue[];
  /** Fixes a repairing run would apply (or did apply). */
  readonly repairs: readonly BoardRepair[];
}

export interface ValidateBoardOptions {
  /** Defaults to a registry of the built-in item types and node kinds. */
  registry?: SchemaRegistry;
}

type Fields = Readonly<Record<string, unknown>>;

function fieldOf(rec: DocRecord, name: string): unknown {
  return (rec as unknown as Fields)[name];
}

function idField(rec: DocRecord, name: string): string | undefined {
  const value = fieldOf(rec, name);
  return typeof value === 'string' ? value : undefined;
}

/** First schema violation as `path: message`. */
function describeFailure(error: { issues?: readonly { path: PropertyKey[]; message: string }[] }) {
  const first = error.issues?.[0];
  if (first === undefined) return 'invalid record';
  const path = first.path.map((p) => String(p)).join('.');
  return path === '' ? first.message : `${path}: ${first.message}`;
}

/** Collects the ids of `{ t: 'ref', id }` node references anywhere inside a node definition. */
function collectNodeRefs(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > 64 || typeof value !== 'object' || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value) collectNodeRefs(item, out, depth + 1);
    return;
  }
  if (!isPlainObject(value)) return;
  if (value['t'] === 'ref' && typeof value['id'] === 'string') out.add(value['id']);
  for (const key of Object.keys(value)) collectNodeRefs(value[key], out, depth + 1);
}

/**
 * Checks a set of document records. Never throws: a failure inside a check becomes a
 * `validator-error` issue and the scan continues. Records are scanned in id order, so the report
 * is deterministic.
 */
export function validateBoard(
  records: Iterable<DocRecord>,
  options: ValidateBoardOptions = {},
): BoardReport {
  const issues: BoardIssue[] = [];
  const repairs: BoardRepair[] = [];
  try {
    scan([...records], options.registry ?? createSchemaRegistry(), issues, repairs);
  } catch (error) {
    issues.push({
      code: 'validator-error',
      severity: 'error',
      recordId: '',
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  const frozen = Object.freeze(issues);
  return Object.freeze({
    ok: !issues.some((i) => i.severity === 'error'),
    issues: frozen,
    repaired: Object.freeze([]),
    repairs: Object.freeze(repairs),
  });
}

function scan(
  all: DocRecord[],
  registry: SchemaRegistry,
  issues: BoardIssue[],
  repairs: BoardRepair[],
): void {
  const records = all
    .filter((r) => typeof r === 'object' && r !== null && typeof r.id === 'string')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const byId = new Map<string, DocRecord>();
  for (const rec of records) byId.set(rec.id, rec);
  const exists = (id: string | undefined, typeName: string): boolean =>
    id !== undefined && byId.get(id)?.typeName === typeName;

  const dangling = (
    rec: DocRecord,
    field: string,
    refId: string,
    repair?: { readonly val: unknown },
  ): void => {
    const issue: BoardIssue = {
      code: 'dangling-ref',
      severity: 'warning',
      recordId: rec.id,
      field,
      refId,
    };
    issues.push(issue);
    if (repair !== undefined) repairs.push({ issues: [issue], id: rec.id, field, val: repair.val });
  };

  const names = new Map<string, string>();
  const boards: DocRecord[] = [];
  const pagesListed = new Set<string>();

  for (const rec of records) {
    try {
      checkSchema(rec, registry, issues);
      switch (rec.typeName) {
        case 'board': {
          boards.push(rec);
          const order = fieldOf(rec, 'pageOrder');
          if (!Array.isArray(order)) break;
          const seen = new Set<string>();
          const fixed: BoardIssue[] = [];
          const val: unknown[] = [];
          for (const entry of order as unknown[]) {
            // A non-string entry is a schema violation reported above; it is not ours to guess at.
            if (typeof entry !== 'string') {
              val.push(entry);
              continue;
            }
            const code = !exists(entry, 'page')
              ? 'dangling-ref'
              : seen.has(entry)
                ? 'duplicate-page-order'
                : null;
            if (code === null) {
              seen.add(entry);
              val.push(entry);
              pagesListed.add(entry);
            } else {
              fixed.push({
                code,
                severity: 'warning',
                recordId: rec.id,
                field: 'pageOrder',
                refId: entry,
              });
            }
          }
          if (fixed.length > 0) {
            // One write drops every bad entry.
            issues.push(...fixed);
            repairs.push({ issues: fixed, id: rec.id, field: 'pageOrder', val });
          }
          break;
        }
        case 'page': {
          const boardId = idField(rec, 'boardId');
          if (boardId !== undefined && !exists(boardId, 'board')) dangling(rec, 'boardId', boardId);
          const plane = idField(rec, 'defaultPlaneId');
          if (plane !== undefined && !exists(plane, 'item')) {
            dangling(rec, 'defaultPlaneId', plane, { val: null });
          }
          break;
        }
        case 'item': {
          const pageId = idField(rec, 'pageId');
          if (pageId !== undefined && !exists(pageId, 'page')) dangling(rec, 'pageId', pageId);
          const parentId = idField(rec, 'parentId');
          if (parentId !== undefined && !exists(parentId, 'page') && !exists(parentId, 'item')) {
            dangling(rec, 'parentId', parentId);
          }
          if (fieldOf(rec, 'type') === 'formula') {
            const props = fieldOf(rec, 'props');
            const linked = isPlainObject(props) ? props['linkedNodeId'] : undefined;
            if (typeof linked === 'string' && !exists(linked, 'node')) {
              dangling(rec, 'props.linkedNodeId', linked);
            }
          }
          break;
        }
        case 'node': {
          const pageId = idField(rec, 'pageId');
          if (pageId !== undefined && !exists(pageId, 'page')) dangling(rec, 'pageId', pageId);
          const hostId = idField(rec, 'hostId');
          if (hostId !== undefined && !exists(hostId, 'item')) dangling(rec, 'hostId', hostId);
          const refs = new Set<string>();
          collectNodeRefs(fieldOf(rec, 'def'), refs);
          for (const ref of refs) if (!exists(ref, 'node')) dangling(rec, 'def', ref);
          const name = idField(rec, 'name');
          if (name !== undefined && pageId !== undefined) {
            const key = `${pageId}\u0000${name}`;
            const first = names.get(key);
            if (first === undefined) names.set(key, rec.id);
            else {
              issues.push({
                code: 'duplicate-node-name',
                severity: 'warning',
                recordId: rec.id,
                field: 'name',
                refId: first,
              });
            }
          }
          break;
        }
        case 'cell': {
          const pageId = idField(rec, 'pageId');
          if (pageId !== undefined && !exists(pageId, 'page')) dangling(rec, 'pageId', pageId);
          break;
        }
        default:
          break;
      }
    } catch (error) {
      issues.push({
        code: 'validator-error',
        severity: 'error',
        recordId: rec.id,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Pages the single board forgot. With several boards, "listed" is ambiguous, so say nothing.
  if (boards.length === 1) {
    const board = boards[0] as DocRecord;
    for (const rec of records) {
      if (
        rec.typeName === 'page' &&
        idField(rec, 'boardId') === board.id &&
        !pagesListed.has(rec.id)
      ) {
        issues.push({
          code: 'page-not-listed',
          severity: 'warning',
          recordId: rec.id,
          field: 'pageOrder',
          refId: board.id,
        });
      }
    }
  }
  for (const extra of boards.slice(1)) {
    issues.push({
      code: 'multiple-boards',
      severity: 'warning',
      recordId: extra.id,
      refId: (boards[0] as DocRecord).id,
    });
  }

  checkParentCycles(records, issues);
}

function checkSchema(rec: DocRecord, registry: SchemaRegistry, issues: BoardIssue[]): void {
  if (rec.typeName === 'item' || rec.typeName === 'node') {
    const table = rec.typeName === 'item' ? registry.items : registry.nodes;
    const discriminator = fieldOf(rec, rec.typeName === 'item' ? 'type' : 'kind');
    if (typeof discriminator === 'string' && !table.has(discriminator)) {
      issues.push({
        code: 'unknown-kind',
        severity: 'warning',
        recordId: rec.id,
        field: rec.typeName === 'item' ? 'type' : 'kind',
        detail: discriminator,
      });
      return;
    }
  }
  const result = registry.safeParseRecord(rec);
  if (!result.success) {
    issues.push({
      code: 'bad-record',
      severity: 'error',
      recordId: rec.id,
      detail: describeFailure(result.error),
    });
  }
}

function checkParentCycles(records: readonly DocRecord[], issues: BoardIssue[]): void {
  const parentOf = new Map<string, string>();
  for (const rec of records) {
    if (rec.typeName !== 'item') continue;
    const parent = idField(rec, 'parentId');
    if (parent !== undefined) parentOf.set(rec.id, parent);
  }
  const done = new Set<string>();
  for (const start of parentOf.keys()) {
    if (done.has(start)) continue;
    const path: string[] = [];
    const onPath = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && !done.has(current)) {
      const at = onPath.get(current);
      if (at !== undefined) {
        const cycle = path.slice(at).sort();
        for (const id of cycle) {
          issues.push({
            code: 'parent-cycle',
            severity: 'warning',
            recordId: id,
            field: 'parentId',
            refId: parentOf.get(id),
          });
        }
        break;
      }
      onPath.set(current, path.length);
      path.push(current);
      current = parentOf.get(current);
    }
    for (const id of path) done.add(id);
  }
}

/** A record failed its schema in dev mode, so the transaction that wrote it was refused. */
export class RecordValidationError extends Error {
  constructor(
    readonly recordId: string,
    readonly detail: string,
  ) {
    super(`Record ${recordId} is invalid: ${detail}`);
    this.name = 'RecordValidationError';
  }
}

/** Throws `RecordValidationError` if `rec` fails its schema. */
export function assertRecordValid(rec: DocRecord, registry: SchemaRegistry): void {
  const result = registry.safeParseRecord(rec);
  if (!result.success) throw new RecordValidationError(rec.id, describeFailure(result.error));
}

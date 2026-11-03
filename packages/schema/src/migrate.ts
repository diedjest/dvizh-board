/**
 * Schema versions and the migration runner (ARCHITECTURE.md section 15.3).
 *
 * Migrations operate on raw records, before validation, because an old record may not satisfy the
 * current schema. They are sequential and pure: `up` returns new records and never mutates its
 * input, so a failed run leaves the caller's data (and the `.bak` backup) untouched.
 *
 * Replaying pending ops under the version they were written in, opening newer boards read-only,
 * and writing the `.bak` file belong to `store` and `platform`; this module supplies the version
 * arithmetic and errors they need.
 */

/** The schema version this build reads and writes. */
export const SCHEMA_VERSION = 1;

/** A document record before validation. Only the two fields every record has are known. */
export interface RawRecord {
  readonly id: string;
  readonly typeName: string;
  readonly [key: string]: unknown;
}

export interface Migration {
  /** The version this migration reads. */
  from: number;
  /** The version it produces. Greater than `from`. */
  to: number;
  up(records: RawRecord[]): RawRecord[];
}

/** The built-in migrations. Version 1 is the first release, so there are none yet. */
export const MIGRATIONS: readonly Migration[] = [];

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

/** The data was written by a newer schema than this build understands; open it read-only. */
export class SchemaTooNewError extends Error {
  constructor(
    readonly found: number,
    readonly supported: number,
  ) {
    super(`Board schema version ${found} is newer than the supported version ${supported}`);
    this.name = 'SchemaTooNewError';
  }
}

/** True when data of this version may be written by this build. */
export function isWritableVersion(version: number): boolean {
  return Number.isInteger(version) && version >= 0 && version <= SCHEMA_VERSION;
}

export interface MigrateOptions {
  /** Defaults to `MIGRATIONS`. */
  migrations?: readonly Migration[];
  /** Defaults to `SCHEMA_VERSION`. */
  target?: number;
}

export interface MigrationResult {
  records: RawRecord[];
  fromVersion: number;
  toVersion: number;
  /** The `to` version of each migration that ran, in order. */
  applied: number[];
}

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isRawRecord(value: unknown): value is RawRecord {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec['id'] === 'string' && typeof rec['typeName'] === 'string';
}

function assertRawRecords(value: unknown, context: string): asserts value is RawRecord[] {
  if (!Array.isArray(value)) throw new MigrationError(`${context} did not return an array`);
  const seen = new Set<string>();
  for (const item of value as unknown[]) {
    if (!isRawRecord(item)) {
      throw new MigrationError(`${context} returned something that is not a record`);
    }
    if (seen.has(item.id)) throw new MigrationError(`${context} returned duplicate id ${item.id}`);
    seen.add(item.id);
  }
}

/** Indexes migrations by `from` version and rejects malformed or ambiguous tables. */
function indexMigrations(migrations: readonly Migration[]): Map<number, Migration> {
  const byFrom = new Map<number, Migration>();
  for (const m of migrations) {
    if (!isVersion(m.from) || !isVersion(m.to) || m.to <= m.from) {
      throw new MigrationError(`Invalid migration ${String(m.from)} -> ${String(m.to)}`);
    }
    if (byFrom.has(m.from)) {
      throw new MigrationError(`Two migrations start at version ${m.from}`);
    }
    byFrom.set(m.from, m);
  }
  return byFrom;
}

/**
 * Upgrades `records` from `fromVersion` to the target version by running migrations in sequence.
 *
 * Throws `SchemaTooNewError` when `fromVersion` is above the target, and `MigrationError` when the
 * chain has a gap or overshoots, or a migration returns malformed records. When `fromVersion`
 * already equals the target, the input array is returned as is.
 */
export function migrate(
  records: RawRecord[],
  fromVersion: number,
  options: MigrateOptions = {},
): MigrationResult {
  const target = options.target ?? SCHEMA_VERSION;
  if (!isVersion(fromVersion)) throw new RangeError(`Invalid schema version: ${fromVersion}`);
  if (!isVersion(target)) throw new RangeError(`Invalid target schema version: ${target}`);
  if (fromVersion > target) throw new SchemaTooNewError(fromVersion, target);

  const byFrom = indexMigrations(options.migrations ?? MIGRATIONS);
  const plan: Migration[] = [];
  for (let version = fromVersion; version < target;) {
    const step = byFrom.get(version);
    if (step === undefined) {
      throw new MigrationError(`No migration from version ${version} (target ${target})`);
    }
    if (step.to > target) {
      throw new MigrationError(
        `Migration ${step.from} -> ${step.to} goes past the target version ${target}`,
      );
    }
    plan.push(step);
    version = step.to;
  }

  let current = records;
  const applied: number[] = [];
  for (const step of plan) {
    const next: unknown = step.up(current);
    assertRawRecords(next, `Migration ${step.from} -> ${step.to}`);
    current = next;
    applied.push(step.to);
  }
  return { records: current, fromVersion, toVersion: target, applied };
}

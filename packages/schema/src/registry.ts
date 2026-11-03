/**
 * Schema registries: how later packages extend the set of item types and node kinds
 * (ARCHITECTURE.md section 18).
 *
 * Registries are plain objects created at the composition root; there is no global mutable
 * registry. A registry starts with the built-in kinds and accepts more through `registerItem` and
 * `registerNode`, which take the result of `defineItem` / `defineNode`.
 */
import { z } from 'zod';
import { type ItemBase, BUILTIN_ITEM_KINDS, ITEM_TYPE_RE } from './items';
import { NODE_KINDS, NODE_KIND_SCHEMAS } from './nodes/catalog';
import { NODE_KIND_RE, type MathNodeBase } from './node';
import {
  BoardRecordSchema,
  CasCellRecordSchema,
  PageRecordSchema,
  type BoardRecord,
  type CasCellRecord,
  type PageRecord,
} from './records';

/** An item of any registered type: a built-in `Item` or an extension's. */
export type AnyItem = ItemBase<string, unknown>;
/** A node of any registered kind: a built-in `MathNode` or an extension's. */
export type AnyNode = MathNodeBase<string, unknown>;
/** Any document record, including extension items and nodes. */
export type AnyRecord = BoardRecord | PageRecord | CasCellRecord | AnyItem | AnyNode;

/** What `defineItem` returns, as far as registration needs it. */
export interface ItemRegistration {
  readonly type: string;
  readonly schema: z.ZodType;
}
/** What `defineNode` returns, as far as registration needs it. */
export interface NodeRegistration {
  readonly kind: string;
  readonly schema: z.ZodType;
}

function failure<T>(
  message: string,
  path: (string | number)[],
  input: unknown,
): z.ZodSafeParseResult<T> {
  const error = new z.ZodError([{ code: 'custom', message, path, input }]);
  return { success: false, error } as z.ZodSafeParseResult<T>;
}

function field(raw: unknown, name: string): unknown {
  return typeof raw === 'object' && raw !== null
    ? (raw as Record<string, unknown>)[name]
    : undefined;
}

/** Maps a discriminator value (`type` or `kind`) to the schema that validates that record. */
export class KindRegistry<T> {
  readonly #table = new Map<string, z.ZodType<T>>();

  constructor(
    private readonly discriminator: 'type' | 'kind',
    private readonly namePattern: RegExp,
  ) {}

  register(name: string, schema: z.ZodType<T>): this {
    if (!this.namePattern.test(name)) {
      throw new RangeError(`Invalid ${this.discriminator} name: ${JSON.stringify(name)}`);
    }
    if (this.#table.has(name)) {
      throw new Error(`The ${this.discriminator} "${name}" is already registered`);
    }
    this.#table.set(name, schema);
    return this;
  }

  has(name: string): boolean {
    return this.#table.has(name);
  }

  get(name: string): z.ZodType<T> | undefined {
    return this.#table.get(name);
  }

  names(): string[] {
    return [...this.#table.keys()];
  }

  /** Validates a raw record against the schema for its discriminator. Unknown names fail. */
  safeParse(raw: unknown): z.ZodSafeParseResult<T> {
    const name = field(raw, this.discriminator);
    if (typeof name !== 'string') {
      return failure(`Missing ${this.discriminator}`, [this.discriminator], raw);
    }
    const schema = this.#table.get(name);
    if (schema === undefined) {
      return failure(`Unknown ${this.discriminator} "${name}"`, [this.discriminator], raw);
    }
    return schema.safeParse(raw);
  }
}

export class SchemaRegistry {
  readonly items = new KindRegistry<AnyItem>('type', ITEM_TYPE_RE);
  readonly nodes = new KindRegistry<AnyNode>('kind', NODE_KIND_RE);

  registerItem(entry: ItemRegistration): this {
    this.items.register(entry.type, entry.schema as unknown as z.ZodType<AnyItem>);
    return this;
  }

  registerNode(entry: NodeRegistration): this {
    this.nodes.register(entry.kind, entry.schema as unknown as z.ZodType<AnyNode>);
    return this;
  }

  /** Validates any document record by its `typeName`. */
  safeParseRecord(raw: unknown): z.ZodSafeParseResult<AnyRecord> {
    const typeName = field(raw, 'typeName');
    switch (typeName) {
      case 'board':
        return BoardRecordSchema.safeParse(raw);
      case 'page':
        return PageRecordSchema.safeParse(raw);
      case 'cell':
        return CasCellRecordSchema.safeParse(raw);
      case 'item':
        return this.items.safeParse(raw);
      case 'node':
        return this.nodes.safeParse(raw);
      default:
        return failure(`Unknown typeName ${JSON.stringify(typeName)}`, ['typeName'], raw);
    }
  }
}

/** A registry holding every built-in item type and node kind. */
export function createSchemaRegistry(): SchemaRegistry {
  const registry = new SchemaRegistry();
  for (const entry of BUILTIN_ITEM_KINDS) registry.registerItem(entry);
  for (const kind of NODE_KINDS) {
    registry.registerNode(NODE_KIND_SCHEMAS[kind]);
  }
  return registry;
}

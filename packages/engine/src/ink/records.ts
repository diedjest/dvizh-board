/**
 * Turning a captured stroke into records (ARCHITECTURE.md sections 6.4 and 13.1).
 */
import type { StrokeChunk } from '@dvizh/ink';
import {
  encodeStrokePoints,
  newId,
  type ItemId,
  type PageId,
  type StrokeItem,
  type StrokeStyle,
} from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { generateNKeysBetween } from 'fractional-indexing';

export interface StrokeRecordInput {
  readonly chunks: readonly StrokeChunk[];
  readonly pageId: PageId;
  readonly tool: StrokeItem['props']['tool'];
  readonly style: StrokeStyle;
  readonly pressureEnabled: boolean;
  /** One z-order key per chunk, ascending. */
  readonly indexes: readonly string[];
  /** Id factory; defaults to fresh ULIDs. */
  readonly newItemId?: () => ItemId;
}

/** One `StrokeItem` per chunk. The points are the chunk's Float32 triples through the schema codec. */
export function strokeRecords(input: StrokeRecordInput): StrokeItem[] {
  const { chunks, indexes } = input;
  if (indexes.length !== chunks.length) {
    throw new RangeError('A stroke needs one z-order key per chunk');
  }
  const makeId = input.newItemId ?? ((): ItemId => newId('item'));
  return chunks.map((chunk, i) => ({
    id: makeId(),
    typeName: 'item',
    type: 'stroke',
    pageId: input.pageId,
    parentId: input.pageId,
    index: indexes[i] as string,
    x: chunk.origin.x,
    y: chunk.origin.y,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: {
      tool: input.tool,
      style: { ...input.style },
      pressureEnabled: input.pressureEnabled,
      points: encodeStrokePoints(chunk.points),
      bounds: [...chunk.bounds] as [number, number, number, number],
    },
  }));
}

/**
 * `count` z-order keys that sort above everything now on the page's top level. A board whose
 * existing keys are not valid fractional keys (damaged or written by something else) still gets
 * keys above them: the highest key with a suffix appended sorts after it.
 */
export function topIndexes(
  store: Pick<DocStore, 'query'>,
  pageId: PageId,
  count: number,
): string[] {
  let top: string | null = null;
  for (const item of store.query.childrenOf(pageId)) {
    if (top === null || item.index > top) top = item.index;
  }
  try {
    return generateNKeysBetween(top, null, count);
  } catch {
    const base = top ?? '';
    return Array.from({ length: count }, (_, i) => `${base}V${String(i).padStart(4, '0')}`);
  }
}

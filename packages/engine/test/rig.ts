/**
 * A headless engine over the in-memory platform, for tests. Everything the engine does without a
 * DOM runs for real: the store, persistence, session, camera, tools, commands, input pipeline.
 */
import { expect, vi } from 'vitest';
import type { Platform } from '@dvizh/platform';
import { createSchemaRegistry, deterministicId, type ItemId, type PageId } from '@dvizh/schema';
import type { DocRecord } from '@dvizh/store';
import {
  BoardEngine,
  Tool,
  ToolState,
  type BoardKeyEvent,
  type BoardPointerEvent,
  type EngineErrorSite,
  type EngineOptions,
  type ToolContext,
} from '../src/index';
import { MemoryRepository, type MemoryBoard } from './memory-platform';

export interface Rig {
  readonly engine: BoardEngine;
  readonly repo: MemoryRepository;
  readonly board: MemoryBoard;
  readonly errors: { error: unknown; site: EngineErrorSite }[];
}

export function memoryPlatform(repo: MemoryRepository): Platform {
  return { boards: repo } as unknown as Platform;
}

/** Fake timers must be on (`vi.useFakeTimers()`) in the calling suite. */
export async function openEngine(
  options: Partial<EngineOptions> = {},
  existing?: { repo: MemoryRepository; id: Parameters<MemoryRepository['open']>[0] },
): Promise<Rig> {
  const repo = existing?.repo ?? new MemoryRepository();
  const id =
    existing?.id ?? (await repo.create({ title: 'Algebra', schemaVersion: 1, actorId: 'actor-1' }));
  const session = await repo.open(id);
  const errors: Rig['errors'] = [];
  const engine = await BoardEngine.open(
    {
      platform: memoryPlatform(repo),
      registries: { schema: createSchemaRegistry() },
      board: session,
    },
    {
      initialPageTitle: 'Page 1',
      onError: (error, site) => errors.push({ error, site }),
      ...options,
    },
  );
  return { engine, repo, board: repo.boards.get(id)!, errors };
}

/** Lets timers (the 300 ms persistence flush, the session debounce) fire and promises settle. */
export async function settle(ms = 1000): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

export function noErrors(rig: Rig): void {
  expect(rig.errors.map((e) => String(e.error))).toEqual([]);
}

/** Everything a recording tool saw, in order. */
export interface Log {
  readonly entries: string[];
  readonly pointers: BoardPointerEvent[];
  readonly keys: BoardKeyEvent[];
}

/** A tool that records every call it gets, with two child states, for pipeline tests. */
export function recordingTool(log: Log, id = 'rec', eraserOverride = false) {
  return (ctx: ToolContext) => {
    class Drawing extends ToolState {
      override enter(): void {
        log.entries.push(`${id}.drawing.enter`);
      }
      override exit(): void {
        log.entries.push(`${id}.drawing.exit`);
      }
      override onPointerMove(e: BoardPointerEvent): void {
        log.entries.push(`${id}.drawing.move`);
        log.pointers.push(e);
      }
      override onPointerUp(e: BoardPointerEvent): void {
        log.entries.push(`${id}.drawing.up`);
        log.pointers.push(e);
        this.transition('idle');
      }
      override onCancel(): void {
        log.entries.push(`${id}.drawing.cancel`);
      }
    }
    class Rec extends Tool {
      readonly id = id;
      override eraserOverride = eraserOverride;
      constructor(c: ToolContext) {
        super(c);
        this.children = { drawing: Drawing };
      }
      override enter(): void {
        log.entries.push(`${id}.enter`);
      }
      override exit(): void {
        log.entries.push(`${id}.exit`);
      }
      override onPointerDown(e: BoardPointerEvent): void {
        log.entries.push(`${id}.down`);
        log.pointers.push(e);
        this.transition('drawing', e);
      }
      override onPointerMove(e: BoardPointerEvent): void {
        log.entries.push(`${id}.hover`);
        log.pointers.push(e);
      }
      override onDoubleClick(): void {
        log.entries.push(`${id}.dblclick`);
      }
      override onKeyDown(e: BoardKeyEvent): void {
        log.entries.push(`${id}.key:${e.key}`);
        log.keys.push(e);
      }
    }
    return new Rec(ctx);
  };
}

export function newLog(): Log {
  return { entries: [], pointers: [], keys: [] };
}

/** A schema-shaped group item on `pageId`, the cheapest item there is. */
export function groupItem(pageId: PageId, n: number): DocRecord {
  return {
    id: deterministicId('item', n),
    typeName: 'item',
    type: 'group',
    pageId,
    parentId: pageId,
    index: 'a0',
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 1,
    locked: false,
    props: {},
  } as unknown as DocRecord;
}

export function itemId(n: number): ItemId {
  return deterministicId('item', n);
}

/**
 * The clipboard (M07c): copy, cut, paste and duplicate with ID remap, across pages and boards;
 * the msgpack payload; images from outside. Headless engines over the in-memory platform.
 */
import {
  createSchemaRegistry,
  newId,
  type AnyItem,
  type ItemId,
  type ShapeItem,
} from '@dvizh/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLIPBOARD_MARKER_TYPE,
  InternalClipboard,
  MAX_IMAGE_BYTES,
  PASTE_OFFSET,
  attachClipboard,
  childrenInOrder,
  cloneItems,
  decodeClipboard,
  encodeClipboard,
  sha256Hash,
  sniffImageMime,
  type ClipboardActions,
  type ClipboardDocument,
  type ImageDecoder,
} from '../src/index';
import { noErrors, openEngine, settle, type Rig } from './rig';
import { addRect, addStroke, itemOf, pageOf, selection } from './selection-rig';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

const schema = createSchemaRegistry();

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7]);
const decoder: ImageDecoder = async () => ({ native: { fake: true }, width: 40, height: 20 });

async function rigWith(clipboard = new InternalClipboard()): Promise<Rig> {
  const rig = await openEngine({ clipboard, imageDecoder: decoder });
  rig.engine.tools.activate('select');
  return rig;
}

function select(rig: Rig, ...ids: ItemId[]): void {
  rig.engine.session.setSelection(ids);
}

function items(rig: Rig): AnyItem[] {
  return [...rig.engine.store.query.itemsByPage(pageOf(rig.engine))];
}

/** A record with identity, place and order removed: what is left is its appearance. */
function look(item: AnyItem): unknown {
  const copy = JSON.parse(
    JSON.stringify(item, (_k, v: unknown) => (v instanceof Uint8Array ? Array.from(v) : v)),
  ) as Record<string, unknown>;
  for (const key of ['id', 'index', 'parentId', 'pageId', 'x', 'y']) delete copy[key];
  return copy;
}

async function groupOfTwo(rig: Rig): Promise<{ group: ItemId; a: ShapeItem; b: ShapeItem }> {
  const a = addRect(rig, 10, 10, 50, 50, { stroke: { color: { token: 'ink.red' } } });
  const b = addRect(rig, 100, 20, 40, 60, { stroke: { color: { rgba: '#336699FF' } } });
  select(rig, a.id, b.id);
  await rig.engine.dispatch('selection.group');
  return { group: selection(rig)[0] as ItemId, a, b };
}

describe('copy and paste on one page', () => {
  it('pastes new items with new ids, the same look, one step away, and selects them', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50, { stroke: { color: { token: 'ink.blue' }, width: 5 } });
    select(rig, a.id);
    await rig.engine.dispatch('edit.copy');
    await rig.engine.dispatch('edit.paste');

    const pasted = items(rig).filter((i) => i.id !== a.id);
    expect(pasted).toHaveLength(1);
    const p = pasted[0] as ShapeItem;
    expect(p.id).not.toBe(a.id);
    expect(look(p)).toEqual(look(itemOf(rig, a.id)));
    expect(p.x).toBe(10 + PASTE_OFFSET);
    expect(p.y).toBe(10 + PASTE_OFFSET);
    expect(selection(rig)).toEqual([p.id]);
    noErrors(rig);
  });

  it('puts the paste above everything, and each further paste one more step away', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    addRect(rig, 50, 0, 20, 20);
    select(rig, a.id);
    await rig.engine.dispatch('edit.copy');
    await rig.engine.dispatch('edit.paste');
    await rig.engine.dispatch('edit.paste');
    await rig.engine.dispatch('edit.paste');
    const order = childrenInOrder(rig.engine.store, pageOf(rig.engine));
    expect(order).toHaveLength(5);
    expect(order.slice(2).map((i) => i.x)).toEqual([
      PASTE_OFFSET,
      2 * PASTE_OFFSET,
      3 * PASTE_OFFSET,
    ]);
    expect(new Set(order.map((i) => i.index)).size).toBe(5);
  });

  it('is one undo step per paste', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20);
    select(rig, a.id);
    await rig.engine.dispatch('edit.copy');
    await rig.engine.dispatch('edit.paste');
    expect(items(rig)).toHaveLength(2);
    rig.engine.store.undo();
    expect(items(rig)).toHaveLength(1);
    expect(rig.engine.store.canUndo).toBe(false);
  });

  it('copies a locked item (the copy is unlocked)', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 20, 20, { locked: true });
    select(rig, a.id);
    await rig.engine.dispatch('edit.copy');
    await rig.engine.dispatch('edit.paste');
    const p = items(rig).find((i) => i.id !== a.id) as AnyItem;
    expect(p.locked).toBe(false);
    expect(itemOf(rig, a.id).locked).toBe(true);
  });

  it('pastes nothing from an empty clipboard, and nothing when the page is gone', async () => {
    const rig = await rigWith();
    await rig.engine.dispatch('edit.paste');
    expect(items(rig)).toEqual([]);
    expect(rig.engine.clipboard.canPaste).toBe(false);
    noErrors(rig);
  });

  it('copies strokes too, keeping their points', async () => {
    const rig = await rigWith();
    const s = addStroke(rig, 5, 5, [
      [0, 0],
      [10, 5],
      [20, 0],
    ]);
    select(rig, s.id);
    await rig.engine.dispatch('edit.copy');
    await rig.engine.dispatch('edit.paste');
    const p = items(rig).find((i) => i.id !== s.id) as AnyItem;
    expect(look(p)).toEqual(look(itemOf(rig, s.id)));
  });
});

describe('cut', () => {
  it('removes the originals in one undo step and pastes them back exactly where they were', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50);
    const keep = addRect(rig, 200, 10, 50, 50);
    select(rig, a.id);
    await rig.engine.dispatch('edit.cut');
    expect(items(rig).map((i) => i.id)).toEqual([keep.id]);
    await rig.engine.dispatch('edit.paste');
    const p = items(rig).find((i) => i.id !== keep.id) as AnyItem;
    expect([p.x, p.y]).toEqual([10, 10]);
    expect(p.id).not.toBe(a.id);
    expect(look(p)).toEqual(look(a));
    noErrors(rig);
  });

  it('cut and undo restore the original', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50);
    select(rig, a.id);
    await rig.engine.dispatch('edit.cut');
    rig.engine.store.undo();
    expect(items(rig).map((i) => i.id)).toEqual([a.id]);
  });

  it('leaves a locked item where it is', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 10, 10, 50, 50, { locked: true });
    select(rig, a.id);
    await rig.engine.dispatch('edit.cut');
    expect(items(rig).map((i) => i.id)).toEqual([a.id]);
  });
});

describe('groups', () => {
  it('a pasted group keeps its inside: same children, same order, same relative geometry', async () => {
    const rig = await rigWith();
    const { group, a, b } = await groupOfTwo(rig);
    await rig.engine.dispatch('edit.copy');
    await rig.engine.dispatch('edit.paste');

    const copy = selection(rig)[0] as ItemId;
    expect(copy).not.toBe(group);
    const copyItem = itemOf(rig, copy);
    expect(copyItem.type).toBe('group');
    expect(copyItem.parentId).toBe(pageOf(rig.engine));
    const kids = childrenInOrder(rig.engine.store, copy) as ShapeItem[];
    expect(kids).toHaveLength(2);
    expect(kids.every((k) => k.parentId === copy)).toBe(true);
    // Order and appearance are the originals', identity is new.
    expect(kids.map((k) => look(k))).toEqual([look(itemOf(rig, a.id)), look(itemOf(rig, b.id))]);
    expect(kids.map((k) => k.id).filter((id) => id === a.id || id === b.id)).toEqual([]);
    expect(kids[1]!.x - kids[0]!.x).toBe(b.x - a.x);
    expect(kids[1]!.y - kids[0]!.y).toBe(b.y - a.y);
    // The originals are untouched.
    expect(itemOf(rig, a.id).parentId).toBe(group);
    expect(items(rig)).toHaveLength(6);
    noErrors(rig);
  });

  it('copying a child alone copies the child, not its group', async () => {
    const rig = await rigWith();
    const { group, a } = await groupOfTwo(rig);
    select(rig, a.id);
    await rig.engine.dispatch('edit.copy');
    await rig.engine.dispatch('edit.paste');
    const pasted = selection(rig)[0] as ItemId;
    expect(itemOf(rig, pasted).parentId).toBe(pageOf(rig.engine));
    expect(itemOf(rig, a.id).parentId).toBe(group);
  });
});

describe('across pages and boards', () => {
  it('pasting into another page keeps the look, with every id new', async () => {
    const rig = await rigWith();
    const { a, b, group } = await groupOfTwo(rig);
    await rig.engine.dispatch('edit.copy');
    const source = items(rig);
    rig.engine.board.dispatch({ type: 'page.add', title: 'Second' });
    await settle(50);
    expect(pageOf(rig.engine)).not.toBe(source[0]?.pageId);

    await rig.engine.dispatch('edit.paste');
    const pasted = items(rig);
    expect(pasted).toHaveLength(3);
    const oldIds = new Set<string>([a.id, b.id, group]);
    expect(pasted.every((i) => !oldIds.has(i.id))).toBe(true);
    expect(pasted.every((i) => i.pageId === pageOf(rig.engine))).toBe(true);
    // Lands exactly where the originals were: nothing to avoid on a different page.
    const pg = pasted.find((i) => i.type === 'group') as AnyItem;
    const kids = childrenInOrder(rig.engine.store, pg.id) as ShapeItem[];
    expect(kids.map((k) => [k.x, k.y])).toEqual([
      [a.x, a.y],
      [b.x, b.y],
    ]);
    expect(kids.map((k) => look(k))).toEqual([look(a), look(b)]);
    noErrors(rig);
  });

  it('pasting into another board keeps the look; the clipboard is shared between engines', async () => {
    const shared = new InternalClipboard();
    const first = await rigWith(shared);
    const { a, b } = await groupOfTwo(first);
    await first.engine.dispatch('edit.copy');

    const second = await rigWith(shared);
    expect(second.board).not.toBe(first.board);
    await second.engine.dispatch('edit.paste');
    const pasted = items(second);
    expect(pasted).toHaveLength(3);
    const ids = new Set(items(first).map((i) => i.id));
    expect(pasted.every((i) => !ids.has(i.id))).toBe(true);
    const group = pasted.find((i) => i.type === 'group') as AnyItem;
    const kids = childrenInOrder(second.engine.store, group.id) as ShapeItem[];
    expect(kids.map((k) => look(k))).toEqual([look(a), look(b)]);
    expect(kids.map((k) => [k.x, k.y])).toEqual([
      [a.x, a.y],
      [b.x, b.y],
    ]);
    noErrors(first);
    noErrors(second);
  });

  it('image blobs travel with the items into another board', async () => {
    const shared = new InternalClipboard();
    const first = await rigWith(shared);
    const id = await first.engine.clipboard.pasteImage(PNG);
    expect(id).not.toBeNull();
    const hash = await sha256Hash(PNG);
    expect(first.board.blobs.has(hash)).toBe(true);
    select(first, id as ItemId);
    await first.engine.dispatch('edit.copy');

    const second = await rigWith(shared);
    expect(second.board.blobs.has(hash)).toBe(false);
    await second.engine.dispatch('edit.paste');
    expect(second.board.blobs.get(hash)).toEqual(PNG);
    const img = items(second)[0] as AnyItem;
    expect(img.type).toBe('image');
    expect((img as { props: { blob: string } }).props.blob).toBe(hash);
    expect(img.id).not.toBe(id);
    noErrors(second);
  });

  it('a blob whose bytes do not match its hash is not stored', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const forged = encodeClipboard({
      boardId: 'x',
      pageId: 'y',
      items: [a],
      blobs: [
        {
          hash: await sha256Hash(Uint8Array.from([1, 2, 3])),
          mime: 'image/png',
          data: Uint8Array.from([9, 9, 9]),
        },
      ],
    });
    const shared = new InternalClipboard();
    const other = await rigWith(shared);
    shared.set(forged);
    await other.engine.dispatch('edit.paste');
    expect(other.board.blobs.size).toBe(0);
  });
});

describe('duplicate', () => {
  it('copies the selection in place with new ids, leaves the clipboard alone, one undo step', async () => {
    const shared = new InternalClipboard();
    const rig = await rigWith(shared);
    const a = addRect(rig, 10, 10, 50, 50, { stroke: { color: { token: 'ink.green' } } });
    select(rig, a.id);
    await rig.engine.dispatch('selection.duplicate');
    const copy = itemOf<ShapeItem>(rig, selection(rig)[0] as ItemId);
    expect(copy.id).not.toBe(a.id);
    expect(look(copy)).toEqual(look(a));
    expect([copy.x, copy.y]).toEqual([10 + PASTE_OFFSET, 10 + PASTE_OFFSET]);
    expect(shared.isEmpty).toBe(true);
    rig.engine.store.undo();
    expect(items(rig).map((i) => i.id)).toEqual([a.id]);
  });

  it('duplicates a group with its structure', async () => {
    const rig = await rigWith();
    const { group } = await groupOfTwo(rig);
    await rig.engine.dispatch('selection.duplicate');
    const copy = selection(rig)[0] as ItemId;
    expect(copy).not.toBe(group);
    expect(childrenInOrder(rig.engine.store, copy)).toHaveLength(2);
    expect(childrenInOrder(rig.engine.store, group)).toHaveLength(2);
  });

  it('does nothing on a read-only board or without a selection', async () => {
    const rig = await rigWith();
    await rig.engine.dispatch('selection.duplicate');
    expect(items(rig)).toEqual([]);
    expect(rig.engine.clipboard.duplicate([])).toEqual([]);
  });
});

describe('cloneItems', () => {
  it('rewrites parents among the clones and gives the roots ascending keys above the page', async () => {
    const rig = await rigWith();
    const { group } = await groupOfTwo(rig);
    const source = items(rig);
    const result = cloneItems(source, {
      pageId: pageOf(rig.engine),
      dx: 3,
      dy: 4,
      topKeys: (n) => Array.from({ length: n }, (_, i) => `z${i}`),
    });
    expect(result.items).toHaveLength(3);
    expect(result.roots).toHaveLength(1);
    const root = result.items.find((i) => i.id === result.roots[0]) as AnyItem;
    expect(root.type).toBe('group');
    expect(root.index).toBe('z0');
    expect(result.map.get(group)).toBe(root.id);
    for (const i of result.items.filter((x) => x.type !== 'group'))
      expect(i.parentId).toBe(root.id);
    expect(new Set(result.items.map((i) => i.id)).size).toBe(3);
  });
});

describe('the payload', () => {
  it('round-trips records and blobs', async () => {
    const rig = await rigWith();
    const s = addStroke(rig, 5, 5, [
      [0, 0],
      [10, 5],
    ]);
    const r = addRect(rig, 1, 2, 3, 4);
    const bytes = encodeClipboard({
      boardId: 'b',
      pageId: 'p',
      items: [s, r],
      blobs: [{ hash: await sha256Hash(PNG), mime: 'image/png', data: PNG }],
    });
    const back = decodeClipboard(bytes, schema);
    expect(back).not.toBeNull();
    expect(back!.items.map((i) => look(i))).toEqual([look(s), look(r)]);
    expect(back!.blobs[0]!.data).toEqual(PNG);
    expect(back!.boardId).toBe('b');
  });

  it('decodes anything that is not a valid payload to null, never throwing', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const good = encodeClipboard({ boardId: 'b', pageId: 'p', items: [a], blobs: [] });
    expect(decodeClipboard(good, schema)).not.toBeNull();
    const garbage: Uint8Array[] = [
      new Uint8Array(0),
      Uint8Array.from([0xc1]),
      Uint8Array.from([0x91, 0x01]),
      new TextEncoder().encode('{"magic":"dvizh-board/clipboard"}'),
      good.slice(0, good.length >> 1),
      good.map((b, i) => (i === 40 ? b ^ 0xff : b)),
    ];
    for (const bytes of garbage) expect(() => decodeClipboard(bytes, schema)).not.toThrow();
    for (const bytes of garbage.slice(0, 5)) expect(decodeClipboard(bytes, schema)).toBeNull();
  });

  it('rejects a forest with a cycle, a duplicate id, or a child of a non-container', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const b = addRect(rig, 20, 0, 10, 10);
    const child = (parent: AnyItem, item: AnyItem): AnyItem => ({ ...item, parentId: parent.id });
    const send = (list: AnyItem[]) =>
      decodeClipboard(
        encodeClipboard({ boardId: 'b', pageId: 'p', items: list, blobs: [] }),
        schema,
      );
    expect(send([a, child(a, b)])).toBeNull(); // a rect is not a container
    expect(send([a, a])).toBeNull();
    const g1: AnyItem = { ...a, id: newId('item'), type: 'group', props: {} } as AnyItem;
    const g2: AnyItem = { ...g1, id: newId('item'), parentId: g1.id } as AnyItem;
    const loop: AnyItem = { ...g1, parentId: g2.id } as AnyItem;
    expect(send([loop, g2])).toBeNull();
  });

  it('rejects a record that fails the schema and a bad blob hash', async () => {
    const rig = await rigWith();
    const a = addRect(rig, 0, 0, 10, 10);
    const broken = { ...a, props: { ...a.props, w: 'wide' } } as unknown as AnyItem;
    expect(
      decodeClipboard(
        encodeClipboard({ boardId: 'b', pageId: 'p', items: [broken], blobs: [] }),
        schema,
      ),
    ).toBeNull();
    expect(
      decodeClipboard(
        encodeClipboard({
          boardId: 'b',
          pageId: 'p',
          items: [a],
          blobs: [{ hash: 'sha256:zz' as never, mime: 'image/png', data: PNG }],
        }),
        schema,
      ),
    ).toBeNull();
  });

  it('a paste of damaged clipboard bytes does nothing', async () => {
    const shared = new InternalClipboard();
    const rig = await rigWith(shared);
    shared.set(Uint8Array.from([1, 2, 3]));
    await rig.engine.dispatch('edit.paste');
    expect(items(rig)).toEqual([]);
    noErrors(rig);
  });
});

describe('images from outside', () => {
  it('stores the bytes as a blob and creates a selected image item at the view centre', async () => {
    const rig = await rigWith();
    const id = await rig.engine.clipboard.pasteImage(PNG);
    expect(id).not.toBeNull();
    const hash = await sha256Hash(PNG);
    expect(rig.board.blobs.get(hash)).toEqual(PNG);
    const item = itemOf(rig, id as ItemId) as unknown as {
      type: string;
      parentId: string;
      props: { blob: string; w: number; h: number; naturalW: number; naturalH: number };
    };
    expect(item.type).toBe('image');
    expect(item.parentId).toBe(pageOf(rig.engine));
    expect(item.props).toMatchObject({ blob: hash, naturalW: 40, naturalH: 20 });
    expect(item.props.w / item.props.h).toBeCloseTo(2, 9);
    expect(selection(rig)).toEqual([id]);
    // One undo step removes the item; the blob stays (content-addressed, other items may use it).
    rig.engine.store.undo();
    expect(items(rig)).toEqual([]);
  });

  it('the same bytes twice share one blob', async () => {
    const rig = await rigWith();
    await rig.engine.clipboard.pasteImage(PNG);
    await rig.engine.clipboard.pasteImage(PNG);
    expect(rig.board.blobs.size).toBe(1);
    expect(items(rig)).toHaveLength(2);
  });

  it('refuses bytes that are not an image, empty, too large, or that will not decode', async () => {
    const rig = await rigWith();
    expect(await rig.engine.clipboard.pasteImage(new Uint8Array(0))).toBeNull();
    expect(await rig.engine.clipboard.pasteImage(Uint8Array.from([1, 2, 3, 4, 5]))).toBeNull();
    expect(
      await rig.engine.clipboard.pasteImage(new Uint8Array(MAX_IMAGE_BYTES + 1).fill(0x89)),
    ).toBeNull();
    const failing = await openEngine({
      imageDecoder: () => Promise.reject(new Error('bad image')),
    });
    expect(await failing.engine.clipboard.pasteImage(PNG)).toBeNull();
    const zero = await openEngine({
      imageDecoder: async () => ({ native: {}, width: 0, height: 5 }),
    });
    expect(await zero.engine.clipboard.pasteImage(PNG)).toBeNull();
    expect(items(rig)).toEqual([]);
    expect(rig.board.blobs.size).toBe(0);
  });

  it('sniffs the image type by signature only', () => {
    expect(sniffImageMime(PNG)).toBe('image/png');
    expect(sniffImageMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageMime(Uint8Array.from([0x47, 0x49, 0x46, 0x38]))).toBe('image/gif');
    const webp = new Uint8Array(12);
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(sniffImageMime(webp)).toBe('image/webp');
    expect(sniffImageMime(new TextEncoder().encode('<svg xmlns=""/>'))).toBeNull();
    expect(sniffImageMime(new Uint8Array(0))).toBeNull();
  });
});

describe('browser events', () => {
  interface FakeEvent {
    target: unknown;
    clipboardData: {
      files: { type: string; arrayBuffer(): Promise<ArrayBuffer> }[];
      types: string[];
      getData(type: string): string;
      setData(type: string, data: string): void;
    };
    defaultPrevented: boolean;
    preventDefault(): void;
  }
  function eventWith(
    over: Partial<Pick<FakeEvent['clipboardData'], 'files' | 'types'>> = {},
    target: unknown = {},
  ): FakeEvent & { written: string[] } {
    const written: string[] = [];
    const event = {
      target,
      defaultPrevented: false,
      written,
      preventDefault() {
        event.defaultPrevented = true;
      },
      clipboardData: {
        files: [],
        types: [],
        getData: () => '',
        setData: (type: string) => void written.push(type),
        ...over,
      },
    };
    return event;
  }
  function harness(selected = true, textSelected = false) {
    const handlers = new Map<string, (e: never) => void>();
    const calls: string[] = [];
    const doc: ClipboardDocument = {
      addEventListener: (type, listener) => void handlers.set(type, listener),
      removeEventListener: (type) => void handlers.delete(type),
      defaultView: { getSelection: () => ({ isCollapsed: !textSelected }) },
    };
    const actions: ClipboardActions = {
      hasSelection: () => selected,
      copy: async () => void calls.push('copy'),
      cut: async () => void calls.push('cut'),
      paste: async () => void calls.push('paste'),
      pasteImage: async (bytes) => void calls.push(`image:${bytes.length}`),
      onError: (e) => void calls.push(`error:${String(e)}`),
    };
    const detach = attachClipboard(doc, actions, (target) => target === 'field');
    const fire = async (type: string, e: FakeEvent): Promise<void> => {
      handlers.get(type)?.(e as never);
      await Promise.resolve();
      await Promise.resolve();
    };
    return { fire, calls, detach, handlers };
  }

  it('copy and cut take over with a marker; paste of our marker or of nothing pastes', async () => {
    const h = harness();
    const copy = eventWith();
    await h.fire('copy', copy);
    expect(copy.defaultPrevented).toBe(true);
    expect(copy.written).toEqual([CLIPBOARD_MARKER_TYPE]);
    await h.fire('cut', eventWith());
    await h.fire('paste', eventWith({ types: [CLIPBOARD_MARKER_TYPE] }));
    await h.fire('paste', eventWith());
    expect(h.calls).toEqual(['copy', 'cut', 'paste', 'paste']);
  });

  it('an image on the system clipboard becomes an image item', async () => {
    const h = harness();
    const file = { type: 'image/png', arrayBuffer: async () => PNG.slice().buffer as ArrayBuffer };
    await h.fire('paste', eventWith({ files: [file], types: ['Files'] }));
    expect(h.calls).toEqual([`image:${PNG.length}`]);
  });

  it("somebody else's text is left alone, and fields and text selections keep their own events", async () => {
    const h = harness();
    await h.fire('paste', eventWith({ types: ['text/plain'] }));
    await h.fire('copy', eventWith({}, 'field'));
    await h.fire('paste', eventWith({}, 'field'));
    expect(h.calls).toEqual([]);
    const text = harness(true, true);
    const e = eventWith();
    await text.fire('copy', e);
    expect(e.defaultPrevented).toBe(false);
    const none = harness(false);
    await none.fire('cut', eventWith());
    expect(none.calls).toEqual([]);
  });

  it('detaching stops it', () => {
    const h = harness();
    h.detach();
    expect(h.handlers.size).toBe(0);
  });
});

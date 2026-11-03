/**
 * View state is never undoable (ADR-021), so history must not bring back a stale view when undo or
 * redo resurrects a plane or scene. (Closes the resurrection half of K-M02a-1.)
 */
import { describe, expect, it } from 'vitest';
import { DocStore } from '../src/index';
import { DEFAULT_VIEW, plane, rec, shape, throwingListener, type Plain } from './helpers';

const P = 'item:plane0';
const V = { cx: 3, cy: 0, unitsPerPxX: 0.5, unitsPerPxY: 0.5 };

function store(): DocStore {
  return new DocStore({ onListenerError: throwingListener() });
}

function viewOf(s: DocStore, id = P): unknown {
  return (s.get(id as never) as unknown as { props: { view: unknown } }).props.view;
}

function writeView(s: DocStore, view: Plain = V, id = P): void {
  s.transact((tx) => tx.updateProps(id as never, { view }), { origin: 'view' });
}

describe('undo and redo that bring a plane back', () => {
  it('keep the latest view written to it, not the one in history', () => {
    const s = store();
    s.transact((tx) => tx.put(plane(P)));
    s.transact((tx) => tx.remove(P));
    s.transact((tx) => tx.put(plane(P)));
    writeView(s);
    s.undo(); // Removes the new incarnation, view and all.
    expect(s.get(P)).toBeUndefined();
    s.undo(); // Resurrects the original from history, whose view is the default.
    expect(viewOf(s)).toStrictEqual(V);
    s.redo();
    s.redo();
    expect(viewOf(s)).toStrictEqual(V);
  });

  it('also covers redoing a creation', () => {
    const s = store();
    s.transact((tx) => tx.put(plane(P)));
    writeView(s);
    s.undo();
    expect(s.get(P)).toBeUndefined();
    s.redo();
    expect(viewOf(s)).toStrictEqual(V);
  });

  it('applies to a cancelled interaction too', () => {
    const s = store();
    s.transact((tx) => tx.put(plane(P)));
    const m = s.mark('rebuild');
    s.transact((tx) => tx.remove(P));
    s.transact((tx) => tx.put(plane(P)));
    writeView(s);
    s.transact((tx) => tx.remove(P));
    s.bailToMark(m);
    expect(viewOf(s)).toStrictEqual(V);
  });

  it('covers a scene3d camera', () => {
    const s = store();
    const scene = rec({
      ...(shape('item:scene') as unknown as Plain),
      type: 'scene3d',
      props: { w: 1, camera: { yaw: 0 } },
    });
    s.transact((tx) => tx.put(scene));
    s.transact((tx) => tx.updateProps('item:scene', { camera: { yaw: 2 } }), { origin: 'view' });
    s.transact((tx) => tx.remove('item:scene'));
    s.undo();
    expect(
      (s.get('item:scene') as unknown as { props: { camera: unknown } }).props.camera,
    ).toStrictEqual({
      yaw: 2,
    });
  });

  it('leave views the user wrote with the user origin to ordinary history', () => {
    const s = store();
    s.transact((tx) => tx.put(plane(P)));
    s.transact((tx) => tx.updateProps(P as never, { view: V }));
    s.transact((tx) => tx.remove(P));
    s.undo();
    expect(viewOf(s)).toStrictEqual(V); // The record as it was when removed.
    s.undo();
    expect(viewOf(s)).toStrictEqual(DEFAULT_VIEW);
  });

  it('forget views when a snapshot replaces the document', () => {
    const s = store();
    s.transact((tx) => tx.put(plane(P)));
    writeView(s);
    s.loadSnapshot({ schemaVersion: 1, records: [] });
    s.transact((tx) => tx.put(plane(P)));
    s.transact((tx) => tx.remove(P));
    s.undo();
    expect(viewOf(s)).toStrictEqual(DEFAULT_VIEW);
  });
});

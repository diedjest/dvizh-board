/**
 * The DOM side of the clipboard: the browser's `copy`, `cut` and `paste` events (which Ctrl+C,
 * Ctrl+X and Ctrl+V, the Edit menu and a touch keyboard all raise) are routed to the engine.
 *
 * The items themselves travel on the internal clipboard (`payload.ts`); a copy or cut writes only a
 * marker type to the system clipboard so that a later paste can tell the internal clipboard is
 * still the newest thing copied. Paste looks at the system clipboard first: an image on it (a
 * screenshot, a picture copied from a web page or a file manager) becomes an image item; the
 * marker, or an empty clipboard, pastes the internal clipboard; anything else is somebody else's
 * data and is left alone. Events aimed at a text field belong to the field, and a text selection
 * on the page is left to the browser.
 */
import { isEditableElement } from '../input/dom';

/** The type the copy event writes to the system clipboard, to say "the internal clipboard is current". */
export const CLIPBOARD_MARKER_TYPE = 'application/x-dvizh-board';

/** The parts of a clipboard event the router uses. */
interface ClipboardEventLike {
  readonly target: unknown;
  readonly clipboardData: {
    readonly files: ArrayLike<{ readonly type: string; arrayBuffer(): Promise<ArrayBuffer> }>;
    readonly types?: ArrayLike<string>;
    getData(type: string): string;
    setData(type: string, data: string): void;
  } | null;
  preventDefault(): void;
}

export interface ClipboardDocument {
  addEventListener(type: string, listener: (event: never) => void): void;
  removeEventListener(type: string, listener: (event: never) => void): void;
  /** `window.getSelection()`: used to leave a text selection alone. */
  readonly defaultView?: { getSelection(): { isCollapsed: boolean } | null } | null;
}

export interface ClipboardActions {
  /** True when something is selected that copy would take. */
  hasSelection(): boolean;
  copy(): Promise<unknown>;
  cut(): Promise<unknown>;
  paste(): Promise<unknown>;
  pasteImage(bytes: Uint8Array): Promise<unknown>;
  onError(error: unknown): void;
}

/** Starts routing clipboard events on `doc`. Returns the function that stops it. */
export function attachClipboard(
  doc: ClipboardDocument,
  actions: ClipboardActions,
  isEditable: (target: unknown) => boolean = isEditableElement,
): () => void {
  const textSelected = (): boolean => doc.defaultView?.getSelection()?.isCollapsed === false;
  const run = (work: Promise<unknown>): void => {
    work.catch((error: unknown) => actions.onError(error));
  };
  const mark = (event: ClipboardEventLike): void => {
    try {
      event.clipboardData?.setData(CLIPBOARD_MARKER_TYPE, '1');
    } catch {
      // The internal clipboard still has the copy; only the "is it current" signal is lost.
    }
  };

  const onCopy = (event: ClipboardEventLike): void => {
    if (isEditable(event.target) || textSelected() || !actions.hasSelection()) return;
    event.preventDefault();
    mark(event);
    run(actions.copy());
  };
  const onCut = (event: ClipboardEventLike): void => {
    if (isEditable(event.target) || textSelected() || !actions.hasSelection()) return;
    event.preventDefault();
    mark(event);
    run(actions.cut());
  };
  const onPaste = (event: ClipboardEventLike): void => {
    if (isEditable(event.target)) return;
    event.preventDefault();
    const data = event.clipboardData;
    const image = Array.from(data?.files ?? []).find((file) => file.type.startsWith('image/'));
    if (image !== undefined) {
      run(image.arrayBuffer().then((buffer) => actions.pasteImage(new Uint8Array(buffer))));
      return;
    }
    // Our own copy wrote the marker. Anything else on the clipboard (text from another program)
    // is newer than our copy, so it is not ours to paste; text paste arrives with the text item.
    // An empty clipboard (a synthetic event, a bare Ctrl+V) pastes the internal clipboard.
    const types = Array.from(data?.types ?? []);
    const ours = types.includes(CLIPBOARD_MARKER_TYPE);
    if (ours || types.length === 0) run(actions.paste());
  };

  doc.addEventListener('copy', onCopy as unknown as (event: never) => void);
  doc.addEventListener('cut', onCut as unknown as (event: never) => void);
  doc.addEventListener('paste', onPaste as unknown as (event: never) => void);
  return () => {
    doc.removeEventListener('copy', onCopy as unknown as (event: never) => void);
    doc.removeEventListener('cut', onCut as unknown as (event: never) => void);
    doc.removeEventListener('paste', onPaste as unknown as (event: never) => void);
  };
}

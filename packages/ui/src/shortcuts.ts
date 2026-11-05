/** How shortcuts read on screen: `Ctrl+Plus` becomes the keycaps `Ctrl` and `+`. */
import { chordFromEvent, parseChord } from '@dvizh/engine';

const KEY_LABELS: Readonly<Record<string, string>> = {
  Plus: '+',
  Minus: '−',
  Escape: 'Esc',
  Delete: 'Del',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Space: 'Space',
};

/** The keycap labels of one chord, such as `['Ctrl', 'Shift', 'Z']`. Empty for text that is no chord. */
export function chordKeycaps(chord: string): string[] {
  try {
    const parsed = parseChord(chord);
    const caps: string[] = [];
    if (parsed.ctrl) caps.push('Ctrl');
    if (parsed.alt) caps.push('Alt');
    if (parsed.shift) caps.push('Shift');
    const key = parsed.key;
    caps.push(
      Object.hasOwn(KEY_LABELS, key)
        ? KEY_LABELS[key]!
        : key.length === 1
          ? key.toUpperCase()
          : key,
    );
    return caps;
  } catch {
    return [];
  }
}

/** One chord as text for a tooltip, such as `Ctrl+Shift+Z`. */
export function chordText(chord: string): string {
  return chordKeycaps(chord).join('+');
}

/** A label with its first shortcut, such as `Undo (Ctrl+Z)`; just the label when it has none. */
export function labelWithShortcut(label: string, shortcuts: readonly string[]): string {
  const first = shortcuts[0];
  if (first === undefined) return label;
  const text = chordText(first);
  return text === '' ? label : `${label} (${text})`;
}

/** The key event fields a chord is built from; a DOM `KeyboardEvent` has them all. */
export interface KeyEventLike {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

/**
 * The chord a DOM key event spells (`Ctrl+k`), or `null` for a bare modifier. It uses the
 * engine's own function, so the UI and the canvas agree, including the physical-key fallback
 * for non-Latin layouts (K-M05a-1).
 */
export function chordOfKeyEvent(e: KeyEventLike): string | null {
  return chordFromEvent({
    key: e.key,
    code: e.code,
    modifiers: { shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey },
  });
}

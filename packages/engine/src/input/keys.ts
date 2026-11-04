/**
 * Key chords: the canonical text form of a keyboard shortcut (`Ctrl+Shift+z`, `Escape`, `Ctrl+Plus`).
 *
 * A chord is zero or more of `Ctrl`, `Alt`, `Shift` in that order, then one key token. Letters are
 * lower case. `+` and `-` are spelled `Plus` and `Minus` because `+` is the separator. The Meta key
 * counts as `Ctrl`, so `Cmd+Z` on macOS is the same chord as `Ctrl+Z`.
 *
 * `Shift` is part of a chord only for letters and named keys (`Tab`, `F5`). For punctuation and
 * digits the shifted character already says it (`+` is `Shift+=` on a US keyboard), so a chord
 * built from an event leaves `Shift` out there, and a parsed chord drops it too.
 */
import type { BoardKeyEvent, Modifiers } from './types';

export interface Chord {
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly key: string;
}

const NAMED: Readonly<Record<string, string>> = {
  esc: 'Escape',
  escape: 'Escape',
  del: 'Delete',
  delete: 'Delete',
  tab: 'Tab',
  space: 'Space',
  spacebar: 'Space',
  ' ': 'Space',
  enter: 'Enter',
  return: 'Enter',
  backspace: 'Backspace',
  plus: 'Plus',
  '+': 'Plus',
  minus: 'Minus',
  '-': 'Minus',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  insert: 'Insert',
};

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS']);
const IGNORED_KEYS = new Set(['Dead', 'Unidentified', 'Process', 'Compose']);

/** True for the key tokens that are letters or named keys, where `Shift` is meaningful. */
function shiftMatters(token: string): boolean {
  // `Plus` and `Minus` are punctuation spelled out, like `.`.
  if (token === 'Plus' || token === 'Minus') return false;
  return token.length > 1 || (token >= 'a' && token <= 'z');
}

/** Normalizes one key token; `undefined` when it is not a usable key. */
function keyToken(raw: string): string | undefined {
  if (raw === '') return undefined;
  const lower = raw.toLowerCase();
  if (Object.hasOwn(NAMED, lower)) return NAMED[lower];
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
  if ([...raw].length === 1) return raw.toLowerCase();
  return undefined;
}

export class InvalidChordError extends Error {
  constructor(text: string, reason: string) {
    super(`Invalid shortcut ${JSON.stringify(text)}: ${reason}`);
    this.name = 'InvalidChordError';
  }
}

/** Parses `Ctrl+Shift+Z`, `Esc`, `Ctrl+Plus`, `.`. Throws `InvalidChordError`. */
export function parseChord(text: string): Chord {
  const parts = text.split('+').map((part) => part.trim());
  // A bare "+" splits into two empty strings; it must be written "Plus".
  if (parts.some((part) => part === ''))
    throw new InvalidChordError(text, 'empty part (write "Plus" for +)');
  let ctrl = false;
  let alt = false;
  let shift = false;
  let key: string | undefined;
  for (const [index, part] of parts.entries()) {
    const lower = part.toLowerCase();
    const isLast = index === parts.length - 1;
    if (!isLast) {
      if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'meta')
        ctrl = true;
      else if (lower === 'alt' || lower === 'option') alt = true;
      else if (lower === 'shift') shift = true;
      else throw new InvalidChordError(text, `"${part}" is not a modifier`);
    } else {
      key = keyToken(part);
    }
  }
  if (key === undefined) throw new InvalidChordError(text, 'no usable key');
  return { ctrl, alt, shift: shift && shiftMatters(key), key };
}

export function formatChord(chord: Chord): string {
  const parts: string[] = [];
  if (chord.ctrl) parts.push('Ctrl');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  parts.push(chord.key);
  return parts.join('+');
}

/** The canonical text of a chord given as text. */
export function canonicalChord(text: string): string {
  return formatChord(parseChord(text));
}

/**
 * The key token for a physical key (`KeyboardEvent.code`), for the keys shortcuts use: letters,
 * digits and the punctuation of Appendix C. `undefined` for any other code.
 */
function tokenFromCode(code: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter !== null) return letter[1]!.toLowerCase();
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit !== null) return digit[1];
  switch (code) {
    case 'Period':
      return '.';
    case 'Minus':
      return 'Minus';
    case 'Equal':
      return '=';
    default:
      return undefined;
  }
}

/**
 * True for a key that is one letter outside the Latin script (`я`, `λ`, `ש`). On such a layout
 * `key` names the layout's letter, not the shortcut's, so the physical key (`code`) decides.
 * Latin letters with accents (`é` on AZERTY) are left alone: they are what the user typed.
 */
function isNonLatinLetter(key: string): boolean {
  return [...key].length === 1 && /^\p{L}$/u.test(key) && !/^\p{Script=Latin}$/u.test(key);
}

/**
 * The chord a key-down event spells, or `null` for a bare modifier or an unusable key. On a
 * non-Latin layout the physical key (`code`) stands in for the character, so `Ctrl+Z` works on a
 * Russian keyboard where `key` is `я`.
 */
export function chordFromEvent(
  e: Pick<BoardKeyEvent, 'key' | 'modifiers'> & { readonly code?: string },
): string | null {
  if (MODIFIER_KEYS.has(e.key) || IGNORED_KEYS.has(e.key)) return null;
  const key = (isNonLatinLetter(e.key) ? tokenFromCode(e.code) : undefined) ?? keyToken(e.key);
  if (key === undefined) return null;
  const m: Modifiers = e.modifiers;
  return formatChord({
    ctrl: m.ctrl || m.meta,
    alt: m.alt,
    shift: m.shift && shiftMatters(key),
    key,
  });
}

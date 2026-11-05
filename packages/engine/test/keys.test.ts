import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  InvalidChordError,
  NO_MODIFIERS,
  canonicalChord,
  chordFromEvent,
  formatChord,
  parseChord,
  type Modifiers,
} from '../src/index';

const mods = (over: Partial<Modifiers> = {}): Modifiers => ({ ...NO_MODIFIERS, ...over });

describe('chords', () => {
  it('parses and formats the Appendix C spellings', () => {
    expect(canonicalChord('V')).toBe('v');
    expect(canonicalChord('Ctrl+Shift+Z')).toBe('Ctrl+Shift+z');
    expect(canonicalChord('Ctrl+Y')).toBe('Ctrl+y');
    expect(canonicalChord('Ctrl+Plus')).toBe('Ctrl+Plus');
    expect(canonicalChord('Ctrl+Minus')).toBe('Ctrl+Minus');
    expect(canonicalChord('Ctrl+Alt+A')).toBe('Ctrl+Alt+a');
    expect(canonicalChord('Esc')).toBe('Escape');
    expect(canonicalChord('Del')).toBe('Delete');
    expect(canonicalChord('F5')).toBe('F5');
    expect(canonicalChord('f5')).toBe('F5');
    expect(canonicalChord('.')).toBe('.');
    expect(canonicalChord('Ctrl+0')).toBe('Ctrl+0');
    expect(canonicalChord('Tab')).toBe('Tab');
    expect(canonicalChord('Shift+Tab')).toBe('Shift+Tab');
  });

  it('puts modifiers in one fixed order and treats Cmd as Ctrl', () => {
    expect(canonicalChord('Shift+Alt+Ctrl+e')).toBe('Ctrl+Alt+Shift+e');
    expect(canonicalChord('Cmd+Z')).toBe('Ctrl+z');
    expect(canonicalChord('Meta+Z')).toBe('Ctrl+z');
  });

  it('drops Shift where the character already encodes it', () => {
    expect(canonicalChord('Ctrl+Shift+Plus')).toBe('Ctrl+Plus');
    expect(canonicalChord('Shift+.')).toBe('.');
  });

  it('rejects chords it cannot read', () => {
    for (const bad of ['', '+', 'Ctrl+', 'Ctrl++', 'Foo+Z', 'Ctrl+Shift', 'Ctrl+Nope', 'ab']) {
      expect(() => parseChord(bad), JSON.stringify(bad)).toThrow(InvalidChordError);
    }
  });

  it('does not mistake object prototype names for keys', () => {
    expect(() => parseChord('constructor')).toThrow(InvalidChordError);
    expect(() => parseChord('Ctrl+__proto__')).toThrow(InvalidChordError);
  });

  it('builds the chord of a key event the same way', () => {
    expect(chordFromEvent({ key: 'z', modifiers: mods({ ctrl: true }) })).toBe('Ctrl+z');
    // Caps lock or Shift gives a capital letter; the chord is the same letter.
    expect(chordFromEvent({ key: 'Z', modifiers: mods({ ctrl: true, shift: true }) })).toBe(
      'Ctrl+Shift+z',
    );
    expect(chordFromEvent({ key: 'Z', modifiers: mods({ ctrl: true }) })).toBe('Ctrl+z');
    expect(chordFromEvent({ key: 'z', modifiers: mods({ meta: true }) })).toBe('Ctrl+z');
    // `+` is Shift+= on a US keyboard.
    expect(chordFromEvent({ key: '+', modifiers: mods({ ctrl: true, shift: true }) })).toBe(
      'Ctrl+Plus',
    );
    expect(chordFromEvent({ key: '=', modifiers: mods({ ctrl: true }) })).toBe('Ctrl+=');
    expect(chordFromEvent({ key: '-', modifiers: mods({ ctrl: true }) })).toBe('Ctrl+Minus');
    expect(chordFromEvent({ key: 'Escape', modifiers: NO_MODIFIERS })).toBe('Escape');
    expect(chordFromEvent({ key: ' ', modifiers: NO_MODIFIERS })).toBe('Space');
    expect(chordFromEvent({ key: 'F5', modifiers: NO_MODIFIERS })).toBe('F5');
    expect(chordFromEvent({ key: 'Tab', modifiers: mods({ shift: true }) })).toBe('Shift+Tab');
    expect(chordFromEvent({ key: '.', modifiers: NO_MODIFIERS })).toBe('.');
    expect(chordFromEvent({ key: '0', modifiers: mods({ ctrl: true }) })).toBe('Ctrl+0');
  });

  it('gives no chord for a bare modifier, a dead key or an unknown named key', () => {
    for (const key of [
      'Shift',
      'Control',
      'Alt',
      'Meta',
      'Dead',
      'Unidentified',
      'CapsLock',
      'Process',
      '',
    ]) {
      expect(chordFromEvent({ key, modifiers: NO_MODIFIERS }), key).toBeNull();
    }
  });

  it('formatting a parsed chord is stable (property)', () => {
    const key = fc.constantFrom(
      ...'abcdefghijklmnopqrstuvwxyz0123456789.=,;/'.split(''),
      'Plus',
      'Minus',
      'Escape',
      'Delete',
      'Tab',
      'Space',
      'F1',
      'F12',
      'ArrowUp',
    );
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.boolean(), key, (ctrl, alt, shift, k) => {
        const text = [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', k].filter(Boolean).join('+');
        const once = canonicalChord(text);
        expect(canonicalChord(once)).toBe(once);
        expect(formatChord(parseChord(once))).toBe(once);
      }),
      { numRuns: 300 },
    );
  });
});

describe('chords on a non-Latin layout', () => {
  const ctrl = mods({ ctrl: true });

  it('uses the physical key when the layout types a non-Latin letter', () => {
    // Russian (ЙЦУКЕН): Z -> я, V -> м, K -> л, H -> р, Y -> н; Period -> ю.
    expect(chordFromEvent({ key: 'я', code: 'KeyZ', modifiers: ctrl })).toBe('Ctrl+z');
    expect(chordFromEvent({ key: 'л', code: 'KeyK', modifiers: ctrl })).toBe('Ctrl+k');
    expect(chordFromEvent({ key: 'м', code: 'KeyV', modifiers: NO_MODIFIERS })).toBe('v');
    expect(
      chordFromEvent({ key: 'Я', code: 'KeyZ', modifiers: mods({ ctrl: true, shift: true }) }),
    ).toBe('Ctrl+Shift+z');
    expect(chordFromEvent({ key: 'ю', code: 'Period', modifiers: NO_MODIFIERS })).toBe('.');
    // Greek and Hebrew behave the same way.
    expect(chordFromEvent({ key: 'ζ', code: 'KeyZ', modifiers: ctrl })).toBe('Ctrl+z');
    expect(chordFromEvent({ key: 'ז', code: 'KeyZ', modifiers: ctrl })).toBe('Ctrl+z');
  });

  it('matches the registered shortcuts the same as the Latin layout', () => {
    const latin = chordFromEvent({ key: 'z', code: 'KeyZ', modifiers: ctrl });
    const russian = chordFromEvent({ key: 'я', code: 'KeyZ', modifiers: ctrl });
    expect(russian).toBe(latin);
  });

  it('leaves Latin keys alone, including accented ones and other layouts', () => {
    // Dvorak: the physical KeyZ types ';' and the physical KeyQ types "'"; `key` still wins.
    expect(chordFromEvent({ key: 'z', code: 'KeyY', modifiers: ctrl })).toBe('Ctrl+z');
    expect(chordFromEvent({ key: 'é', code: 'Digit2', modifiers: NO_MODIFIERS })).toBe('é');
    expect(chordFromEvent({ key: '.', code: 'KeyE', modifiers: NO_MODIFIERS })).toBe('.');
  });

  it('keeps the typed letter when the code says nothing usable', () => {
    expect(chordFromEvent({ key: 'я', modifiers: ctrl })).toBe('Ctrl+я');
    expect(chordFromEvent({ key: 'я', code: 'Unidentified', modifiers: ctrl })).toBe('Ctrl+я');
  });
});

import { describe, expect, it } from 'vitest';
import {
  chordKeycaps,
  chordOfKeyEvent,
  chordText,
  labelWithShortcut,
  type KeyEventLike,
} from '../src/shortcuts';

const key = (init: Partial<KeyEventLike> & Pick<KeyEventLike, 'key'>): KeyEventLike => ({
  code: '',
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...init,
});

describe('keycaps', () => {
  it('spells modifiers first and capitalizes a letter', () => {
    expect(chordKeycaps('Ctrl+Shift+z')).toEqual(['Ctrl', 'Shift', 'Z']);
    expect(chordKeycaps('Ctrl+Alt+a')).toEqual(['Ctrl', 'Alt', 'A']);
  });

  it('writes named keys as symbols', () => {
    expect(chordKeycaps('Ctrl+Plus')).toEqual(['Ctrl', '+']);
    expect(chordKeycaps('Ctrl+Minus')).toEqual(['Ctrl', '−']);
    expect(chordKeycaps('Escape')).toEqual(['Esc']);
    expect(chordKeycaps('ArrowLeft')).toEqual(['←']);
  });

  it('gives no keycaps for text that is not a chord, instead of throwing', () => {
    expect(chordKeycaps('')).toEqual([]);
    expect(chordKeycaps('Ctrl+')).toEqual([]);
    expect(chordText('Ctrl+')).toBe('');
  });

  it('adds the first shortcut to a label', () => {
    expect(labelWithShortcut('Undo', ['Ctrl+z', 'Ctrl+y'])).toBe('Undo (Ctrl+Z)');
    expect(labelWithShortcut('Undo', [])).toBe('Undo');
    expect(labelWithShortcut('Undo', ['Ctrl+'])).toBe('Undo');
  });
});

describe('chordOfKeyEvent', () => {
  it('reads a Latin key with modifiers', () => {
    expect(chordOfKeyEvent(key({ key: 'k', code: 'KeyK', ctrlKey: true }))).toBe('Ctrl+k');
  });

  it('is null for a bare modifier', () => {
    expect(chordOfKeyEvent(key({ key: 'Control', code: 'ControlLeft', ctrlKey: true }))).toBeNull();
  });

  it('falls back to the physical key on a Cyrillic layout (K-M05a-1)', () => {
    expect(chordOfKeyEvent(key({ key: 'л', code: 'KeyK', ctrlKey: true }))).toBe('Ctrl+k');
  });
});

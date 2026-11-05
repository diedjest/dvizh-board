/**
 * Command palette search: pure, so it is unit and property tested without a DOM.
 *
 * A query is split into words. A command matches when every word is found in its label, in its
 * id or in its shortcut text. Better matches rank first: a label that starts with the query, then
 * words that start a word in the label, then any substring, then letters in order ("zf" finds
 * "Zoom to fit"). Ties keep the registry order, so the list is stable while typing.
 */

export interface PaletteEntry {
  readonly id: string;
  /** Translated label. */
  readonly label: string;
  /** Shortcuts as display text, for example `Ctrl+Z`, searched along with the label. */
  readonly shortcuts: readonly string[];
  /** The first shortcut as a canonical chord, for drawing its keycaps; `null` when it has none. */
  readonly chord: string | null;
  readonly enabled: boolean;
}

export interface PaletteMatch {
  readonly entry: PaletteEntry;
  /** Lower is better. */
  readonly score: number;
}

function normalize(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** True when the letters of `needle` appear in `haystack` in order. */
export function isSubsequence(needle: string, haystack: string): boolean {
  let at = 0;
  for (const char of needle) {
    at = haystack.indexOf(char, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
}

function wordStarts(label: string): string[] {
  return label.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');
}

/** Score of one query word against one entry; `null` when it does not match. */
function scoreWord(word: string, label: string, id: string, shortcuts: string): number | null {
  if (label.startsWith(word)) return 0;
  if (wordStarts(label).some((start) => start.startsWith(word))) return 1;
  if (label.includes(word)) return 2;
  if (shortcuts.includes(word)) return 3;
  if (id.includes(word)) return 4;
  if (word.length >= 2 && isSubsequence(word, label)) return 5;
  return null;
}

/** The entries that match `query`, best first. An empty query returns every entry in order. */
export function searchPalette(entries: readonly PaletteEntry[], query: string): PaletteMatch[] {
  const words = normalize(query)
    .split(/\s+/u)
    .filter((word) => word !== '');
  const matches: { match: PaletteMatch; index: number }[] = [];
  entries.forEach((entry, index) => {
    if (words.length === 0) {
      matches.push({ match: { entry, score: 0 }, index });
      return;
    }
    const label = normalize(entry.label);
    const id = normalize(entry.id);
    const shortcuts = normalize(entry.shortcuts.join(' '));
    let total = 0;
    for (const word of words) {
      const score = scoreWord(word, label, id, shortcuts);
      if (score === null) return;
      total += score;
    }
    matches.push({ match: { entry, score: total }, index });
  });
  matches.sort((a, b) => {
    // Commands that can run now come before the ones that cannot, at equal score.
    if (a.match.score !== b.match.score) return a.match.score - b.match.score;
    if (a.match.entry.enabled !== b.match.entry.enabled) return a.match.entry.enabled ? -1 : 1;
    return a.index - b.index;
  });
  return matches.map((m) => m.match);
}

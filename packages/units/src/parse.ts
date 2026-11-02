import type { AnyUnit, AngleUnit, LengthUnit, Quantity } from './units';

/**
 * Text -> Quantity.
 *
 * Grammar (whitespace is free between tokens; unit matching is case-insensitive):
 *
 *   quantity := sign? product ('/' atom)? unit?
 *   product  := atom (('*' | '×' | '·')? atom)*     implicit product only before π or √
 *   atom     := number | 'π' | 'pi' | ('√' | 'sqrt') (number | '(' number ')')
 *   unit     := symbol (('^' | '') ('2' | '3'))?    '²' and '³' are normalised to 2 and 3
 *
 * The denominator is a single atom, so "1/2π" is rejected rather than guessed at.
 * A decimal comma is accepted ("2,5 cm"), except when exactly three digits follow it
 * ("1,000 m", "2,500 cm"): that shape is a thousands separator in many locales, so it is
 * rejected instead of silently read as 1 or 2.5. Write "1.000" or "1000" for such values.
 * This is a hand-written scanner: user text is never passed to eval or a regex-built expression.
 */

const BASE_UNIT_ALIASES: ReadonlyMap<string, LengthUnit | AngleUnit> = new Map<
  string,
  LengthUnit | AngleUnit
>([
  ['mm', 'mm'],
  ['cm', 'cm'],
  ['dm', 'dm'],
  ['m', 'm'],
  ['km', 'km'],
  ['in', 'in'],
  ['inch', 'in'],
  ['inches', 'in'],
  ['ft', 'ft'],
  ['foot', 'ft'],
  ['feet', 'ft'],
  ['unit', 'unit'],
  ['units', 'unit'],
  ['rad', 'rad'],
  ['radian', 'rad'],
  ['radians', 'rad'],
  ['deg', 'deg'],
  ['degree', 'deg'],
  ['degrees', 'deg'],
  ['°', 'deg'],
  ['grad', 'grad'],
  ['grads', 'grad'],
  ['gon', 'grad'],
  ['gradian', 'grad'],
  ['gradians', 'grad'],
  ['turn', 'turn'],
  ['turns', 'turn'],
]);

const NUMBER_RE = /(?:\d+(?:\.\d*|,(?!\d{3}(?!\d))\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const UNIT_RE = /^(°|[a-z]+)(?:\s*\^\s*([23])|([23]))?$/;
const IS_LETTER = /[A-Za-z]/;

interface Scan {
  value: number;
  end: number;
}

function skipWs(src: string, i: number): number {
  let j = i;
  while (j < src.length && /\s/.test(src.charAt(j))) j++;
  return j;
}

function scanNumber(src: string, i: number): Scan | null {
  NUMBER_RE.lastIndex = i;
  const m = NUMBER_RE.exec(src);
  if (m === null) return null;
  const value = Number(m[0].replace(',', '.'));
  return Number.isFinite(value) ? { value, end: i + m[0].length } : null;
}

function startsSymbolic(src: string, i: number): boolean {
  const c = src.charAt(i);
  if (c === 'π' || c === '√') return true;
  const word = src.slice(i, i + 4).toLowerCase();
  if (word === 'sqrt') return true;
  return word.startsWith('pi') && !IS_LETTER.test(src.charAt(i + 2));
}

function scanAtom(src: string, i: number): Scan | null {
  const c = src.charAt(i);
  if (c === 'π') return { value: Math.PI, end: i + 1 };
  let radicalEnd = -1;
  if (c === '√') radicalEnd = i + 1;
  else if (src.slice(i, i + 4).toLowerCase() === 'sqrt') radicalEnd = i + 4;
  if (radicalEnd >= 0) {
    let j = skipWs(src, radicalEnd);
    const paren = src.charAt(j) === '(';
    if (paren) j = skipWs(src, j + 1);
    const n = scanNumber(src, j);
    if (n === null) return null;
    let end = n.end;
    if (paren) {
      end = skipWs(src, end);
      if (src.charAt(end) !== ')') return null;
      end++;
    }
    return { value: Math.sqrt(n.value), end };
  }
  if (src.slice(i, i + 2).toLowerCase() === 'pi' && !IS_LETTER.test(src.charAt(i + 2))) {
    return { value: Math.PI, end: i + 2 };
  }
  return scanNumber(src, i);
}

function scanValue(src: string, start: number): Scan | null {
  let i = skipWs(src, start);
  let sign = 1;
  const s = src.charAt(i);
  if (s === '+' || s === '-' || s === '−') {
    if (s !== '+') sign = -1;
    i = skipWs(src, i + 1);
  }
  const first = scanAtom(src, i);
  if (first === null) return null;
  let value = first.value;
  i = first.end;
  for (;;) {
    const j = skipWs(src, i);
    const c = src.charAt(j);
    let next: Scan | null;
    if (c === '*' || c === '×' || c === '·') {
      next = scanAtom(src, skipWs(src, j + 1));
      if (next === null) return null;
    } else if (startsSymbolic(src, j)) {
      next = scanAtom(src, j);
      if (next === null) return null;
    } else {
      break;
    }
    value *= next.value;
    i = next.end;
  }
  const j = skipWs(src, i);
  const d = src.charAt(j);
  if (d === '/' || d === '÷') {
    const den = scanAtom(src, skipWs(src, j + 1));
    if (den === null || den.value === 0) return null;
    value /= den.value;
    i = den.end;
  }
  value *= sign;
  return Number.isFinite(value) ? { value, end: i } : null;
}

function resolveUnit(token: string): AnyUnit | null {
  const m = UNIT_RE.exec(token.toLowerCase());
  if (m === null) return null;
  const base = BASE_UNIT_ALIASES.get(m[1] ?? '');
  if (base === undefined) return null;
  const power = m[2] ?? m[3];
  if (power === undefined) return base;
  if (base === 'rad' || base === 'deg' || base === 'grad' || base === 'turn') return null;
  return `${base}${power === '2' ? '²' : '³'}`;
}

/**
 * Parses "5 cm", "2.5in", "30°", "π/6 rad", "100 grad", "3√2 m", "-1/2 ft", "4 cm²".
 * Returns null for anything else, including a bare number. A bare number (or bare "π/6")
 * is accepted only when `defaultUnit` is supplied, which is then used as its unit.
 */
export function parseQuantity(text: string, defaultUnit?: AnyUnit): Quantity | null {
  if (typeof text !== 'string') return null;
  const src = text.normalize('NFKC').trim();
  if (src === '') return null;
  const scanned = scanValue(src, 0);
  if (scanned === null) return null;
  const rest = src.slice(scanned.end).trim();
  if (rest === '')
    return defaultUnit === undefined ? null : { value: scanned.value, unit: defaultUnit };
  const unit = resolveUnit(rest);
  return unit === null ? null : { value: scanned.value, unit };
}

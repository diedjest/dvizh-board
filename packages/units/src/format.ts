import { recognizeExact, type RecognizeOpts } from './recognize';
import { unitSymbol, type Quantity } from './units';

/**
 * Quantity -> text.
 *
 * `decimal` prints the float rounded to `precision` places. `fraction`, `pi`, `surd` and
 * `exact` print an exact-looking closed form (3/4, 3π/4, 3√2) when, and only when, the
 * float lies within `tolerance` of it; otherwise they fall back to decimal. This is
 * recognition from a float, not exact arithmetic: see `recognize.ts`.
 */

export type FormatStyle = 'decimal' | 'fraction' | 'pi' | 'surd' | 'exact';

export interface FormatOpts extends RecognizeOpts {
  /** Default `'decimal'`. `'exact'` tries fraction, π-multiple and surd. */
  style?: FormatStyle;
  /** Decimal places, 0..15. Default 3. Trailing zeros are trimmed. */
  precision?: number;
  /** Append the unit symbol. Default true. */
  showUnit?: boolean;
}

export function formatNumber(value: number, opts: FormatOpts = {}): string {
  if (Number.isNaN(value)) return 'NaN';
  if (!Number.isFinite(value)) return value > 0 ? '∞' : '-∞';
  const style = opts.style ?? 'decimal';
  if (style !== 'decimal') {
    const exact = recognizeExact(value, style, opts);
    if (exact !== null) return exact;
  }
  const requested = opts.precision;
  const precision =
    requested === undefined || !Number.isFinite(requested)
      ? 3
      : Math.min(15, Math.max(0, Math.round(requested)));
  let text = value.toFixed(precision);
  if (text.includes('.') && !text.includes('e')) text = text.replace(/\.?0+$/, '');
  return /^-0$/.test(text) ? '0' : text;
}

export function formatQuantity(q: Quantity, opts: FormatOpts = {}): string {
  const text = formatNumber(q.value, opts);
  if (opts.showUnit === false) return text;
  const symbol = unitSymbol(q.unit);
  return q.unit === 'deg' ? `${text}${symbol}` : `${text} ${symbol}`;
}

/** Number formatting for the status bar. Pure, so it is unit tested. */

/** The zoom as a percentage: `1` is `100%`. */
export function formatZoom(zoom: number): string {
  if (!Number.isFinite(zoom) || zoom <= 0) return '–';
  const percent = zoom * 100;
  // Below 10% a whole number loses the difference between 2% and 2.5%.
  return `${percent < 10 ? Math.round(percent * 10) / 10 : Math.round(percent)}%`;
}

/** Decimals that tell apart points one screen pixel apart at this zoom. */
export function coordinateDecimals(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 2;
  const pixel = 1 / zoom; // world units per CSS pixel
  const digits = Math.ceil(-Math.log10(pixel)) + 1;
  return Math.min(6, Math.max(0, digits));
}

/** A world coordinate for display, with the decimals the zoom calls for and a true minus sign. */
export function formatCoordinate(value: number, zoom: number): string {
  if (!Number.isFinite(value)) return '–';
  const text = value.toFixed(coordinateDecimals(zoom));
  // `-0.00` is just `0.00`.
  const trimmed = /^-0(\.0+)?$/.test(text) ? text.slice(1) : text;
  return trimmed.replace('-', '−');
}

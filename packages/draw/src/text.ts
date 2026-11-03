/** Text and image data handed to a `DrawContext`. */

export interface FontSpec {
  /** A CSS font-family list. Never user input: drawers pass fixed or registered families. */
  readonly family: string;
  /** Size in the units of the current transform. */
  readonly size: number;
  readonly weight?: number | 'normal' | 'bold';
  readonly style?: 'normal' | 'italic';
}

export interface TextRun {
  readonly text: string;
  readonly font: FontSpec;
  /** A resolved CSS color. */
  readonly color: string;
  /** Default `left`. */
  readonly align?: 'left' | 'center' | 'right';
  /** Default `alphabetic`. */
  readonly baseline?: 'alphabetic' | 'top' | 'middle' | 'bottom';
  /** The text is squeezed horizontally to fit when set. */
  readonly maxWidth?: number;
}

/**
 * An image a backend can paint. The pixels are backend-native and live in `_native` (for Canvas 2D
 * an `ImageBitmap` or another `CanvasImageSource`), set by whoever loads the image. Without
 * `_native` the image is not ready and a backend draws nothing; item drawers own placeholders.
 */
export interface ImageRef {
  /** Stable identity, the blob hash for stored images. */
  readonly key: string;
  /** Natural size in pixels. `crop` rectangles are in these pixels. */
  readonly width: number;
  readonly height: number;
  _native?: unknown;
}

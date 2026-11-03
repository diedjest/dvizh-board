/**
 * Size and device-pixel-ratio observation for the render container.
 *
 * `ResizeObserver` reports the layout size, and in Chromium also the element's exact footprint in
 * device pixels (`devicePixelContentBoxSize`), which is what a crisp canvas needs at fractional
 * ratios such as 1.5. The ratio itself changes when the window moves between displays or the user
 * zooms the page; a media query on `resolution` reports that where the observer does not.
 */
import type { DevicePixelSize } from './viewport';

export interface SizeSample {
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly dpr: number;
  /** Present when the browser measured the device-pixel footprint. */
  readonly devicePixels?: DevicePixelSize;
}

export type SizeListener = (sample: SizeSample) => void;

function readDevicePixels(entry: ResizeObserverEntry): DevicePixelSize | undefined {
  const box = entry.devicePixelContentBoxSize?.[0];
  return box === undefined ? undefined : { width: box.inlineSize, height: box.blockSize };
}

/**
 * Calls `listener` whenever the element's size or the window's device pixel ratio changes. It does
 * NOT call it for the initial state; read that with `measure`. Returns a disposer.
 */
export function observeSize(element: HTMLElement, listener: SizeListener): () => void {
  const view = element.ownerDocument.defaultView;
  if (view === null) return () => undefined;

  let latest: SizeSample = measure(element);
  let disposed = false;
  const emit = (sample: SizeSample): void => {
    if (disposed) return;
    latest = sample;
    listener(sample);
  };

  const observer = new view.ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (entry === undefined) return;
    const content = entry.contentBoxSize[0];
    const devicePixels = readDevicePixels(entry);
    emit({
      cssWidth: content?.inlineSize ?? entry.contentRect.width,
      cssHeight: content?.blockSize ?? entry.contentRect.height,
      dpr: view.devicePixelRatio,
      ...(devicePixels === undefined ? {} : { devicePixels }),
    });
  });
  try {
    observer.observe(element, { box: 'device-pixel-content-box' });
  } catch {
    // Browsers without the device-pixel box throw; the content box still reports layout changes.
    observer.observe(element);
  }

  // A ratio change re-arms a one-shot media query for the new ratio.
  let query: MediaQueryList | undefined;
  const onRatioChange = (): void => {
    watchRatio();
    // The observer's device-pixel size is stale for the new ratio; recompute from layout size.
    emit({ cssWidth: latest.cssWidth, cssHeight: latest.cssHeight, dpr: view.devicePixelRatio });
  };
  const watchRatio = (): void => {
    query?.removeEventListener('change', onRatioChange);
    query = view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`);
    query.addEventListener('change', onRatioChange, { once: true });
  };
  watchRatio();

  return () => {
    disposed = true;
    observer.disconnect();
    query?.removeEventListener('change', onRatioChange);
  };
}

/** The element's current content size and the window's ratio, without device-pixel precision. */
export function measure(element: HTMLElement): SizeSample {
  const view = element.ownerDocument.defaultView;
  const rect = element.getBoundingClientRect();
  return {
    cssWidth: element.clientWidth > 0 ? element.clientWidth : rect.width,
    cssHeight: element.clientHeight > 0 ? element.clientHeight : rect.height,
    dpr: view?.devicePixelRatio ?? 1,
  };
}

import { useCallback, useEffect, useRef, type ReactElement } from 'react';
import type { PersistenceState } from '@dvizh/engine';
import { useBoardView, useEngine, useSession, useUi } from '../context';
import { t, type MessageKey } from '../i18n';
import { formatCoordinate, formatZoom } from '../format';
import { useDispatch } from '../use-dispatch';
import { useLiveText } from '../use-live-text';
import { IconButton } from '../widgets';

const SAVE_TEXT: Record<PersistenceState, MessageKey> = {
  saved: 'board.save.saved',
  saving: 'board.save.saving',
  dirty: 'board.save.dirty',
  error: 'board.save.error',
  'read-only': 'board.save.readOnly',
  closed: 'board.save.closed',
};

function SaveStatus(): ReactElement {
  const state = useBoardView().save.state;
  return (
    <span className="dz-save" data-state={state}>
      <span className="dz-save__dot" aria-hidden="true" />
      <span role="status" data-testid="save-status" data-state={state}>
        {t(SAVE_TEXT[state])}
      </span>
    </span>
  );
}

function SnapToggle(): ReactElement {
  const dispatch = useDispatch();
  const on = useSession((state) => state.snapEnabled);
  return (
    <button
      type="button"
      className="dz-btn dz-btn--ghost"
      aria-pressed={on}
      data-testid="snap-toggle"
      data-tip={t('command.snap.toggle')}
      data-tip-side="top"
      onClick={() => dispatch('snap.toggle')}
    >
      {t('status.snap')}
    </button>
  );
}

/**
 * The world position under the pointer. It listens to the document and writes the text itself,
 * once per frame: a pointer move must not cost a React render.
 */
function CursorCoords(): ReactElement {
  const engine = useEngine();
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const none = t('status.cursorNone');
    let at: { readonly x: number; readonly y: number } | null = null;
    let frame = 0;
    const paint = (): void => {
      frame = 0;
      const host = engine.renderer.host;
      let text = none;
      if (at !== null && host !== null) {
        const box = host.getBoundingClientRect();
        const camera = engine.camera.camera;
        const world = camera.screenToWorld({ x: at.x - box.left, y: at.y - box.top });
        text = `x ${formatCoordinate(world.x, camera.zoom)}   y ${formatCoordinate(world.y, camera.zoom)}`;
      }
      if (element.textContent !== text) element.textContent = text;
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(paint);
    };
    const onMove = (event: PointerEvent): void => {
      const host = engine.renderer.host;
      const over = host !== null && event.target instanceof Node && host.contains(event.target);
      at = over ? { x: event.clientX, y: event.clientY } : null;
      schedule();
    };
    const onLeave = (): void => {
      at = null;
      schedule();
    };
    const root = document.documentElement;
    document.addEventListener('pointermove', onMove, { passive: true });
    root.addEventListener('pointerleave', onLeave);
    // Panning moves the world under a still pointer.
    const unsubscribe = engine.camera.subscribe(schedule);
    paint();
    return () => {
      document.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerleave', onLeave);
      unsubscribe();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [engine]);
  return <span ref={ref} className="dz-coords" aria-hidden="true" data-testid="cursor-coords" />;
}

function ZoomControl(): ReactElement {
  const engine = useEngine();
  const dispatch = useDispatch();
  const subscribe = useCallback(
    (changed: () => void) => engine.camera.subscribe(changed),
    [engine],
  );
  const read = useCallback(() => formatZoom(engine.camera.camera.zoom), [engine]);
  const value = useLiveText<HTMLSpanElement>(subscribe, read);
  return (
    <div className="dz-zoom" role="group" aria-label={t('status.zoom')}>
      <IconButton
        icon="minus"
        label={t('command.view.zoomOut')}
        shortcuts={engine.commands.shortcutsOf('view.zoomOut')}
        tipSide="top"
        onClick={() => dispatch('view.zoomOut')}
      />
      <button
        type="button"
        className="dz-zoom__value"
        data-tip={t('command.view.zoom100')}
        data-tip-side="top"
        data-testid="zoom-value"
        onClick={() => dispatch('view.zoom100')}
      >
        <span className="dz-sr-only">{t('status.zoom')} </span>
        <span ref={value} />
      </button>
      <IconButton
        icon="plus"
        label={t('command.view.zoomIn')}
        shortcuts={engine.commands.shortcutsOf('view.zoomIn')}
        tipSide="top"
        onClick={() => dispatch('view.zoomIn')}
      />
      <IconButton
        icon="fit"
        label={t('command.view.zoomFit')}
        shortcuts={engine.commands.shortcutsOf('view.zoomFit')}
        tipSide="top"
        onClick={() => dispatch('view.zoomFit')}
      />
    </div>
  );
}

function PageStripToggle(): ReactElement {
  const dispatch = useDispatch();
  const open = useUi((state) => state.pageStripOpen);
  return (
    <IconButton
      icon="pages"
      label={t('command.view.pageStrip')}
      pressed={open}
      tipSide="top"
      testId="page-strip-toggle"
      onClick={() => dispatch('view.pageStrip')}
    />
  );
}

export function StatusBar(): ReactElement {
  return (
    <footer className="dz-statusbar" aria-label={t('status.label')} data-testid="statusbar">
      <SaveStatus />
      <SnapToggle />
      <span className="dz-statusbar__spacer" />
      <CursorCoords />
      <span className="dz-divider" role="separator" />
      <ZoomControl />
      <PageStripToggle />
    </footer>
  );
}

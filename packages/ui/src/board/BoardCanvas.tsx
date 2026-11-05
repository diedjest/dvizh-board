import { memo, useEffect, useRef, type ReactElement } from 'react';
import { useEngine } from '../context';
import { t } from '../i18n';
import { countRender } from '../render-probe';

/**
 * The board. React renders one empty element and the engine owns everything inside it (the
 * canvases, the input listeners). It reads no state at all, so it renders once per mount: pan,
 * zoom, tool and selection changes never reach it (ARCHITECTURE.md section 14, rule 1;
 * section 8, rule 4). The camera, the zoom readout and the coordinates update outside React.
 */
export const BoardCanvas = memo(function BoardCanvas(): ReactElement {
  const engine = useEngine();
  const hostRef = useRef<HTMLDivElement>(null);

  // After every render that is committed. A test counts these; there must be none after the first.
  useEffect(() => {
    countRender('BoardCanvas');
  });

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    engine.mount(host);
    return () => engine.unmount();
  }, [engine]);

  return (
    <div
      ref={hostRef}
      className="dz-canvas"
      role="application"
      aria-label={t('board.canvas')}
      data-testid="board-canvas"
    />
  );
});

import type { ReactElement } from 'react';
import { useSession } from '../context';
import { t } from '../i18n';
import { HighlighterOptions, InkOptions } from './InkOptions';
import { toolLabel } from './ToolRail';

/**
 * Options for the active tool or the selection (ARCHITECTURE.md section 14). The pen and the
 * highlighter have theirs (`InkOptions`, `HighlighterOptions`); the other tools that have options (shapes, text) arrive with their
 * milestones, and until then the bar names the active tool and what is selected.
 */
export function ContextBar(): ReactElement {
  const activeTool = useSession((state) => state.activeTool);
  const selected = useSession((state) => state.selection.length);
  return (
    <div className="dz-contextbar" role="group" aria-label={t('context.label')}>
      <div className="dz-contextbar__pill" data-testid="context-bar">
        <span className="dz-contextbar__tool">{toolLabel(activeTool)}</span>
        {activeTool === 'pen' ? (
          <InkOptions />
        ) : activeTool === 'highlighter' ? (
          <HighlighterOptions />
        ) : (
          <span>
            {selected === 0
              ? t('context.selection.none')
              : t('context.selection.some', { count: selected })}
          </span>
        )}
      </div>
    </div>
  );
}

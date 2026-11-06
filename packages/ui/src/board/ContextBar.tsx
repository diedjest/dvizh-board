import type { ReactElement } from 'react';
import { SHAPE_TOOLS } from '@dvizh/engine';
import { useSession } from '../context';
import { t } from '../i18n';
import { HighlighterOptions, InkOptions } from './InkOptions';
import { SelectionOptions } from './SelectionOptions';
import { ShapeOptions } from './ShapeOptions';
import { toolLabel } from './ToolRail';

const SHAPE_TOOL_IDS: ReadonlySet<string> = new Set(SHAPE_TOOLS.map((tool) => tool.id));

/**
 * Options for the active tool or the selection (ARCHITECTURE.md section 14). The pen and the
 * highlighter have theirs (`InkOptions`, `HighlighterOptions`), the shape tools have
 * `ShapeOptions`, and a selection has `SelectionOptions` (style, group, arrange, lock). The tools
 * with no options of their own yet (text) get theirs with their milestones; until then the bar
 * names the active tool and what is selected.
 */
export function ContextBar(): ReactElement {
  const activeTool = useSession((state) => state.activeTool);
  const selected = useSession((state) => state.selection.length);
  const selecting = (activeTool === 'select' || activeTool === 'lasso') && selected > 0;
  return (
    <div className="dz-contextbar" role="group" aria-label={t('context.label')}>
      <div className="dz-contextbar__pill" data-testid="context-bar">
        <span className="dz-contextbar__tool">{toolLabel(activeTool)}</span>
        {activeTool === 'pen' ? (
          <InkOptions />
        ) : activeTool === 'highlighter' ? (
          <HighlighterOptions />
        ) : SHAPE_TOOL_IDS.has(activeTool) ? (
          <ShapeOptions tool={activeTool} />
        ) : selecting ? (
          <SelectionOptions />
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

import type { ChangeEvent, ReactElement } from 'react';
import { useShapeSettings } from '../context';
import { t } from '../i18n';
import { useDispatch } from '../use-dispatch';
import { StyleControls } from './StyleControls';

/** Shape tools whose result is an open line: no fill to choose. */
const OPEN_SHAPE_TOOLS: ReadonlySet<string> = new Set(['line', 'arrow', 'doubleArrow']);

const MIN_SIDES = 3;
const MAX_SIDES = 256;

/**
 * The options of the shape tools in the context bar (ARCHITECTURE.md section 14,
 * `ShapeOptions`): the outline and fill new shapes are drawn with, and the side count of the
 * regular polygon. Every change is a `shape.set` command through the engine.
 */
export function ShapeOptions({ tool }: { readonly tool: string }): ReactElement {
  const dispatch = useDispatch();
  const settings = useShapeSettings((state) => state);
  const open = OPEN_SHAPE_TOOLS.has(tool);

  const onSides = (event: ChangeEvent<HTMLInputElement>): void => {
    const sides = event.target.valueAsNumber;
    if (Number.isInteger(sides) && sides >= MIN_SIDES && sides <= MAX_SIDES) {
      dispatch('shape.set', { sides });
    }
  };

  return (
    <div
      className="dz-ink"
      role="group"
      aria-label={t('shape.options')}
      data-testid="shape-options"
    >
      <StyleControls
        stroke={settings.stroke}
        fill={open ? null : settings.fill}
        testId="shape"
        onStroke={(stroke) => dispatch('shape.set', { stroke })}
        onFill={(fill) => dispatch('shape.set', { fill })}
      />
      {tool === 'polygon' && (
        <label className="dz-ink__select">
          <span>{t('shape.sides')}</span>
          <input
            type="number"
            className="dz-input dz-ink__number"
            min={MIN_SIDES}
            max={MAX_SIDES}
            step={1}
            value={settings.sides}
            onChange={onSides}
            data-testid="shape-sides"
          />
        </label>
      )}
    </div>
  );
}

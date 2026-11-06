import type { ReactElement } from 'react';
import { DASH_STYLES, type FillStyle, type StrokeStyle } from '@dvizh/schema';
import { t, type MessageKey } from '../i18n';
import { ColorPicker } from './ColorPicker';
import { Choice, DASH_LABELS, DASH_SAMPLE } from './InkOptions';

/** The outline widths offered for shapes, in world units. */
const WIDTHS = [
  { id: 'thin', width: 1, label: 'shape.width.thin' },
  { id: 'medium', width: 2, label: 'shape.width.medium' },
  { id: 'thick', width: 4, label: 'shape.width.thick' },
  { id: 'heavy', width: 8, label: 'shape.width.heavy' },
] as const satisfies readonly { id: string; width: number; label: MessageKey }[];

const HATCHES = [
  { id: 'none', label: 'shape.hatch.none' },
  { id: 'diagonal', label: 'shape.hatch.diagonal' },
  { id: 'cross', label: 'shape.hatch.cross' },
] as const satisfies readonly { id: NonNullable<FillStyle['hatch']>; label: MessageKey }[];

const HATCH_LINES: Readonly<Record<NonNullable<FillStyle['hatch']>, string>> = {
  none: '',
  diagonal: 'M5 19L19 5M5 12L12 5M12 19L19 12',
  cross: 'M5 19L19 5M5 12L12 5M12 19L19 12M5 5L19 19M5 12L12 19M12 5L19 12',
};

export interface StyleControlsProps {
  readonly stroke: StrokeStyle;
  /** The fill, or `null` when the thing styled has none (a line). */
  readonly fill: FillStyle | null;
  /** Prefix of the `data-testid`s of the parts. */
  readonly testId: string;
  readonly onStroke: (change: Partial<StrokeStyle>) => void;
  readonly onFill: (change: Partial<FillStyle>) => void;
}

/**
 * Outline color, width and dash, and (when there is one) the fill: its color and hatch. Shared by
 * the shape options (the style of new shapes) and the selection options (the style of what is
 * selected); the owner decides where a change goes.
 */
export function StyleControls({
  stroke,
  fill,
  testId,
  onStroke,
  onFill,
}: StyleControlsProps): ReactElement {
  return (
    <>
      <ColorPicker
        value={stroke.color}
        label={t('shape.strokeColor')}
        testId={`${testId}-stroke-color`}
        onChange={(color) => {
          if (color !== null) onStroke({ color });
        }}
      />
      <div className="dz-ink__group" role="group" aria-label={t('shape.width')}>
        {WIDTHS.map(({ id, width, label }) => (
          <Choice
            key={id}
            label={t(label)}
            pressed={stroke.width === width}
            testId={`${testId}-width-${id}`}
            onChoose={() => onStroke({ width })}
          >
            <svg className="dz-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M3 12h18"
                fill="none"
                stroke="currentColor"
                strokeWidth={Math.min(width, 8)}
                strokeLinecap="round"
              />
            </svg>
          </Choice>
        ))}
      </div>
      <div className="dz-ink__group" role="group" aria-label={t('ink.dash')}>
        {DASH_STYLES.map((id) => (
          <Choice
            key={id}
            label={t(DASH_LABELS[id])}
            pressed={stroke.dash === id}
            testId={`${testId}-dash-${id}`}
            onChoose={() => onStroke({ dash: id })}
          >
            <svg className="dz-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M3 12h18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray={DASH_SAMPLE[id]}
              />
            </svg>
          </Choice>
        ))}
      </div>
      {fill !== null && (
        <>
          <ColorPicker
            value={fill.color}
            label={t('shape.fillColor')}
            testId={`${testId}-fill-color`}
            allowNone
            onChange={(color) => onFill({ color })}
          />
          {fill.color !== null && (
            <div className="dz-ink__group" role="group" aria-label={t('shape.hatch')}>
              {HATCHES.map(({ id, label }) => (
                <Choice
                  key={id}
                  label={t(label)}
                  pressed={(fill.hatch ?? 'none') === id}
                  testId={`${testId}-hatch-${id}`}
                  onChoose={() => onFill({ hatch: id })}
                >
                  <svg className="dz-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <rect
                      x="4"
                      y="4"
                      width="16"
                      height="16"
                      rx="2"
                      fill={id === 'none' ? 'currentColor' : 'none'}
                      fillOpacity="0.35"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                    <path d={HATCH_LINES[id]} stroke="currentColor" strokeWidth="1.2" fill="none" />
                  </svg>
                </Choice>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

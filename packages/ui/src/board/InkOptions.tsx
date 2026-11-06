import type { ChangeEvent, ReactElement } from 'react';
import {
  MOUSE_THINNING_MODES,
  PEN_WIDTH_PRESETS,
  SMOOTHING_LEVELS,
  isMouseThinning,
  isSmoothingLevel,
  penWidth,
  type PenWidthPreset,
} from '@dvizh/engine';
import { DASH_STYLES, getTheme } from '@dvizh/schema';
import { usePen } from '../context';
import { t, type MessageKey } from '../i18n';
import { useDispatch } from '../use-dispatch';
import { ColorPicker } from './ColorPicker';

const WIDTH_LABELS: Readonly<Record<PenWidthPreset, MessageKey>> = {
  fine: 'ink.width.fine',
  medium: 'ink.width.medium',
  bold: 'ink.width.bold',
  marker: 'ink.width.marker',
};

export const DASH_LABELS = {
  solid: 'ink.dash.solid',
  dashed: 'ink.dash.dashed',
  dotted: 'ink.dash.dotted',
} as const satisfies Record<(typeof DASH_STYLES)[number], MessageKey>;

const SMOOTHING_LABELS = {
  off: 'ink.smoothing.off',
  low: 'ink.smoothing.low',
  medium: 'ink.smoothing.medium',
  high: 'ink.smoothing.high',
} as const satisfies Record<(typeof SMOOTHING_LEVELS)[number], MessageKey>;

const MOUSE_LABELS = {
  velocity: 'ink.mouse.velocity',
  constant: 'ink.mouse.constant',
} as const satisfies Record<(typeof MOUSE_THINNING_MODES)[number], MessageKey>;

/** The highlighter's colors: theme tokens, so each follows the page's theme. */
const HIGHLIGHT_COLORS = [
  { token: 'highlight.yellow', label: 'ink.highlighter.yellow' },
  { token: 'highlight.green', label: 'ink.highlighter.green' },
  { token: 'highlight.pink', label: 'ink.highlighter.pink' },
] as const satisfies readonly { token: string; label: MessageKey }[];

/** The dash pattern of the sample line, scaled down so it fits the 24 px button. */
export const DASH_SAMPLE: Readonly<Record<(typeof DASH_STYLES)[number], string | undefined>> = {
  solid: undefined,
  dashed: '5 3',
  dotted: '0.1 4',
};

export interface ChoiceProps {
  readonly label: string;
  readonly pressed: boolean;
  readonly testId: string;
  readonly onChoose: () => void;
  readonly children: ReactElement;
}

/** A button that stands for one of several values; exactly one is pressed. */
export function Choice({ label, pressed, testId, onChoose, children }: ChoiceProps): ReactElement {
  return (
    <button
      type="button"
      className="dz-iconbtn"
      aria-label={label}
      aria-pressed={pressed}
      data-tip={label}
      data-testid={testId}
      onClick={onChoose}
    >
      {children}
    </button>
  );
}

/**
 * The pen's options in the context bar (ARCHITECTURE.md section 14, `InkOptions`): line width,
 * line style, and the two display preferences smoothing and mouse thinning. Every change is a
 * `pen.set` command through the engine; the saved preferences follow from there.
 */
export function InkOptions(): ReactElement {
  const dispatch = useDispatch();
  const preset = usePen((pen) => pen.widthPreset);
  const dash = usePen((pen) => pen.dash);
  const smoothing = usePen((pen) => pen.smoothing);
  const mouse = usePen((pen) => pen.mouseThinning);
  const color = usePen((pen) => pen.color);

  const onSmoothing = (event: ChangeEvent<HTMLSelectElement>): void => {
    if (isSmoothingLevel(event.target.value))
      dispatch('pen.set', { smoothing: event.target.value });
  };
  const onMouse = (event: ChangeEvent<HTMLSelectElement>): void => {
    if (isMouseThinning(event.target.value)) {
      dispatch('pen.set', { mouseThinning: event.target.value });
    }
  };

  return (
    <div className="dz-ink" role="group" aria-label={t('ink.options')} data-testid="ink-options">
      <ColorPicker
        value={color}
        label={t('ink.color')}
        testId="ink-color"
        onChange={(next) => {
          if (next !== null) dispatch('pen.set', { color: next });
        }}
      />
      <div className="dz-ink__group" role="group" aria-label={t('ink.width')}>
        {PEN_WIDTH_PRESETS.map((id) => (
          <Choice
            key={id}
            label={t(WIDTH_LABELS[id])}
            pressed={preset === id}
            testId={`ink-width-${id}`}
            onChoose={() => dispatch('pen.set', { widthPreset: id })}
          >
            <svg className="dz-icon" viewBox="0 0 24 24" aria-hidden="true">
              <circle
                cx="12"
                cy="12"
                r={Math.max(0.75, Math.min(penWidth(id) / 2, 9))}
                fill="currentColor"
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
            pressed={dash === id}
            testId={`ink-dash-${id}`}
            onChoose={() => dispatch('pen.set', { dash: id })}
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
      <label className="dz-ink__select">
        <span>{t('ink.smoothing')}</span>
        <select
          className="dz-select"
          value={smoothing}
          onChange={onSmoothing}
          data-testid="ink-smoothing"
        >
          {SMOOTHING_LEVELS.map((id) => (
            <option key={id} value={id}>
              {t(SMOOTHING_LABELS[id])}
            </option>
          ))}
        </select>
      </label>
      <label className="dz-ink__select">
        <span>{t('ink.mouse')}</span>
        <select className="dz-select" value={mouse} onChange={onMouse} data-testid="ink-mouse">
          {MOUSE_THINNING_MODES.map((id) => (
            <option key={id} value={id}>
              {t(MOUSE_LABELS[id])}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/**
 * The highlighter's options in the context bar: its color. Its width is one constant (a
 * highlighter has no presets) and smoothing is the pen's own setting, so those are not repeated.
 */
export function HighlighterOptions(): ReactElement {
  const dispatch = useDispatch();
  const color = usePen((pen) => pen.highlighterColor);
  // The swatches show the light theme's colors; the stroke itself uses the page's theme.
  const swatches = getTheme('light').colors;
  return (
    <div
      className="dz-ink"
      role="group"
      aria-label={t('ink.highlighter.options')}
      data-testid="highlighter-options"
    >
      <div className="dz-ink__group" role="group" aria-label={t('ink.highlighter.color')}>
        {HIGHLIGHT_COLORS.map(({ token, label }) => (
          <Choice
            key={token}
            label={t(label)}
            pressed={'token' in color && color.token === token}
            testId={`highlighter-color-${token.slice(token.indexOf('.') + 1)}`}
            onChoose={() => dispatch('pen.set', { highlighterColor: { token } })}
          >
            <svg className="dz-icon" viewBox="0 0 24 24" aria-hidden="true">
              <rect
                x="3"
                y="7"
                width="18"
                height="10"
                rx="2"
                fill={swatches[token]}
                stroke="currentColor"
                strokeWidth="1"
              />
            </svg>
          </Choice>
        ))}
      </div>
    </div>
  );
}

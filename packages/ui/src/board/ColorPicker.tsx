import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import type { ColorRef, ColorToken } from '@dvizh/schema';
import { PALETTE_ROWS, cssColor, customColor, hexText, sameColor } from '../color';
import { usePageTheme, useRecentColors, useStores } from '../context';
import { t, type MessageKey } from '../i18n';
import { Icon } from '../icons';

const TOKEN_LABELS: Readonly<Record<ColorToken, MessageKey>> = {
  'ink.default': 'color.token.ink.default',
  'ink.red': 'color.token.ink.red',
  'ink.blue': 'color.token.ink.blue',
  'ink.green': 'color.token.ink.green',
  'ink.orange': 'color.token.ink.orange',
  'ink.purple': 'color.token.ink.purple',
  'highlight.yellow': 'color.token.highlight.yellow',
  'highlight.green': 'color.token.highlight.green',
  'highlight.pink': 'color.token.highlight.pink',
  'plot.1': 'color.token.plot.1',
  'plot.2': 'color.token.plot.2',
  'plot.3': 'color.token.plot.3',
  'plot.4': 'color.token.plot.4',
  'plot.5': 'color.token.plot.5',
  'plot.6': 'color.token.plot.6',
};

/** The name of a color for a screen reader: the token's name, or its hex. */
export function colorName(color: ColorRef | null): string {
  if (color === null) return t('color.none');
  if ('token' in color) return t(TOKEN_LABELS[color.token]);
  return t('color.custom.name', { hex: color.rgba });
}

/** The browser's `EyeDropper` (Chromium and WebView2); absent elsewhere. */
interface EyeDropperLike {
  open(): Promise<{ readonly sRGBHex: string }>;
}
type EyeDropperCtor = new () => EyeDropperLike;

function eyeDropperCtor(): EyeDropperCtor | undefined {
  return (globalThis as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
}

export interface ColorPickerProps {
  /** The current color; `null` is "no color" (a shape without a fill). */
  readonly value: ColorRef | null;
  /** What the color is for, as the accessible name ("Outline color"). */
  readonly label: string;
  /** Prefix of the `data-testid`s of the parts. */
  readonly testId: string;
  /** Offer "no color" (a fill can be absent; an outline cannot). */
  readonly allowNone?: boolean;
  readonly onChange: (color: ColorRef | null) => void;
}

interface SwatchProps {
  readonly color: ColorRef | null;
  readonly chosen: boolean;
  readonly testId: string;
  readonly onChoose: () => void;
}

function Swatch({ color, chosen, testId, onChoose }: SwatchProps): ReactElement {
  const theme = usePageTheme();
  const name = colorName(color);
  return (
    <button
      type="button"
      className="dz-swatch"
      aria-label={name}
      aria-pressed={chosen}
      data-tip={name}
      data-testid={testId}
      onClick={onChoose}
    >
      {color === null ? (
        <Icon name="noColor" />
      ) : (
        <span className="dz-swatch__chip" style={{ background: cssColor(color, theme) }} />
      )}
    </button>
  );
}

/**
 * The color picker (ARCHITECTURE.md sections 13.1 and 14): a swatch button that opens a panel with
 * the theme-aware palette, a custom hex field, the recently used colors and the eyedropper.
 *
 * Palette swatches are theme tokens, drawn here in the shown page's theme, and the stroke keeps
 * the token, so a theme change recolors it. A custom hex is stored as `#RRGGBBAA` and stays the
 * same in every theme. Choosing any color also puts it first in the recent colors.
 */
export function ColorPicker({
  value,
  label,
  testId,
  allowNone = false,
  onChange,
}: ColorPickerProps): ReactElement {
  const theme = usePageTheme();
  const recent = useRecentColors();
  const { prefs } = useStores();
  const [open, setOpen] = useState(false);
  const [hex, setHex] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hexId = useId();
  const EyeDropper = eyeDropperCtor();

  const close = (restoreFocus: boolean): void => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  // A press outside closes the panel.
  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent): void => {
      const wrap = wrapRef.current;
      if (wrap !== null && event.target instanceof Node && !wrap.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPress, true);
    return () => document.removeEventListener('pointerdown', onPress, true);
  }, [open]);

  // Keep the panel inside the window: open towards the left when it would run off the right edge.
  useLayoutEffect(() => {
    if (!open) return;
    const pop = popRef.current;
    const wrap = wrapRef.current;
    if (pop === null || wrap === null) return;
    const width = pop.getBoundingClientRect().width;
    setAlignEnd(wrap.getBoundingClientRect().left + width > window.innerWidth - 8);
  }, [open]);

  const commit = (color: ColorRef | null): void => {
    if (color !== null) prefs.addRecentColor(color);
    onChange(color);
    close(true);
  };

  const onHexSubmit = (event: FormEvent): void => {
    event.preventDefault();
    const color = customColor(hex);
    if (color === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    commit(color);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && open) {
      // Handled here: the page-level Esc (cancel, clear the selection) must not also run.
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };

  const pickFromScreen = (): void => {
    if (EyeDropper === undefined) return;
    new EyeDropper()
      .open()
      .then((result) => {
        const color = customColor(result.sRGBHex);
        if (color !== null) commit(color);
      })
      .catch(() => undefined); // the user cancelled
  };

  const tip = t('color.current', { what: label, color: colorName(value) });
  return (
    <div className="dz-colorpicker" ref={wrapRef} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="dz-iconbtn dz-colorbtn"
        aria-label={tip}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip={tip}
        data-testid={testId}
        data-color={value === null ? 'none' : 'token' in value ? value.token : value.rgba}
        onClick={() => {
          if (!open) {
            setHex(value !== null && 'rgba' in value ? hexText(value, theme) : '');
            setInvalid(false);
          }
          setOpen(!open);
        }}
      >
        {value === null ? (
          <Icon name="noColor" />
        ) : (
          <span className="dz-swatch__chip" style={{ background: cssColor(value, theme) }} />
        )}
      </button>
      {open && (
        <div
          ref={popRef}
          role="dialog"
          aria-label={label}
          className="dz-colorpop"
          data-align={alignEnd ? 'end' : 'start'}
          data-testid={`${testId}-panel`}
        >
          <div role="group" aria-label={t('color.palette')} className="dz-colorpop__palette">
            {PALETTE_ROWS.map((row, index) => (
              <div className="dz-colorpop__row" key={index}>
                {row.map((token) => (
                  <Swatch
                    key={token}
                    color={{ token }}
                    chosen={sameColor(value, { token })}
                    testId={`${testId}-swatch-${token}`}
                    onChoose={() => commit({ token })}
                  />
                ))}
              </div>
            ))}
            {allowNone && (
              <div className="dz-colorpop__row">
                <Swatch
                  color={null}
                  chosen={value === null}
                  testId={`${testId}-none`}
                  onChoose={() => commit(null)}
                />
              </div>
            )}
          </div>
          {recent.length > 0 && (
            <div
              role="group"
              aria-label={t('color.recent')}
              className="dz-colorpop__row"
              data-testid={`${testId}-recent`}
            >
              {recent.map((color, index) => (
                <Swatch
                  key={`${index}:${JSON.stringify(color)}`}
                  color={color}
                  chosen={sameColor(value, color)}
                  testId={`${testId}-recent-${index}`}
                  onChoose={() => commit(color)}
                />
              ))}
            </div>
          )}
          <form className="dz-colorpop__custom" onSubmit={onHexSubmit} noValidate>
            <label htmlFor={hexId} className="dz-colorpop__label">
              {t('color.custom')}
            </label>
            <div className="dz-colorpop__fields">
              <input
                id={hexId}
                className="dz-input dz-colorpop__hex"
                value={hex}
                placeholder={t('color.hex.placeholder')}
                aria-invalid={invalid}
                spellCheck={false}
                autoComplete="off"
                data-testid={`${testId}-hex`}
                onChange={(event) => {
                  setHex(event.target.value);
                  setInvalid(false);
                }}
              />
              <button
                type="submit"
                className="dz-iconbtn"
                aria-label={t('color.hex.apply')}
                data-tip={t('color.hex.apply')}
                data-testid={`${testId}-hex-apply`}
              >
                <Icon name="check" />
              </button>
              <button
                type="button"
                className="dz-iconbtn"
                aria-label={t('color.eyedropper')}
                data-tip={
                  EyeDropper === undefined
                    ? t('color.eyedropper.unsupported')
                    : t('color.eyedropper')
                }
                disabled={EyeDropper === undefined}
                data-testid={`${testId}-eyedropper`}
                onClick={pickFromScreen}
              >
                <Icon name="eyedropper" />
              </button>
            </div>
            {invalid && (
              <p role="alert" className="dz-colorpop__error">
                {t('color.hex.invalid')}
              </p>
            )}
          </form>
        </div>
      )}
    </div>
  );
}

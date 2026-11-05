import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useEngine, useStores, useUi } from '../context';
import { t, translateKey } from '../i18n';
import { Icon } from '../icons';
import { searchPalette, type PaletteEntry } from '../palette-search';
import { chordOfKeyEvent, chordText } from '../shortcuts';
import { useDispatch } from '../use-dispatch';
import { Kbd } from '../widgets';

const LIST_ID = 'palette-list';
const optionId = (id: string): string => `palette-option-${id}`;

function PaletteDialog(): ReactElement {
  const engine = useEngine();
  const { ui } = useStores();
  const dispatch = useDispatch();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  // The commands are read once, when the palette opens; it is modal, so they cannot change under it.
  const [entries] = useState<readonly PaletteEntry[]>(() =>
    engine.commands
      .list()
      .filter((command) => !command.hidden)
      .map((command) => ({
        id: command.id,
        label: translateKey(command.labelKey),
        shortcuts: command.shortcuts.map(chordText),
        chord: command.shortcuts[0] ?? null,
        enabled: command.enabled,
      })),
  );
  const matches = useMemo(() => searchPalette(entries, query), [entries, query]);
  const active = matches[Math.min(index, matches.length - 1)]?.entry;
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus in, and back to where it was when the palette closes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => {
      if (previous !== null && previous.isConnected && previous !== document.body) {
        previous.focus();
      } else {
        engine.renderer.host?.focus();
      }
    };
  }, [engine]);

  useEffect(() => {
    if (active !== undefined) {
      document.getElementById(optionId(active.id))?.scrollIntoView({ block: 'nearest' });
    }
  }, [active]);

  const run = (entry: PaletteEntry | undefined): void => {
    if (entry === undefined || !entry.enabled) return;
    ui.closePalette();
    dispatch(entry.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    const chord = chordOfKeyEvent(event);
    // The shortcut that opens the palette also closes it.
    if (chord !== null && engine.commands.commandsFor(chord).includes('palette.open')) {
      event.preventDefault();
      ui.closePalette();
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setIndex((value) => (matches.length === 0 ? 0 : (value + 1) % matches.length));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setIndex((value) =>
          matches.length === 0
            ? 0
            : (Math.min(value, matches.length - 1) - 1 + matches.length) % matches.length,
        );
        break;
      case 'Home':
        if (event.ctrlKey) {
          event.preventDefault();
          setIndex(0);
        }
        break;
      case 'End':
        if (event.ctrlKey) {
          event.preventDefault();
          setIndex(Math.max(0, matches.length - 1));
        }
        break;
      case 'Enter':
        event.preventDefault();
        run(active);
        break;
      case 'Escape':
        event.preventDefault();
        ui.closePalette();
        break;
      case 'Tab':
        // The dialog has one tab stop; leaving it with Tab would leave a modal open behind focus.
        event.preventDefault();
        break;
      default:
        break;
    }
  };

  return (
    <div
      className="dz-scrim"
      data-testid="palette-scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) ui.closePalette();
      }}
    >
      <div
        className="dz-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.label')}
        data-testid="palette"
      >
        <div className="dz-palette__search">
          <Icon name="search" />
          <input
            ref={inputRef}
            className="dz-palette__input"
            role="combobox"
            aria-expanded="true"
            aria-controls={LIST_ID}
            aria-autocomplete="list"
            aria-activedescendant={active === undefined ? undefined : optionId(active.id)}
            aria-label={t('palette.label')}
            placeholder={t('palette.placeholder')}
            autoComplete="off"
            spellCheck={false}
            value={query}
            data-testid="palette-input"
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        {matches.length === 0 ? (
          <p className="dz-palette__empty" role="status">
            {t('palette.empty')}
          </p>
        ) : (
          <ul
            id={LIST_ID}
            className="dz-palette__list"
            role="listbox"
            aria-label={t('palette.label')}
          >
            {matches.map(({ entry }) => (
              <li
                key={entry.id}
                id={optionId(entry.id)}
                role="option"
                aria-selected={entry.id === active?.id}
                aria-disabled={entry.enabled ? undefined : true}
                className="dz-palette__option"
                data-testid={`palette-option-${entry.id}`}
                data-disabled={entry.enabled ? undefined : 'true'}
                onPointerMove={() => {
                  const at = matches.findIndex((m) => m.entry.id === entry.id);
                  if (at >= 0 && at !== index) setIndex(at);
                }}
                onClick={() => run(entry)}
              >
                <span className="dz-palette__option-label">{entry.label}</span>
                {!entry.enabled && (
                  <span className="dz-palette__unavailable">{t('palette.unavailable')}</span>
                )}
                {entry.chord !== null && <Kbd chord={entry.chord} />}
              </li>
            ))}
          </ul>
        )}
        <div className="dz-palette__foot" aria-hidden="true">
          <span>↑↓ {t('palette.hint.navigate')}</span>
          <span>↵ {t('palette.hint.run')}</span>
          <span>Esc {t('palette.hint.close')}</span>
        </div>
      </div>
    </div>
  );
}

export function CommandPalette(): ReactElement | null {
  const open = useUi((state) => state.paletteOpen);
  return open ? <PaletteDialog /> : null;
}

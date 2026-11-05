import { useCallback, useState, type ReactElement } from 'react';
import type { PageSummary } from '@dvizh/engine';
import { useBoardView, useEngine, useEngineSnapshot, usePrefs, useUi } from '../context';
import { t } from '../i18n';
import { Icon } from '../icons';
import { Menu, MenuHeading, MenuItem, MenuSeparator } from '../menu';
import type { ThemePreference, TouchPreference } from '../stores/prefs-store';
import { labelWithShortcut } from '../shortcuts';
import { useDispatch } from '../use-dispatch';
import { IconButton, Kbd } from '../widgets';

interface PageTitleFieldProps {
  readonly page: PageSummary;
  readonly disabled: boolean;
}

/** Edits one page title; commits on Enter or blur. Remounted (by key) when the stored title changes. */
function PageTitleField({ page, disabled }: PageTitleFieldProps): ReactElement {
  const dispatch = useDispatch();
  const [text, setText] = useState(page.title);
  const commit = (): void => {
    const next = text.trim();
    if (next.length > 0 && next !== page.title) {
      dispatch('page.rename', { pageId: page.id, title: next });
    } else {
      setText(page.title);
    }
  };
  return (
    <input
      className="dz-pagetitle"
      aria-label={t('board.pageTitle')}
      value={text}
      disabled={disabled}
      maxLength={200}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setText(page.title);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function PageNav(): ReactElement {
  const view = useBoardView();
  const dispatch = useDispatch();
  const at = view.pages.findIndex((page) => page.id === view.currentPageId);
  const current = view.pages[at];
  return (
    <div className="dz-pagenav" role="group" aria-label={t('board.pages')}>
      <IconButton
        icon="chevronLeft"
        label={t('board.prevPage')}
        disabled={at <= 0}
        onClick={() => dispatch('page.prev')}
      />
      {current !== undefined && (
        <PageTitleField
          key={`${current.id}:${current.title}`}
          page={current}
          disabled={view.readOnly}
        />
      )}
      <IconButton
        icon="chevronRight"
        label={t('board.nextPage')}
        disabled={at < 0 || at >= view.pages.length - 1}
        onClick={() => dispatch('page.next')}
      />
    </div>
  );
}

function UndoRedo(): ReactElement {
  const engine = useEngine();
  const dispatch = useDispatch();
  const canUndo = useEngineSnapshot((s) => s.canUndo && !s.readOnly);
  const canRedo = useEngineSnapshot((s) => s.canRedo && !s.readOnly);
  return (
    <>
      <IconButton
        icon="undo"
        label={t('command.edit.undo')}
        shortcuts={engine.commands.shortcutsOf('edit.undo')}
        disabled={!canUndo}
        onClick={() => dispatch('edit.undo')}
      />
      <IconButton
        icon="redo"
        label={t('command.edit.redo')}
        shortcuts={engine.commands.shortcutsOf('edit.redo')}
        disabled={!canRedo}
        onClick={() => dispatch('edit.redo')}
      />
    </>
  );
}

function PaletteTrigger(): ReactElement {
  const engine = useEngine();
  const dispatch = useDispatch();
  const shortcuts = engine.commands.shortcutsOf('palette.open');
  const first = shortcuts[0];
  return (
    <button
      type="button"
      className="dz-palette-trigger"
      aria-label={labelWithShortcut(t('palette.trigger'), shortcuts)}
      aria-haspopup="dialog"
      data-testid="palette-trigger"
      onClick={() => dispatch('palette.open')}
    >
      <Icon name="search" />
      <span className="dz-palette-trigger__label">{t('palette.trigger')}</span>
      {first !== undefined && <Kbd chord={first} />}
    </button>
  );
}

const THEMES: readonly { value: ThemePreference; command: string; label: () => string }[] = [
  { value: 'system', command: 'theme.system', label: () => t('menu.theme.system') },
  { value: 'light', command: 'theme.light', label: () => t('menu.theme.light') },
  { value: 'dark', command: 'theme.dark', label: () => t('menu.theme.dark') },
];

const TOUCHES: readonly { value: TouchPreference; command: string; label: () => string }[] = [
  { value: 'auto', command: 'touch.auto', label: () => t('menu.touch.auto') },
  { value: 'on', command: 'touch.on', label: () => t('menu.touch.on') },
  { value: 'off', command: 'touch.off', label: () => t('menu.touch.off') },
];

function AppMenu(): ReactElement {
  const dispatch = useDispatch();
  const theme = usePrefs((state) => state.theme);
  const touch = usePrefs((state) => state.touch);
  const [open, setOpen] = useState(false);
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const close = useCallback(
    (restoreFocus: boolean) => {
      setOpen(false);
      if (restoreFocus) opener?.focus();
    },
    [opener],
  );
  return (
    <div className="dz-menuwrap">
      <IconButton
        ref={setOpener}
        icon="more"
        label={t('menu.app')}
        expanded={open}
        hasPopup="menu"
        tipSide="bottom-end"
        testId="app-menu"
        onClick={() => setOpen((value) => !value)}
      />
      {open && (
        <Menu label={t('menu.app')} onClose={close} className="dz-menu--end">
          <div role="group" aria-label={t('menu.theme')}>
            <MenuHeading>{t('menu.theme')}</MenuHeading>
            {THEMES.map((item) => (
              <MenuItem
                key={item.value}
                label={item.label()}
                checked={theme === item.value}
                testId={`theme-${item.value}`}
                onChoose={() => {
                  dispatch(item.command);
                  close(true);
                }}
              />
            ))}
          </div>
          <MenuSeparator />
          <div role="group" aria-label={t('menu.touch')}>
            <MenuHeading>{t('menu.touch')}</MenuHeading>
            {TOUCHES.map((item) => (
              <MenuItem
                key={item.value}
                label={item.label()}
                checked={touch === item.value}
                testId={`touch-${item.value}`}
                onChoose={() => {
                  dispatch(item.command);
                  close(true);
                }}
              />
            ))}
          </div>
        </Menu>
      )}
    </div>
  );
}

export interface TopBarProps {
  /** The board is being closed; leaving again is pointless. */
  readonly closing: boolean;
  readonly onBack: () => void;
}

export function TopBar({ closing, onBack }: TopBarProps): ReactElement {
  const view = useBoardView();
  const dispatch = useDispatch();
  const dockOpen = useUi((state) => state.dockOpen);
  return (
    <header className="dz-topbar" data-testid="topbar">
      <div className="dz-topbar__left">
        <IconButton
          icon="back"
          label={t('board.back')}
          disabled={closing}
          onClick={onBack}
          testId="back"
        />
        <h1 className="dz-boardtitle" data-testid="board-title">
          {view.title}
        </h1>
        <span className="dz-divider" role="separator" />
        <UndoRedo />
      </div>
      <PaletteTrigger />
      <div className="dz-topbar__right">
        <PageNav />
        <span className="dz-divider" role="separator" />
        <IconButton
          icon="dock"
          label={dockOpen ? t('dock.close') : t('dock.open')}
          expanded={dockOpen}
          testId="dock-toggle"
          onClick={() => dispatch('panel.toggle')}
        />
        <AppMenu />
      </div>
    </header>
  );
}

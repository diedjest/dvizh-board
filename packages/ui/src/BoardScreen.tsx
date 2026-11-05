import { useEffect, type ReactElement } from 'react';
import type { BoardEngine } from '@dvizh/engine';
import { isEditableElement } from '@dvizh/engine';
import { BoardCanvas } from './board/BoardCanvas';
import { CommandPalette } from './board/CommandPalette';
import { ContextBar } from './board/ContextBar';
import { PageStrip } from './board/PageStrip';
import { RightDock } from './board/RightDock';
import { StatusBar } from './board/StatusBar';
import { ToastHost } from './board/ToastHost';
import { ToolRail } from './board/ToolRail';
import { TopBar } from './board/TopBar';
import { EngineProvider, useBoardView, useStores } from './context';
import { t } from './i18n';
import { chordOfKeyEvent } from './shortcuts';
import { registerUiCommands } from './ui-commands';

export interface BoardScreenProps {
  readonly engine: BoardEngine;
  /** The board is being closed (written and released); editing and leaving are off. */
  readonly closing: boolean;
  readonly onClose: () => void;
}

/** Banners for a board that opened with a problem. */
function Notices(): ReactElement {
  const view = useBoardView();
  return (
    <div className="dz-notices">
      {view.readOnly && (
        <p role="alert" className="dz-notice" data-testid="read-only-notice">
          {t('board.readOnly')}
        </p>
      )}
      {!view.valid && (
        <p role="alert" className="dz-notice">
          {t('board.invalid')}
        </p>
      )}
      {view.loadIssues.length > 0 && (
        <p role="alert" className="dz-notice">
          {t('board.loadIssues')}
        </p>
      )}
    </div>
  );
}

/**
 * Registers the UI's commands, and routes shortcuts that happen outside the canvas. The canvas
 * handles its own keys (`attachInput`); a key pressed while a button, the page title or nothing
 * in particular has focus reaches the same registry from here, so `Ctrl+K` and the tool letters
 * work wherever focus is. Text fields keep their keys; only the palette shortcut passes through.
 */
function useCommandsAndShortcuts(engine: BoardEngine): void {
  const stores = useStores();
  useEffect(() => registerUiCommands(engine, stores), [engine, stores]);

  // The pen's settings are preferences: apply the saved ones, then save what the user changes.
  const { prefs } = stores;
  useEffect(() => {
    engine.ink.hydrate(prefs.savedPen);
    return engine.ink.subscribe((state) => prefs.setPen(state));
  }, [engine, prefs]);

  const { ui } = stores;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || ui.getState().paletteOpen) return;
      const chord = chordOfKeyEvent(event);
      if (chord === null) return;
      const target = event.target;
      if (isEditableElement(target)) {
        if (!engine.commands.commandsFor(chord).includes('palette.open')) return;
      } else if (
        engine.renderer.host !== null &&
        target instanceof Node &&
        engine.renderer.host.contains(target)
      ) {
        return; // the canvas has already handled it
      }
      if (engine.commands.runShortcut(chord, event.repeat)) event.preventDefault();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [engine, ui]);
}

function Board({ engine, closing, onClose }: BoardScreenProps): ReactElement {
  useCommandsAndShortcuts(engine);
  return (
    <div className="dz-board" data-testid="board" aria-busy={closing}>
      <TopBar closing={closing} onBack={onClose} />
      <Notices />
      <ToolRail />
      <div className="dz-canvas-wrap">
        <BoardCanvas />
        <ContextBar />
      </div>
      <RightDock />
      <PageStrip />
      <StatusBar />
      <CommandPalette />
      <ToastHost />
    </div>
  );
}

export function BoardScreen(props: BoardScreenProps): ReactElement {
  return (
    <EngineProvider engine={props.engine}>
      <Board {...props} />
    </EngineProvider>
  );
}

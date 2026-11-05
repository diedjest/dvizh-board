/**
 * The commands the UI itself provides (ARCHITECTURE.md section 11.4): opening the palette,
 * showing panels, switching page, choosing the theme. They are registered on the engine's
 * `CommandRegistry`, so the palette, menus, buttons and shortcuts reach them the same way as the
 * engine's own commands, through `engine.dispatch`.
 *
 * A command lives here when it needs something only the UI has: the `UiStore` (panels, palette),
 * the preferences, or a translated string (the title of a new page).
 */
import type { BoardEngine, Command } from '@dvizh/engine';
import { isId, type PageId } from '@dvizh/schema';
import { t, type MessageKey } from './i18n';
import type { Stores } from './context';
import { DOCK_TABS, type DockTab } from './stores/ui-store';
import { THEME_PREFERENCES, TOUCH_PREFERENCES } from './stores/prefs-store';

/** The label key of each dock tab's command. */
const PANEL_LABELS: Readonly<Record<DockTab, MessageKey>> = {
  algebra: 'command.panel.algebra',
  properties: 'command.panel.properties',
  cas: 'command.panel.cas',
  history: 'command.panel.history',
  scene3d: 'command.panel.scene3d',
};

const THEME_LABELS = {
  system: 'command.theme.system',
  light: 'command.theme.light',
  dark: 'command.theme.dark',
} as const satisfies Record<(typeof THEME_PREFERENCES)[number], MessageKey>;

const TOUCH_LABELS = {
  auto: 'command.touch.auto',
  on: 'command.touch.on',
  off: 'command.touch.off',
} as const satisfies Record<(typeof TOUCH_PREFERENCES)[number], MessageKey>;

/** Every label key the UI's commands use, for the completeness test. */
export const UI_COMMAND_LABEL_KEYS: readonly MessageKey[] = [
  'command.palette.open',
  ...DOCK_TABS.map((tab) => PANEL_LABELS[tab]),
  'command.panel.toggle',
  'command.view.pageStrip',
  'command.page.add',
  'command.page.next',
  'command.page.prev',
  'command.page.select',
  'command.page.rename',
  ...THEME_PREFERENCES.map((theme) => THEME_LABELS[theme]),
  ...TOUCH_PREFERENCES.map((touch) => TOUCH_LABELS[touch]),
];

interface PageArgs {
  readonly pageId: PageId;
}

interface RenameArgs extends PageArgs {
  readonly title: string;
}

function argsRecord(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
}

function pageIdOf(args: unknown, command: string): PageId {
  const id = argsRecord(args)['pageId'];
  if (!isId('page', id)) throw new TypeError(`${command} needs a page id`);
  return id;
}

/**
 * Registers the UI's commands on `engine`. Returns a function that removes them again, for the
 * board screen to call when it unmounts (and for React's strict-mode remount).
 */
export function registerUiCommands(engine: BoardEngine, stores: Stores): () => void {
  const { ui, prefs } = stores;
  const registry = engine.commands;
  const removers: (() => void)[] = [];
  const add = <A = void>(command: Command<A>): void => {
    removers.push(registry.register(command));
  };

  add({
    id: 'palette.open',
    labelKey: 'command.palette.open',
    hidden: true,
    run: () => {
      ui.togglePalette();
    },
  });

  for (const tab of DOCK_TABS) {
    add({
      id: `panel.${tab}`,
      labelKey: PANEL_LABELS[tab],
      run: () => {
        ui.toggleDockTab(tab);
      },
    });
  }
  add({
    id: 'panel.toggle',
    labelKey: 'command.panel.toggle',
    run: () => {
      ui.toggleDock();
    },
  });
  add({
    id: 'view.pageStrip',
    labelKey: 'command.view.pageStrip',
    run: () => {
      ui.togglePageStrip();
    },
  });

  add({
    id: 'page.add',
    labelKey: 'command.page.add',
    when: (s) => !s.readOnly,
    run: () => {
      engine.board.dispatch({
        type: 'page.add',
        title: t('board.defaultPageTitle', { n: engine.board.view.pages.length + 1 }),
      });
    },
  });
  const step = (delta: number) => (): void => {
    const { pages, currentPageId } = engine.board.view;
    const at = pages.findIndex((page) => page.id === currentPageId);
    const target = pages[at + delta];
    if (at >= 0 && target !== undefined) {
      engine.board.dispatch({ type: 'page.select', pageId: target.id });
    }
  };
  add({ id: 'page.next', labelKey: 'command.page.next', run: step(1) });
  add({ id: 'page.prev', labelKey: 'command.page.prev', run: step(-1) });
  add<PageArgs>({
    id: 'page.select',
    labelKey: 'command.page.select',
    hidden: true,
    run: (_e, args) => {
      const result = engine.board.dispatch({
        type: 'page.select',
        pageId: pageIdOf(args, 'page.select'),
      });
      if (!result.ok && result.reason !== 'not-found') {
        throw new Error(`Could not switch page: ${result.reason}`);
      }
    },
  });
  add<RenameArgs>({
    id: 'page.rename',
    labelKey: 'command.page.rename',
    hidden: true,
    when: (s) => !s.readOnly,
    run: (_e, args) => {
      const title = argsRecord(args)['title'];
      if (typeof title !== 'string') throw new TypeError('page.rename needs a title');
      const result = engine.board.dispatch({
        type: 'page.rename',
        pageId: pageIdOf(args, 'page.rename'),
        title,
      });
      if (!result.ok) throw new Error(`Could not rename the page: ${result.reason}`);
    },
  });

  for (const theme of THEME_PREFERENCES) {
    add({
      id: `theme.${theme}`,
      labelKey: THEME_LABELS[theme],
      run: () => {
        prefs.setTheme(theme);
      },
    });
  }
  for (const touch of TOUCH_PREFERENCES) {
    add({
      id: `touch.${touch}`,
      labelKey: TOUCH_LABELS[touch],
      run: () => {
        prefs.setTouch(touch);
      },
    });
  }

  return () => {
    for (const remove of removers.splice(0)) remove();
  };
}

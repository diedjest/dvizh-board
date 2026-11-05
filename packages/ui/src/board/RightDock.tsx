import {
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from 'react';
import { useStores, useUi } from '../context';
import { t, type MessageKey } from '../i18n';
import { Icon, type IconName } from '../icons';
import {
  DOCK_KEY_STEP,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  DOCK_TABS,
  DOCK_DEFAULT_WIDTH,
  clampDockWidth,
  type DockTab,
} from '../stores/ui-store';
import { EmptyState } from '../widgets';

interface TabSpec {
  readonly icon: IconName;
  readonly label: MessageKey;
  readonly title: MessageKey;
  readonly hint: MessageKey;
}

const TAB_SPECS: Readonly<Record<DockTab, TabSpec>> = {
  algebra: {
    icon: 'algebra',
    label: 'dock.tab.algebra',
    title: 'dock.empty.algebra.title',
    hint: 'dock.empty.algebra.hint',
  },
  properties: {
    icon: 'properties',
    label: 'dock.tab.properties',
    title: 'dock.empty.properties.title',
    hint: 'dock.empty.properties.hint',
  },
  cas: {
    icon: 'cas',
    label: 'dock.tab.cas',
    title: 'dock.empty.cas.title',
    hint: 'dock.empty.cas.hint',
  },
  history: {
    icon: 'history',
    label: 'dock.tab.history',
    title: 'dock.empty.history.title',
    hint: 'dock.empty.history.hint',
  },
  scene3d: {
    icon: 'cube',
    label: 'dock.tab.scene3d',
    title: 'dock.empty.scene3d.title',
    hint: 'dock.empty.scene3d.hint',
  },
};

const tabId = (tab: DockTab): string => `dock-tab-${tab}`;
const PANEL_ID = 'dock-panel';

/**
 * The resize handle on the dock's left edge. While dragging it writes the width straight to the
 * dock element (pointer-rate data stays out of React state); the width is committed to the
 * `UiStore`, and so saved, once when the drag ends.
 */
function DockResizer({
  dockRef,
}: {
  readonly dockRef: RefObject<HTMLElement | null>;
}): ReactElement {
  const { ui } = useStores();
  const width = useUi((state) => state.dockWidth);
  const drag = useRef<{ startX: number; startWidth: number; width: number } | null>(null);
  const handle = useRef<HTMLDivElement>(null);

  const move = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    const dock = dockRef.current;
    if (current === null || dock === null) return;
    current.width = clampDockWidth(current.startWidth + (current.startX - event.clientX));
    dock.style.width = `${current.width}px`;
  };
  const end = (commit: boolean): void => {
    const current = drag.current;
    const dock = dockRef.current;
    drag.current = null;
    if (handle.current !== null) delete handle.current.dataset['dragging'];
    if (current === null) return;
    if (commit) ui.setDockWidth(current.width);
    // Hand the width back to React: it sets the same value from the store.
    if (dock !== null) dock.style.width = `${commit ? current.width : width}px`;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    let next: number | null = null;
    switch (event.key) {
      case 'ArrowLeft':
        next = width + DOCK_KEY_STEP;
        break;
      case 'ArrowRight':
        next = width - DOCK_KEY_STEP;
        break;
      case 'Home':
        next = DOCK_MIN_WIDTH;
        break;
      case 'End':
        next = DOCK_MAX_WIDTH;
        break;
      default:
        break;
    }
    if (next !== null) {
      event.preventDefault();
      ui.setDockWidth(next);
    }
  };

  return (
    <div
      ref={handle}
      className="dz-dock__resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('dock.resize')}
      aria-valuemin={DOCK_MIN_WIDTH}
      aria-valuemax={DOCK_MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      data-testid="dock-resize"
      onPointerDown={(event) => {
        const dock = dockRef.current;
        if (dock === null || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset['dragging'] = 'true';
        drag.current = {
          startX: event.clientX,
          startWidth: dock.getBoundingClientRect().width,
          width,
        };
      }}
      onPointerMove={move}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
      onLostPointerCapture={() => end(true)}
      onDoubleClick={() => ui.setDockWidth(DOCK_DEFAULT_WIDTH)}
      onKeyDown={onKeyDown}
    />
  );
}

export function RightDock(): ReactElement | null {
  const { ui } = useStores();
  const open = useUi((state) => state.dockOpen);
  const tab = useUi((state) => state.dockTab);
  const width = useUi((state) => state.dockWidth);
  // The resize handle writes to the element while dragging, so it needs the element itself.
  const dockRef = useRef<HTMLElement>(null);

  if (!open) return null;
  const spec = TAB_SPECS[tab];

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const at = DOCK_TABS.indexOf(tab);
    let next: DockTab | undefined;
    if (event.key === 'ArrowRight') next = DOCK_TABS[(at + 1) % DOCK_TABS.length];
    else if (event.key === 'ArrowLeft') {
      next = DOCK_TABS[(at - 1 + DOCK_TABS.length) % DOCK_TABS.length];
    } else if (event.key === 'Home') next = DOCK_TABS[0];
    else if (event.key === 'End') next = DOCK_TABS[DOCK_TABS.length - 1];
    if (next === undefined) return;
    event.preventDefault();
    ui.showDockTab(next);
    document.getElementById(tabId(next))?.focus();
  };

  return (
    <aside
      ref={dockRef}
      className="dz-dock"
      aria-label={t('dock.label')}
      style={{ width }}
      data-testid="dock"
    >
      <DockResizer dockRef={dockRef} />
      <div
        className="dz-dock__tabs"
        role="tablist"
        aria-label={t('dock.tabs')}
        aria-orientation="horizontal"
        onKeyDown={onTabKeyDown}
      >
        {DOCK_TABS.map((id) => (
          <TabButton key={id} tab={id} selected={id === tab} onSelect={() => ui.showDockTab(id)} />
        ))}
      </div>
      <h2 className="dz-dock__title">{t(spec.label)}</h2>
      <div
        className="dz-dock__panel"
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={tabId(tab)}
        data-testid={`dock-panel-${tab}`}
      >
        <EmptyState icon={spec.icon} title={t(spec.title)} hint={t(spec.hint)} />
      </div>
    </aside>
  );
}

interface TabButtonProps {
  readonly tab: DockTab;
  readonly selected: boolean;
  readonly onSelect: () => void;
}

function TabButton({ tab, selected, onSelect }: TabButtonProps): ReactElement {
  const spec = TAB_SPECS[tab];
  return (
    <button
      type="button"
      role="tab"
      id={tabId(tab)}
      className="dz-iconbtn"
      aria-selected={selected}
      aria-controls={PANEL_ID}
      aria-label={t(spec.label)}
      data-tip={t(spec.label)}
      tabIndex={selected ? 0 : -1}
      data-testid={`dock-tab-${tab}`}
      onClick={onSelect}
    >
      <Icon name={spec.icon} />
    </button>
  );
}

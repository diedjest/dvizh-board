import { Fragment, useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useEngine, useEngineSnapshot, sameList, useSession, useUi, useStores } from '../context';
import { t, type MessageKey } from '../i18n';
import type { IconName } from '../icons';
import { Menu, MenuItem } from '../menu';
import { useDispatch } from '../use-dispatch';
import { IconButton, Kbd } from '../widgets';

interface ToolSpec {
  /** The tool id; its command is `tool.<id>`. */
  readonly id: string;
  readonly icon: IconName;
  readonly labelKey: MessageKey;
}

interface GroupSpec {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly tools: readonly ToolSpec[];
}

/**
 * The rail's groups. A tool that no registered tool answers to (the eraser, text, formula, point) shows disabled, so the rail has the shape it will keep.
 */
export const TOOL_GROUPS: readonly GroupSpec[] = [
  {
    id: 'pointer',
    labelKey: 'rail.group.pointer',
    tools: [
      { id: 'select', icon: 'select', labelKey: 'command.tool.select' },
      { id: 'lasso', icon: 'lasso', labelKey: 'command.tool.lasso' },
      { id: 'hand', icon: 'hand', labelKey: 'command.tool.hand' },
    ],
  },
  {
    id: 'ink',
    labelKey: 'rail.group.ink',
    tools: [
      { id: 'pen', icon: 'pen', labelKey: 'command.tool.pen' },
      { id: 'highlighter', icon: 'highlighter', labelKey: 'command.tool.highlighter' },
      { id: 'laser', icon: 'laser', labelKey: 'command.tool.laser' },
      { id: 'eraser', icon: 'eraser', labelKey: 'command.tool.eraser' },
    ],
  },
  {
    id: 'shapes',
    labelKey: 'rail.group.shapes',
    tools: [
      { id: 'line', icon: 'line', labelKey: 'command.tool.line' },
      { id: 'arrow', icon: 'arrow', labelKey: 'command.tool.arrow' },
      { id: 'doubleArrow', icon: 'doubleArrow', labelKey: 'command.tool.doubleArrow' },
      { id: 'rect', icon: 'rect', labelKey: 'command.tool.rect' },
      { id: 'roundRect', icon: 'roundRect', labelKey: 'command.tool.roundRect' },
      { id: 'ellipse', icon: 'ellipse', labelKey: 'command.tool.ellipse' },
      { id: 'triangle', icon: 'triangle', labelKey: 'command.tool.triangle' },
      { id: 'rightTriangle', icon: 'rightTriangle', labelKey: 'command.tool.rightTriangle' },
      { id: 'polygon', icon: 'polygon', labelKey: 'command.tool.polygon' },
      { id: 'polyline', icon: 'polyline', labelKey: 'command.tool.polyline' },
    ],
  },
  {
    id: 'content',
    labelKey: 'rail.group.content',
    tools: [
      { id: 'text', icon: 'text', labelKey: 'command.tool.text' },
      { id: 'formula', icon: 'formula', labelKey: 'command.tool.formula' },
    ],
  },
  {
    id: 'point',
    labelKey: 'rail.group.point',
    tools: [{ id: 'point', icon: 'point', labelKey: 'command.tool.point' }],
  },
];

export const TOOL_LABEL_KEYS: Readonly<Record<string, MessageKey>> = Object.fromEntries(
  TOOL_GROUPS.flatMap((group) => group.tools.map((tool) => [tool.id, tool.labelKey] as const)),
);

/** How long a press must last to open a flyout (touch and pen have no right click). */
const LONG_PRESS_MS = 450;

interface ToolGroupProps {
  readonly group: GroupSpec;
  readonly available: readonly string[];
  readonly activeTool: string;
}

function ToolGroup({ group, available, activeTool }: ToolGroupProps): ReactElement {
  const engine = useEngine();
  const { ui } = useStores();
  const dispatch = useDispatch();
  const remembered = useUi((state) => state.groupTools[group.id]);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  const isAvailable = (tool: ToolSpec): boolean => available.includes(tool.id);
  // The tool the button stands for: the active one if it is in this group, else the last picked,
  // else the first that exists.
  const shown =
    group.tools.find((tool) => tool.id === activeTool) ??
    group.tools.find((tool) => tool.id === remembered && isAvailable(tool)) ??
    group.tools.find(isAvailable) ??
    group.tools[0]!;
  const hasFlyout = group.tools.length > 1;
  const active = shown.id === activeTool;
  const shortcuts = engine.commands.shortcutsOf(`tool.${shown.id}`);
  const usable = isAvailable(shown);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  useEffect(
    () => () => {
      if (pressTimer.current !== null) clearTimeout(pressTimer.current);
    },
    [],
  );

  const choose = (tool: ToolSpec): void => {
    ui.setGroupTool(group.id, tool.id);
    dispatch(`tool.${tool.id}`);
  };

  return (
    <div className="dz-toolgroup" data-has-flyout={hasFlyout} data-testid={`toolgroup-${group.id}`}>
      <IconButton
        ref={buttonRef}
        icon={shown.icon}
        label={t(shown.labelKey)}
        shortcuts={shortcuts}
        tipNote={usable ? undefined : t('rail.unavailable')}
        tipSide="right"
        pressed={active}
        disabled={!usable}
        expanded={hasFlyout ? open : undefined}
        hasPopup={hasFlyout ? 'menu' : undefined}
        testId={`tool-${shown.id}`}
        onClick={() => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          // A second press on the tool that is already active opens its flyout.
          if (hasFlyout && active) setOpen((value) => !value);
          else choose(shown);
        }}
        onKeyDown={(event) => {
          if (hasFlyout && usable && (event.key === 'ArrowRight' || event.key === 'ArrowDown')) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (hasFlyout) setOpen(true);
        }}
        onPointerDown={(event) => {
          if (!hasFlyout || !usable || event.button !== 0) return;
          longPressed.current = false;
          pressTimer.current = setTimeout(() => {
            longPressed.current = true;
            setOpen(true);
          }, LONG_PRESS_MS);
        }}
        onPointerUp={() => {
          if (pressTimer.current !== null) clearTimeout(pressTimer.current);
        }}
        onPointerLeave={() => {
          if (pressTimer.current !== null) clearTimeout(pressTimer.current);
        }}
      />
      {open && hasFlyout && (
        <Menu label={t(group.labelKey)} onClose={close}>
          {group.tools.map((tool) => {
            const toolShortcuts = engine.commands.shortcutsOf(`tool.${tool.id}`);
            const first = toolShortcuts[0];
            return (
              <MenuItem
                key={tool.id}
                icon={tool.icon}
                label={t(tool.labelKey)}
                checked={tool.id === activeTool}
                disabled={!isAvailable(tool)}
                hint={isAvailable(tool) ? undefined : t('rail.unavailable')}
                shortcut={first === undefined ? undefined : <Kbd chord={first} />}
                testId={`flyout-${tool.id}`}
                onChoose={() => {
                  choose(tool);
                  close(true);
                }}
              />
            );
          })}
        </Menu>
      )}
    </div>
  );
}

export function ToolRail(): ReactElement {
  const available = useEngineSnapshot((snapshot) => snapshot.toolIds, sameList);
  const activeTool = useSession((state) => state.activeTool);
  return (
    <div className="dz-rail" role="group" aria-label={t('rail.label')} data-testid="tool-rail">
      {TOOL_GROUPS.map((group, index) => (
        <Fragment key={group.id}>
          {(index === 1 || index === 3) && <div className="dz-rail__sep" role="separator" />}
          <ToolGroup group={group} available={available} activeTool={activeTool} />
        </Fragment>
      ))}
    </div>
  );
}

/** The label of a tool for display; the id itself for a tool the rail does not know. */
export function toolLabel(id: string): string {
  const key = TOOL_LABEL_KEYS[id];
  return key === undefined ? id : t(key);
}

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useEngine, useSelectionInfo } from '../context';
import { t, type MessageKey } from '../i18n';
import type { IconName } from '../icons';
import { useDispatch } from '../use-dispatch';
import { IconButton } from '../widgets';
import { StyleControls } from './StyleControls';

interface ArrangeAction {
  readonly command: string;
  readonly icon: IconName;
  readonly label: MessageKey;
}

const ALIGN: readonly ArrangeAction[] = [
  { command: 'selection.align.left', icon: 'alignLeft', label: 'selection.align.left' },
  { command: 'selection.align.hcenter', icon: 'alignHCenter', label: 'selection.align.hcenter' },
  { command: 'selection.align.right', icon: 'alignRight', label: 'selection.align.right' },
  { command: 'selection.align.top', icon: 'alignTop', label: 'selection.align.top' },
  { command: 'selection.align.vcenter', icon: 'alignVCenter', label: 'selection.align.vcenter' },
  { command: 'selection.align.bottom', icon: 'alignBottom', label: 'selection.align.bottom' },
];

const DISTRIBUTE: readonly ArrangeAction[] = [
  {
    command: 'selection.distribute.horizontal',
    icon: 'distributeH',
    label: 'selection.distribute.horizontal',
  },
  {
    command: 'selection.distribute.vertical',
    icon: 'distributeV',
    label: 'selection.distribute.vertical',
  },
];

const ORDER: readonly ArrangeAction[] = [
  { command: 'selection.order.front', icon: 'bringFront', label: 'selection.order.front' },
  { command: 'selection.order.forward', icon: 'bringForward', label: 'selection.order.forward' },
  { command: 'selection.order.backward', icon: 'sendBackward', label: 'selection.order.backward' },
  { command: 'selection.order.back', icon: 'sendBack', label: 'selection.order.back' },
];

interface ArrangeMenuProps {
  readonly canAlign: boolean;
  readonly canDistribute: boolean;
  readonly canOrder: boolean;
}

/** A panel with align, distribute and z-order buttons; each is a command. */
function ArrangeMenu({ canAlign, canDistribute, canOrder }: ArrangeMenuProps): ReactElement {
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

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

  const section = (
    heading: MessageKey,
    actions: readonly ArrangeAction[],
    enabled: boolean,
  ): ReactElement => (
    <div role="group" aria-label={t(heading)} className="dz-arrange__section">
      <span className="dz-arrange__heading">{t(heading)}</span>
      <div className="dz-ink__group">
        {actions.map(({ command, icon, label }) => (
          <IconButton
            key={command}
            icon={icon}
            label={t(label)}
            disabled={!enabled}
            testId={`arrange-${command.slice('selection.'.length)}`}
            onClick={() => dispatch(command)}
          />
        ))}
      </div>
    </div>
  );

  return (
    <div
      className="dz-colorpicker"
      ref={wrapRef}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <IconButton
        ref={triggerRef}
        icon="arrange"
        label={t('selection.arrange')}
        expanded={open}
        testId="selection-arrange"
        onClick={() => setOpen(!open)}
      />
      {open && (
        <div
          role="dialog"
          aria-label={t('selection.arrange')}
          className="dz-colorpop dz-arrange"
          data-align="start"
          data-testid="selection-arrange-panel"
        >
          {section('selection.heading.align', ALIGN, canAlign)}
          {section('selection.heading.distribute', DISTRIBUTE, canDistribute)}
          {section('selection.heading.order', ORDER, canOrder)}
        </div>
      )}
    </div>
  );
}

/**
 * The context bar's controls for the selection (ARCHITECTURE.md section 14): the style the items
 * share, group and ungroup, duplicate, lock, arrange, delete. Each button is a command; whether it
 * is offered comes from the engine's `selectionInfo`, so a button is never enabled for something
 * the command would refuse.
 */
export function SelectionOptions(): ReactElement {
  const dispatch = useDispatch();
  const engine = useEngine();
  const info = useSelectionInfo();
  const readOnly = engine.board.view.readOnly;
  const canEdit = !readOnly && info.canArrange;
  const showLock = info.free > 0 || info.locked === 0;

  return (
    <div
      className="dz-ink"
      role="group"
      aria-label={t('selection.options')}
      data-testid="selection-options"
    >
      <span data-testid="selection-count">
        {t('context.selection.some', { count: info.count })}
      </span>
      {info.stroke !== null && (
        <StyleControls
          stroke={info.stroke}
          fill={info.fill}
          testId="selection-style"
          onStroke={(stroke) => dispatch('selection.style', { stroke })}
          onFill={(fill) => dispatch('selection.style', { fill })}
        />
      )}
      <div className="dz-ink__group">
        <IconButton
          icon="group"
          label={t('selection.group')}
          shortcuts={engine.commands.shortcutsOf('selection.group')}
          disabled={!info.canGroup}
          testId="selection-group"
          onClick={() => dispatch('selection.group')}
        />
        <IconButton
          icon="ungroup"
          label={t('selection.ungroup')}
          shortcuts={engine.commands.shortcutsOf('selection.ungroup')}
          disabled={!info.canUngroup}
          testId="selection-ungroup"
          onClick={() => dispatch('selection.ungroup')}
        />
        <IconButton
          icon="duplicate"
          label={t('selection.duplicate')}
          shortcuts={engine.commands.shortcutsOf('selection.duplicate')}
          disabled={!canEdit}
          testId="selection-duplicate"
          onClick={() => dispatch('selection.duplicate')}
        />
        <ArrangeMenu
          canAlign={canEdit && info.canAlign}
          canDistribute={canEdit && info.canDistribute}
          canOrder={canEdit}
        />
        {showLock ? (
          <IconButton
            icon="lock"
            label={t('selection.lock')}
            disabled={readOnly}
            testId="selection-lock"
            onClick={() => dispatch('selection.lock')}
          />
        ) : (
          <IconButton
            icon="unlock"
            label={t('selection.unlock')}
            disabled={readOnly}
            testId="selection-unlock"
            onClick={() => dispatch('selection.unlock')}
          />
        )}
        <IconButton
          icon="trash"
          label={t('selection.delete')}
          shortcuts={engine.commands.shortcutsOf('selection.delete')}
          disabled={!canEdit}
          testId="selection-delete"
          onClick={() => dispatch('selection.delete')}
        />
      </div>
      {info.locked > 0 && <span>{t('selection.locked', { count: info.locked })}</span>}
    </div>
  );
}

/**
 * A popup menu (`role="menu"`) with the keyboard behavior of the ARIA menu pattern: arrows move,
 * Home and End jump, Enter and Space choose, Esc closes and returns focus to the opener, Tab
 * closes, a click outside closes. Used by the tool flyouts and the app menu.
 */
import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Icon, type IconName } from './icons';

export interface MenuProps {
  /** The accessible name. */
  readonly label: string;
  /**
   * Closes the menu. `restoreFocus` is true when the user left with the keyboard (Esc or a
   * choice), so focus should go back to the opener.
   */
  readonly onClose: (restoreFocus: boolean) => void;
  readonly className?: string;
  readonly children: ReactNode;
}

const ITEM_SELECTOR = '[role^="menuitem"]:not(:disabled)';

export function Menu({ label, onClose, className, children }: MenuProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);

  // Focus the checked item, else the first enabled one.
  useEffect(() => {
    const items = ref.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR);
    if (items === undefined) return;
    const checked = [...items].find((item) => item.getAttribute('aria-checked') === 'true');
    (checked ?? items[0])?.focus();
  }, []);

  // A press outside the menu's wrapper (the opener lives in it) closes it.
  useEffect(() => {
    const wrapper = ref.current?.parentElement;
    const onPress = (event: PointerEvent): void => {
      if (wrapper && event.target instanceof Node && !wrapper.contains(event.target)) {
        onClose(false);
      }
    };
    document.addEventListener('pointerdown', onPress, true);
    return () => document.removeEventListener('pointerdown', onPress, true);
  }, [onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (index: number): void => {
      event.preventDefault();
      items[(index + items.length) % items.length]?.focus();
    };
    switch (event.key) {
      case 'ArrowDown':
        focusAt(at + 1);
        break;
      case 'ArrowUp':
        focusAt(at < 0 ? items.length - 1 : at - 1);
        break;
      case 'Home':
        focusAt(0);
        break;
      case 'End':
        focusAt(items.length - 1);
        break;
      case 'Escape':
        // Handled here: the page-level Esc (cancel) must not also run.
        event.preventDefault();
        onClose(true);
        break;
      case 'Tab':
        onClose(false);
        break;
      default:
        break;
    }
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className={className === undefined ? 'dz-menu' : `dz-menu ${className}`}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

export interface MenuItemProps {
  readonly label: string;
  readonly icon?: IconName;
  readonly onChoose: () => void;
  readonly disabled?: boolean;
  /** Makes it a radio item: `true` when it is the chosen one. */
  readonly checked?: boolean;
  readonly shortcut?: ReactNode;
  readonly hint?: string;
  readonly testId?: string;
}

export function MenuItem({
  label,
  icon,
  onChoose,
  disabled,
  checked,
  shortcut,
  hint,
  testId,
}: MenuItemProps): ReactElement {
  const radio = checked !== undefined;
  return (
    <button
      type="button"
      role={radio ? 'menuitemradio' : 'menuitem'}
      aria-checked={radio ? checked : undefined}
      tabIndex={-1}
      disabled={disabled}
      className="dz-menu__item"
      data-testid={testId}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        onChoose();
      }}
    >
      {icon !== undefined && <Icon name={icon} />}
      <span className="dz-menu__label">{label}</span>
      {hint !== undefined && <span className="dz-menu__hint">{hint}</span>}
      {shortcut}
      {radio && (
        <span className="dz-menu__check" aria-hidden="true">
          {checked ? <Icon name="check" /> : null}
        </span>
      )}
    </button>
  );
}

export function MenuHeading({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <div className="dz-menu__heading" aria-hidden="true">
      {children}
    </div>
  );
}

export function MenuSeparator(): ReactElement {
  return <div className="dz-menu__sep" role="separator" />;
}

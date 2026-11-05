/** Small building blocks of the chrome: icon buttons, keycaps, empty states. */
import type { MouseEvent, ReactElement, ReactNode, Ref } from 'react';
import { Icon, type IconName } from './icons';
import { chordKeycaps, labelWithShortcut } from './shortcuts';

export interface IconButtonProps {
  readonly icon: IconName;
  /** The accessible name. Also the tooltip. */
  readonly label: string;
  /** Shortcuts to show after the label in the tooltip, as chord text. */
  readonly shortcuts?: readonly string[];
  /** Extra tooltip text after the label and shortcut. */
  readonly tipNote?: string;
  readonly onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly disabled?: boolean;
  /** Toggle buttons: `true` when on. */
  readonly pressed?: boolean;
  readonly expanded?: boolean;
  readonly hasPopup?: 'menu';
  readonly tipSide?: 'bottom' | 'bottom-end' | 'right' | 'top' | 'left';
  readonly testId?: string;
  readonly className?: string;
  readonly ref?: Ref<HTMLButtonElement>;
  readonly onKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  readonly onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onPointerDown?: (event: React.PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerUp?: (event: React.PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerLeave?: (event: React.PointerEvent<HTMLButtonElement>) => void;
}

export function IconButton({
  icon,
  label,
  shortcuts,
  tipNote,
  pressed,
  expanded,
  hasPopup,
  tipSide = 'bottom',
  testId,
  className,
  ref,
  ...handlers
}: IconButtonProps): ReactElement {
  const tip = labelWithShortcut(label, shortcuts ?? []);
  return (
    <button
      ref={ref}
      type="button"
      className={className === undefined ? 'dz-iconbtn' : `dz-iconbtn ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-haspopup={hasPopup}
      data-tip={tipNote === undefined ? tip : `${tip} – ${tipNote}`}
      data-tip-side={tipSide === 'bottom' ? undefined : tipSide}
      data-testid={testId}
      {...handlers}
    >
      <Icon name={icon} />
    </button>
  );
}

/** The keycaps of one chord: `<kbd>Ctrl</kbd><kbd>K</kbd>`. */
export function Kbd({ chord }: { readonly chord: string }): ReactElement | null {
  const caps = chordKeycaps(chord);
  if (caps.length === 0) return null;
  return (
    <span className="dz-kbd" aria-hidden="true">
      {caps.map((cap, index) => (
        <kbd key={`${index}:${cap}`}>{cap}</kbd>
      ))}
    </span>
  );
}

export interface EmptyStateProps {
  readonly icon: IconName;
  readonly title: string;
  readonly hint?: string;
  readonly children?: ReactNode;
}

/** What an empty panel shows: a plain statement, never a control that does nothing. */
export function EmptyState({ icon, title, hint, children }: EmptyStateProps): ReactElement {
  return (
    <div className="dz-empty">
      <Icon name={icon} />
      <p className="dz-empty__title">{title}</p>
      {hint !== undefined && <p className="dz-empty__hint">{hint}</p>}
      {children}
    </div>
  );
}

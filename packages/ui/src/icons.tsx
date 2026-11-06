/**
 * The icon set: 24 x 24 outline glyphs drawn for this app, one stroke weight, `currentColor`.
 * Icons are decoration (`aria-hidden`); the control that holds one carries the accessible name.
 */
import type { ReactElement, ReactNode } from 'react';

const GLYPHS = {
  back: <path d="M15 5l-7 7 7 7" />,
  boards: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 010 11H11" />
    </>
  ),
  redo: (
    <>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 000 11H13" />
    </>
  ),
  chevronLeft: <path d="M14.5 6l-6 6 6 6" />,
  chevronRight: <path d="M9.5 6l6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="M20 20l-4.5-4.5" />
    </>
  ),
  more: (
    <>
      <circle cx="6" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="18" cy="12" r="1.2" />
    </>
  ),
  fit: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  dock: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M14.5 4.5v15" />
    </>
  ),
  pages: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M3.5 14.5h17" />
    </>
  ),
  page: (
    <>
      <path d="M7 3.5h7l4 4V19a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 015 19V5A1.5 1.5 0 017 3.5z" />
      <path d="M14 3.5V8h4" />
    </>
  ),
  pencil: (
    <>
      <path d="M4 20l1-4L16.5 4.5a2 2 0 013 3L8 19z" />
      <path d="M14 7l3 3" />
    </>
  ),
  trash: (
    <>
      <path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7" />
      <path d="M10.5 11v5M13.5 11v5" />
    </>
  ),
  select: <path d="M6 3.5l12.5 7.2-5.4 1.5-2.1 5.6z" />,
  lasso: (
    <>
      <path
        d="M12 4.5c4.7 0 8 2.1 8 4.8s-3.3 4.8-8 4.8-8-2.1-8-4.8 3.3-4.8 8-4.8z"
        strokeDasharray="2.6 2.2"
      />
      <path d="M9.5 14c-.8 1.6-.4 3.2 1 4s2.6.5 3.2-.7" />
    </>
  ),
  hand: (
    <>
      <path d="M8 13V6.5a1.5 1.5 0 013 0V11" />
      <path d="M11 5.5v-1a1.5 1.5 0 013 0V11" />
      <path d="M14 6.5a1.5 1.5 0 013 0V14a6 6 0 01-6 6h-.5a5 5 0 01-4-2l-3-4.2a1.5 1.5 0 012.4-1.8L8 14" />
    </>
  ),
  pen: (
    <>
      <path d="M4 20l1.2-4.2L15.5 5.5l3 3L8.2 18.8z" />
      <path d="M13.5 7.5l3 3" />
    </>
  ),
  highlighter: (
    <>
      <path d="M13 4.5l6.5 6.5-7 7-6.5-6.5z" />
      <path d="M5.5 13.5L4 19l5.5-1.5" />
      <path d="M12 20h8" />
    </>
  ),
  laser: (
    <>
      <circle cx="9" cy="15" r="2.2" />
      <path d="M11 13l8-8" />
      <path d="M15.5 4.5L19.5 8.5" />
      <path d="M4.5 9.5l1.5 1M10.5 3.5l1 1.5M4 15H2.5" />
    </>
  ),
  eraser: (
    <>
      <path d="M5.5 14.5l8-8a2 2 0 012.8 0l3 3a2 2 0 010 2.8l-7.2 7.2H8z" />
      <path d="M9 11l5 5" />
    </>
  ),
  line: (
    <>
      <path d="M6 18L18 6" />
      <circle cx="5.5" cy="18.5" r="1.3" />
      <circle cx="18.5" cy="5.5" r="1.3" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 19L18 6" />
      <path d="M11 6h7v7" />
    </>
  ),
  doubleArrow: (
    <>
      <path d="M6 18L18 6" />
      <path d="M11 6h7v7" />
      <path d="M13 18H6v-7" />
    </>
  ),
  rect: <rect x="4" y="6.5" width="16" height="11" rx="1.5" />,
  roundRect: <rect x="4" y="6.5" width="16" height="11" rx="5" />,
  ellipse: <ellipse cx="12" cy="12" rx="8" ry="6" />,
  triangle: <path d="M12 5L20 18H4z" />,
  rightTriangle: <path d="M5 5v14h14z" />,
  polygon: <path d="M12 4l7.6 5.5-2.9 9H7.3l-2.9-9z" />,
  polyline: (
    <>
      <path d="M4 17l5-8 5 5 6-8" />
      <circle cx="4" cy="17" r="1.2" />
      <circle cx="20" cy="6" r="1.2" />
    </>
  ),
  text: <path d="M5 6.5V5h14v1.5M12 5v14M9 19h6" />,
  formula: <path d="M17.5 5.5H7l5.5 6.5L7 18.5h10.5" />,
  point: (
    <>
      <circle cx="12" cy="12" r="2.2" />
      <circle cx="12" cy="12" r="7" strokeDasharray="2 3" />
    </>
  ),
  algebra: (
    <>
      <path d="M8 20c2 0 3-1 3-4V8c0-3 1-4 3-4" />
      <path d="M7 11.5h6.5" />
      <path d="M15.5 13.5l4.5 6M20 13.5l-4.5 6" />
    </>
  ),
  properties: (
    <>
      <path d="M4 7h8M16 7h4M4 17h3M11 17h9" />
      <circle cx="14" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  cas: (
    <>
      <path d="M5 6l6 6-6 6" />
      <path d="M13 18.5h6.5" />
    </>
  ),
  history: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  cube: (
    <>
      <path d="M12 3.5l7.5 4.2v8.6L12 20.5l-7.5-4.2V7.7z" />
      <path d="M4.5 7.7L12 12l7.5-4.3M12 12v8.5" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="3.8" />
      <path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6L18 18M18 6l-1.4 1.4M7.4 16.6L6 18" />
    </>
  ),
  moon: <path d="M19.5 14.5A7.5 7.5 0 019.5 4.5a7.5 7.5 0 1010 10z" />,
  monitor: (
    <>
      <rect x="3.5" y="4.5" width="17" height="11.5" rx="2" />
      <path d="M9 20h6M12 16v4" />
    </>
  ),
  touch: (
    <>
      <path d="M9 11V6.5a1.5 1.5 0 013 0V11" />
      <path d="M12 9.5a1.5 1.5 0 013 0V12M15 11a1.5 1.5 0 013 0v4a6 6 0 01-6 6h-.5a5 5 0 01-4-2l-2.5-3.5A1.5 1.5 0 018 13.5L9 15" />
    </>
  ),
  keyboard: (
    <>
      <rect x="3.5" y="6.5" width="17" height="11" rx="2" />
      <path d="M7 10.5h.01M10 10.5h.01M13 10.5h.01M16 10.5h.01M8 14h8" />
    </>
  ),
  group: (
    <>
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
      <rect x="11.5" y="11.5" width="9" height="9" rx="1.5" />
      <path d="M3.5 16v1.5M3.5 20.5H8M20.5 8V3.5H16" strokeDasharray="0.1 2.6" />
    </>
  ),
  ungroup: (
    <>
      <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1.5" />
      <rect x="13" y="13" width="7.5" height="7.5" rx="1.5" />
    </>
  ),
  duplicate: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6A2 2 0 0013.5 4H6A2 2 0 004 6v7.5A2 2 0 006 15.5h2.5" />
    </>
  ),
  lock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" />
    </>
  ),
  unlock: (
    <>
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 016.8-1.2" />
    </>
  ),
  arrange: (
    <>
      <rect x="4" y="4" width="9" height="9" rx="1.5" />
      <rect x="11" y="11" width="9" height="9" rx="1.5" />
    </>
  ),
  alignLeft: <path d="M4 4v16M8 7h12M8 14h7" />,
  alignHCenter: <path d="M12 4v16M5 7h14M8 14h8" />,
  alignRight: <path d="M20 4v16M4 7h12M9 14h7" />,
  alignTop: <path d="M4 4h16M7 8v12M14 8v7" />,
  alignVCenter: <path d="M4 12h16M7 5v14M14 8v8" />,
  alignBottom: <path d="M4 20h16M7 4v12M14 9v7" />,
  distributeH: <path d="M4 4v16M20 4v16M12 8v8" />,
  distributeV: <path d="M4 4h16M4 20h16M8 12h8" />,
  bringFront: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="1.5" />
      <path d="M4 15V5.5A1.5 1.5 0 015.5 4H15" />
    </>
  ),
  bringForward: (
    <>
      <path d="M12 4l7 4-7 4-7-4z" />
      <path d="M5 13l7 4 7-4" opacity="0.5" />
    </>
  ),
  sendBackward: (
    <>
      <path d="M12 12l7 4-7 4-7-4z" />
      <path d="M5 8l7-4 7 4" opacity="0.5" />
    </>
  ),
  sendBack: (
    <>
      <rect x="4" y="4" width="11" height="11" rx="1.5" />
      <path d="M9 20h9.5a1.5 1.5 0 001.5-1.5V9" />
    </>
  ),
  eyedropper: (
    <>
      <path d="M14 5l5 5M16.5 3.5a2.1 2.1 0 013 3L17 9l-3-3z" />
      <path d="M14 8l-8 8-1.5 4 4-1.5 8-8" />
    </>
  ),
  noColor: (
    <>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M6.7 17.3l10.6-10.6" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 12h16M12 4v16" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof GLYPHS;

export interface IconProps {
  readonly name: IconName;
  readonly className?: string;
}

export function Icon({ name, className }: IconProps): ReactElement {
  return (
    <svg
      className={className === undefined ? 'dz-icon' : `dz-icon ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {GLYPHS[name]}
    </svg>
  );
}

/** The product mark: a plane with a curve through it. Uses `currentColor`. */
export function BrandMark({ className }: { readonly className?: string }): ReactElement {
  return (
    <svg
      className={className ?? 'dz-brand__mark'}
      viewBox="0 0 40 40"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="3" width="34" height="34" rx="9" />
      <path d="M9 20h22M20 9v22" opacity="0.35" />
      <path d="M10 29c5 0 6-10 10-10s5-6 10-8" />
    </svg>
  );
}

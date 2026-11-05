# Dvizh Board visual language

ARCHITECTURE.md sets structure. This file sets appearance. The chrome tokens live in
`packages/ui/src/styles/tokens.css`, which is the only stylesheet that may contain a color
literal. A unit test (`packages/ui/test/styles.test.ts`) enforces that, that every `var(--dz-*)`
is defined, that the light and dark themes define the same names, and that a control is 32 px
(44 px in touch mode).

## Principles

1. **The board is the subject.** Chrome is quiet: low contrast surfaces, thin 1 px borders, no
   gradients, no heavy shadows. The one saturated color is the accent, and it marks only what is
   active, selected or focused.
2. **Compact and precise.** Controls are 32 px, text is 13 px, icons are 18 px. Everything sits on
   a 4 px grid. A dense layout is fine because every target still meets the minimum size.
3. **Math content comes first.** Chrome never competes with formulas and graphs. The board paper
   keeps its own colors (the schema's theme tokens); a dark chrome does not darken the paper.
4. **Plain empty states.** A panel with nothing to show says so in one sentence. It has no
   disabled buttons, no placeholder inputs and no fake data.
5. **Honest controls.** A tool that does not exist yet is shown disabled, with a tooltip saying
   so, and is not a tab stop. Nothing pretends to work.
6. **Keyboard and touch are first class.** Every control is reachable and labeled. Touch mode
   makes every control 44 px.

## Layout

```
+---------------------------------------------------------------+
| TopBar (44)  back, title, undo/redo | palette | pages, dock, menu|
+----+------------------------------------------+---------------+
|Rail|  BoardCanvas                             | RightDock     |
|48  |  ContextBar (floats at top centre)       | 240..520      |
|    |                                          | (default 320) |
+----+------------------------------------------+---------------+
| PageStrip (44, optional)                                      |
| StatusBar (32)  save, snap | cursor, zoom, strip toggle        |
+---------------------------------------------------------------+
```

| Part      | Size                           | Notes                                                               |
| --------- | ------------------------------ | ------------------------------------------------------------------- |
| TopBar    | 44 px high (56 touch)          | Three columns: left and right shrink, palette is centred            |
| ToolRail  | 48 px wide (60 touch)          | Groups separated by a 1 px rule; a corner mark shows a flyout       |
| RightDock | 240 to 520 px, default 320     | Resized by drag, arrow keys (16 px), Home, End; double click resets |
| PageStrip | 44 px high (56 touch)          | Hidden from the status bar toggle                                   |
| StatusBar | 32 px high (44 touch)          | Save state, snap, cursor, zoom                                      |
| Palette   | 560 px wide, 12 % from the top | Modal; one tab stop                                                 |
| Window    | 640 x 480 smallest             | The canvas keeps at least 150 px each way                           |

The page never scrolls. `.dz-board` clips its overflow, so tooltips and the resize handle can
reach past an edge without creating scrollable area.

## Spacing scale

A 4 px base. Use these tokens, not raw pixel values.

| Token       | px  | Typical use                               |
| ----------- | --- | ----------------------------------------- |
| `--dz-sp-1` | 2   | Gap between keycaps, icon corner mark     |
| `--dz-sp-2` | 4   | Gap inside a control group, tight padding |
| `--dz-sp-3` | 8   | Control padding, gap between controls     |
| `--dz-sp-4` | 12  | Section padding, bar gaps                 |
| `--dz-sp-5` | 16  | Panel padding                             |
| `--dz-sp-6` | 24  | Gap between page sections                 |
| `--dz-sp-7` | 32  | Large separation, library bottom padding  |
| `--dz-sp-8` | 48  | Library top padding                       |

## Type scale

UI font: `Segoe UI Variable Text`, then `Segoe UI`, the system font, `Roboto`, sans-serif.
Mono (keycaps, coordinates): `Cascadia Mono`, `SF Mono`, `Consolas`. Body text is `--dz-fs-md` at
a 1.45 line height; headings are tight (1.25). Weights: 400 text, 500 emphasis, 600 headings and
active labels. Only these three weights are used.

| Token         | px  | Use                                  |
| ------------- | --- | ------------------------------------ |
| `--dz-fs-xs`  | 11  | Keycaps, corner notes                |
| `--dz-fs-sm`  | 12  | Status bar, captions, section labels |
| `--dz-fs-md`  | 13  | Default UI text                      |
| `--dz-fs-lg`  | 15  | Palette input, dialog text           |
| `--dz-fs-xl`  | 20  | Library heading                      |
| `--dz-fs-2xl` | 28  | Reserved for splash and onboarding   |

Text is never set below 11 px. Labels are sentence case; the only uppercase text is the small
section label in the library.

## Radius

| Token              | px  | Use                                                 |
| ------------------ | --- | --------------------------------------------------- |
| `--dz-radius-sm`   | 4   | Keycaps, small inline chips                         |
| `--dz-radius-md`   | 6   | Buttons, inputs, menu items, tabs                   |
| `--dz-radius-lg`   | 10  | Menus, library rows, empty state tiles              |
| `--dz-radius-xl`   | 14  | Palette                                             |
| `--dz-radius-full` | 999 | Pills: the context bar, the palette trigger, toasts |

## Elevation

Elevation is shadow only; surfaces do not change color with height. A 1 px border always
accompanies the shadow so the edge stays visible in dark mode, where shadows nearly vanish.

| Token         | Use                                                        |
| ------------- | ---------------------------------------------------------- |
| none          | Bars, rail, dock, page strip (flat, separated by a border) |
| `--dz-elev-1` | The context bar pill; a hovered library row                |
| `--dz-elev-2` | Menus and flyouts; toasts                                  |
| `--dz-elev-3` | The command palette                                        |

Layers: chrome 10, flyout 30, palette 50, toast 60 (`--dz-z-*`).

## Color tokens

`html[data-theme]` is always `light` or `dark`. It is resolved from the preference
(Match system, Light, Dark) and the system setting, and set before the first paint. There is no
`prefers-color-scheme` media query in the stylesheets.

Surfaces are layered from the outside in: app background, chrome (bars and panels), raised
(menus, the palette, the page tab in use). Text contrast was computed against WCAG: every text
pair below is at least 4.5:1, and body text on chrome is 16:1 (light) and 15:1 (dark).

| Token                 | Light     | Dark       | Use                                     |
| --------------------- | --------- | ---------- | --------------------------------------- |
| `--dz-bg-app`         | `#e8eaef` | `#0c0e12`  | Behind everything, library background   |
| `--dz-bg-chrome`      | `#f6f7f9` | `#14171c`  | Bars, rail, dock, status bar            |
| `--dz-bg-raised`      | `#ffffff` | `#1c2027`  | Menus, palette, inputs, active page tab |
| `--dz-bg-hover`       | `#e9ebf0` | `#1f232b`  | Hover on a control                      |
| `--dz-bg-active`      | `#dfe3ea` | `#272c36`  | Pressed control                         |
| `--dz-border`         | `#dcdfe6` | `#262b35`  | Dividers, panel edges                   |
| `--dz-border-strong`  | `#c3c8d2` | `#363c49`  | Input and button outlines               |
| `--dz-text`           | `#181b22` | `#e7eaf1`  | Primary text                            |
| `--dz-text-muted`     | `#4f596c` | `#9ba4b6`  | Secondary text, icons at rest           |
| `--dz-text-subtle`    | `#5f687b` | `#8590a3`  | Hints, placeholders                     |
| `--dz-accent`         | `#3a56d4` | `#8fa3ff`  | Active tool, primary button, links      |
| `--dz-accent-hover`   | `#2f47b5` | `#a9b8ff`  | Primary button hover                    |
| `--dz-accent-soft`    | `#e4e8fb` | `#262e57`  | Active tool and tab background          |
| `--dz-accent-text`    | `#ffffff` | `#0b1031`  | Text on `--dz-accent`                   |
| `--dz-accent-on-soft` | `#2a3fa8` | `#c3ceff`  | Icon and text on `--dz-accent-soft`     |
| `--dz-danger`         | `#b3261e` | `#ff8c82`  | Destructive action, error text          |
| `--dz-danger-soft`    | `#fcebea` | `#3b1f1d`  | Error banner background                 |
| `--dz-danger-text`    | `#ffffff` | `#2b0b08`  | Text on `--dz-danger`                   |
| `--dz-success`        | `#1e7a4a` | `#5fcf97`  | Saved indicator                         |
| `--dz-warning`        | `#9a5b00` | `#f0b24d`  | Unsaved and read-only indicators        |
| `--dz-focus`          | `#3a56d4` | `#8fa3ff`  | Focus ring                              |
| `--dz-scrim`          | 35 % ink  | 60 % black | Behind the palette                      |

Never use a hue as the only signal. The save indicator, for example, pairs its dot color with
text; a disabled tool pairs reduced contrast with `disabled` and a tooltip.

## Icons

Stroke icons drawn on a 24 x 24 grid, 1.6 px stroke, round caps and joins, `currentColor`.
They are shown at `--dz-icon`: 18 px (22 px in touch mode). An icon is decoration: the button
that holds it carries the accessible name, and the icon is `aria-hidden`.

## Controls

| Control             | Size                                              |
| ------------------- | ------------------------------------------------- |
| Icon button         | `--dz-control` square: 32 px, 44 px in touch mode |
| Text button         | `--dz-control` high, 12 px horizontal padding     |
| Input               | `--dz-control` high                               |
| Menu item           | `--dz-control` high                               |
| Tab (dock, page)    | `--dz-control` high                               |
| Status bar controls | `--dz-control` high, which fixes the bar's height |

The 32 px minimum applies to every `button`, `tab` and `input` in the application, and the 44 px
minimum applies to the same elements in touch mode; an end-to-end test measures them all. The one
exception is the dock's drag handle, which is a thin separator: it is 8 px wide (20 px in touch
mode) and has a keyboard equivalent.

Touch mode is a preference (Automatic, On, Off). Automatic turns it on when the primary pointer is
coarse. It changes tokens only (`--dz-control`, `--dz-icon`, the bar heights, the rail width), so
no component has a touch-only code path.

### States

| State                      | Treatment                                                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rest                       | Icon in `--dz-text-muted`, no background                                                                                                              |
| Hover                      | `--dz-bg-hover` background, icon in `--dz-text`                                                                                                       |
| Pressed                    | `--dz-bg-active`                                                                                                                                      |
| Active (tool, tab, toggle) | `--dz-accent-soft` background, icon in `--dz-accent-on-soft`, `aria-pressed` or `aria-selected`                                                       |
| Disabled                   | 40 to 50 % opacity (icon buttons 40, text buttons 50), default cursor, removed from the tab order, tooltip says why                                   |
| Focus                      | 2 px `--dz-focus` ring, 1 px offset, for keyboard focus only (`:focus-visible`). The canvas draws it inset, and the dock handle draws its accent line |

### Tooltips

A control with an icon only has a tooltip (CSS, from `data-tip`) that shows after 450 ms on
hover and on keyboard focus (on devices that can hover): the name, then the shortcut in parentheses, then a note such as "Not available
yet". The same text is the accessible name, except that the shortcut is not part of the name.

### Motion

Transitions are 90 ms (hover) or 160 ms (panels, the palette), on `cubic-bezier(0.2, 0, 0, 1)`.
`prefers-reduced-motion: reduce` turns all of them off.

## Keyboard map of the shell

- `Ctrl+K` opens the command palette from anywhere, including a text field. In the palette the
  arrow keys move, Enter runs, Esc closes and returns focus to where it was.
- Tool letters (`V`, `H`, ...) work while a button has focus, and do not fire while typing in a
  field.
- A tool button with a flyout opens it with Right or Down arrow, a right click, or a long press
  (450 ms); pressing the active tool again also opens it. In a flyout the arrows move, Enter
  chooses, Esc closes and returns focus to the button.
- The dock tabs are an ARIA tab list: Left and Right move and select, Home and End jump.
- Every menu follows the ARIA menu pattern (arrows, Home, End, Esc, Tab closes).

## Empty states and messages

An empty state is an icon, a one line title and an optional hint, centred, in muted text. It
holds no control. Messages from the application come as toasts (centred above the status bar, at most four,
four seconds, eight for an error, dismissible, in a polite live region), never as blocking
dialogs. A message that belongs to a screen (a board that could not be repaired, a read-only
board) is a banner under the top bar with `role="alert"`.

## Adding to the interface

1. Take sizes, colors, radii and shadows from tokens. If a value is missing, add a token to both
   themes in `tokens.css`, and a row to this file.
2. Every string goes through `t()`; a command's label key needs an entry in
   `i18n/en.ts` (a test fails otherwise).
3. Every control gets an accessible name and a keyboard path before it gets a look.
4. Pointer-rate data (cursor position, zoom readout, drags) is written to the DOM directly and
   never through React state. `BoardCanvas` reads no state and must not re-render; a test counts
   its renders while panning and zooming.

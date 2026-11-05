# Spike S1: low-latency wet ink with a real pen

This page is for the owner. It needs a real pen on the real machine, so the developer cannot do it
for you. It takes about 20 minutes.

## The question (ARCHITECTURE.md 23.1)

> Does `desynchronized: true` lower pen latency in WebView2 on this machine, and can wet ink hand
> off to L1 without flicker?

`desynchronized` is a hint. It lets the browser present the wet-ink canvas (L3) without waiting for
the rest of the page, which can cut latency. It can also make the wet stroke and the committed stroke
(L1) arrive in different frames, which shows as a flicker at the moment you lift the pen.

Until you record a result, the app does not use the hint. `features.lowLatencyCanvas` is off by
default and nothing turns it on. If S1 fails, we ship without it and keep the flag. If it passes, a
later change flips the default. Do not turn the flag on in your own preferences to "try it" and
then forget: the harness below does the comparison properly and records both modes side by side.

## What you need

- A pen digitizer (Surface Pen, Wacom, or similar) on this Windows machine. A mouse or touch tells
  us nothing for this spike. The report says which pointer types it saw.
- Optional but best: a phone that films in slow motion (240 fps), to compare the gap between the pen
  tip and the ink in each mode. Your eyes are the other instrument.
- The repository set up as usual (`pnpm install`).

## Start it

```
pnpm desktop:s1
```

The first run builds the desktop app, which takes a few minutes. A window opens with the board and a
small panel (top right). It is the real engine, pen tool and wet layer the app uses, on a throwaway
board that is deleted when the window closes. Nothing is saved to your preferences.

To check the harness without a pen (synthetic strokes in both modes, about 20 seconds):

```
pnpm desktop:s1 --auto
```

Those numbers say nothing about a pen: the events are paced by animation frames. Do not record them.

There is also a browser version at `/?harness=s1` (`pnpm dev:web`), but the question is about
WebView2, so use the desktop window for the result.

## The panel

| Control                      | Does                                                                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `desynchronized: OFF/ON (D)` | Recreates the wet canvas with the hint off or on. Numbers are kept apart for each mode. Press `D` too             |
| `Pen (P)`, `Highlighter (I)` | Choose the tool                                                                                                   |
| `Flicker seen (F)`           | Logs "I saw a flicker at the handoff" against the current mode and stroke count. Press `F` right after it happens |
| `Run synthetic strokes`      | Machine-made strokes. Marks the report as including synthetic input. Skip for the real run                        |
| `Reset numbers`              | Clears the numbers of both modes. Use it after warming up                                                         |
| `Copy report`                | Puts the full report on the clipboard, prints it in the terminal, and saves it under `target/spike-s1/`           |

What the numbers mean:

- **browser granted**: whether the browser really gave the canvas `desynchronized` (read back from
  `getContextAttributes`). If this says `false` with the toggle ON, the hint did nothing here and the
  comparison is moot. Record that.
- **pointers seen**: must show `pen`. `pressure` means the pen reported real pressure.
- **samples per move**: above 1 means the pen delivers several samples per event.
- **queue ms**: how long a pen event waited between the digitizer time stamp and reaching the page.
- **input->draw ms**: from the event reaching the pen tool to the end of the wet paint. The page can
  only measure this much; the time from paint to photons on the glass is not visible to it.
- **stamp->draw ms**: the two added (medians).
- **next-frame share**: the share of pen inputs drawn in the very next frame. It should be 1.
- **handoffs ok/split**: for each committed stroke, whether L1 painted and the wet layer was cleared
  in the same frame. `split` should be 0. This is what the page can check. What the compositor
  actually shows, only your eyes can check.

## What to draw

Do this once with the toggle OFF and once with it ON, in the same way. Start with OFF. Let the window
warm up with a few strokes, then press `Reset numbers`, then:

1. **20 short strokes with the pen tool.** Quick flicks, a few words of handwriting, small circles.
   Lift the pen after each and watch the spot where the stroke ends.
2. **10 long strokes.** Fast diagonals across the whole window, and slow careful lines. Vary pressure.
3. **A dense scribble**, pen down for 5 seconds without lifting. Look for the ink falling behind
   the tip.
4. **10 strokes with the highlighter** (`I`), some crossing your pen writing. The highlighter is the
   likeliest to show a handoff problem, because the wet stroke and the committed one are both
   blended with the page.
5. Optional: film the screen while writing the same word fast in each mode.

Then press `Copy report`. Switch the toggle (`D`) and repeat from the warm-up.

## What to look for

- **Latency**: the gap between the pen tip and the leading end of the ink. Is it smaller with the
  hint ON? Slow motion video makes this measurable: count the pixels or the frames between tip and
  ink at the same speed in both modes.
- **Flicker at the handoff**: when you lift the pen, the wet stroke is replaced by the committed one.
  Look for a one frame blink, a flash of the old or doubled stroke, a stroke that jumps or shifts by
  a pixel or two, a dark or light flash while highlighting. Press `F` for each.
- **Tearing or a trailing edge** while drawing, in the ON mode.
- **Anything else odd**: ink missing for a moment, wrong blending, lag after a pause.

A single blink in 40 strokes counts. Press `F`.

## Where to record it

Both places are required (ARCHITECTURE.md 23.1: the result goes in the Decision Log):

1. **`ARCHITECTURE.md` section 2, Decision Log**: append a row `ADR-023`. Say what was measured and
   what follows from it. Use this shape:

   | ID      | Decision                        | Rejected alternatives | Why                                                                                                                                                                                                                                                                         |
   | ------- | ------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | ADR-023 | **Spike S1 passed/failed: ...** | ...                   | Device and pen, WebView2 version (see `userAgent` in the report), refresh rate, browser granted yes/no, input->draw p50/p95 OFF versus ON, queue ms, strokes drawn per mode, handoff split counts, number of `F` marks per mode, what you saw, slow motion result if filmed |

2. **`PROGRESS.md`, "Spike results" table**: add a row `S1` with the same facts in short, and the
   consequence (see below). Keep the saved `target/spike-s1/report-*.json` files; attach or
   paste them with the row if you want the raw numbers.

   The developer may also write these rows for you if you paste the report and your notes.

## Deciding

Suggested rule; you have the last word.

- **Pass**: the browser granted the hint, you can see or measure less latency with it ON, and across
  all strokes (the highlighter included) there were no flicker marks and no split handoffs. The
  consequence: flip the default of `features.lowLatencyCanvas` to on in a later change, keep the flag
  for people on machines where it misbehaves.
- **Fail**: not granted, no visible or measurable gain, or any flicker. The consequence: ship as it
  is now (a normal wet canvas), keep the flag, default off.
- **Unclear**: more strokes, a slow motion video, or another pen/machine, and record that.

To try the flag in the real app after the result is written down (not before), close the app and add
`"features":{"lowLatencyCanvas":true}` to the preferences JSON file `%APPDATA%\dvizh-board\settings.bin`,
keeping its other keys. Only a boolean `true` counts; the text `"true"` is ignored. The flag is read
when a board opens.

## If something goes wrong

- The window shows an `ERRORS` line in the panel: copy the report and send it along; it lists the
  engine errors.
- `handoffs split` is above 0 in OFF mode: that is a bug in the handoff itself, not in the hint.
  Report it.
- No pen shows under "pointers seen": the digitizer is reporting as mouse. Check the pen driver or
  that "Windows Ink" is on for the app, then restart the window.

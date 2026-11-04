/**
 * Default shortcuts: ARCHITECTURE.md Appendix C, as data.
 *
 * Each row of Appendix C that names an action is bound to a command id here. A binding is used
 * when a command with that id is registered, so a shortcut whose feature does not exist yet (`P`
 * before the pen) does nothing until the feature registers its command. The registry resolves a
 * command's shortcuts as: the user's remapping, else the command's own `shortcut`, else this table.
 *
 * Appendix C rows that are not key bindings of a command:
 * - `Space` (hold) pans: handled by `GestureRecognizer`.
 * - `Shift` constrains angle or aspect and `Alt` disables snap for a gesture: modifiers that
 *   tools read from `BoardPointerEvent.modifiers`.
 */
import type { CommandId } from './types';

export const DEFAULT_SHORTCUTS: Readonly<Record<CommandId, readonly string[]>> = Object.freeze({
  'tool.select': ['V'],
  'tool.hand': ['H'],
  'tool.pen': ['P'],
  'tool.highlighter': ['I'],
  'tool.eraser': ['E'],
  'tool.line': ['L'],
  'tool.rect': ['R'],
  'tool.ellipse': ['O'],
  'tool.text': ['T'],
  'tool.formula': ['F'],
  'tool.point': ['.'],
  'precision.toggle': ['G'],
  'snap.toggle': ['S'],
  'presentation.toggle': ['F5'],
  'export.open': ['Ctrl+Shift+E'],
  'panel.cas': ['Ctrl+Alt+C'],
  'edit.undo': ['Ctrl+Z'],
  'edit.redo': ['Ctrl+Y', 'Ctrl+Shift+Z'],
  'palette.open': ['Ctrl+K'],
  'selection.duplicate': ['Ctrl+D'],
  'selection.group': ['Ctrl+G'],
  'view.zoomFit': ['Ctrl+0'],
  // `Ctrl+=` is the same key as `Ctrl+Plus` without Shift on most layouts.
  'view.zoomIn': ['Ctrl+Plus', 'Ctrl+='],
  'view.zoom100': ['Ctrl+1'],
  'view.zoomOut': ['Ctrl+Minus'],
  'edit.cancel': ['Escape'],
  'selection.delete': ['Delete'],
  'hud.nextField': ['Tab'],
  'panel.algebra': ['Ctrl+Alt+A'],
  'panel.history': ['Ctrl+Alt+H'],
});

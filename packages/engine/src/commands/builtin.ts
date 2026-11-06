/**
 * The commands the engine itself provides. Each one is real; none is a stand-in for a later
 * feature. A tool command exists for every tool that Appendix C gives a letter to, but its `when`
 * guard keeps it off until a tool with that id is registered, so `P` does nothing before the pen
 * and starts working the moment the pen registers.
 *
 * Commands for features that do not exist yet (palette, duplicate, group, delete, presentation,
 * export, panels, HUD) are registered by the milestone that builds them. Their shortcuts are
 * already in `DEFAULT_SHORTCUTS`.
 */
import type { Rect } from '@dvizh/geom2d';
import type { PenSettings } from '../ink/settings';
import type { ShapeSettingsChange } from '../shapes/settings';
import { deleteItems, setItemsLocked } from '../selection/apply';
import { SHAPE_TOOLS } from '../tools/shape';
import type { CommandRegistry } from './registry';

/** Tools that Appendix C binds to a key, and the label of each. */
const TOOL_COMMANDS: readonly (readonly [tool: string, labelKey: string])[] = [
  ['select', 'command.tool.select'],
  ['lasso', 'command.tool.lasso'],
  ['hand', 'command.tool.hand'],
  ['pen', 'command.tool.pen'],
  ['highlighter', 'command.tool.highlighter'],
  ['laser', 'command.tool.laser'],
  ['eraser', 'command.tool.eraser'],
  ...SHAPE_TOOLS.map((tool): readonly [string, string] => [tool.id, `command.tool.${tool.id}`]),
  ['text', 'command.tool.text'],
  ['formula', 'command.tool.formula'],
  ['point', 'command.tool.point'],
];

/** Arguments of `view.zoomFit`: frame this rectangle instead of the page content. */
export interface ZoomFitArgs {
  readonly bounds?: Rect | null;
}

function zoomFitBounds(args: unknown): Rect | null | undefined {
  if (typeof args !== 'object' || args === null || !('bounds' in args)) return undefined;
  const bounds = (args as { bounds: unknown }).bounds;
  if (bounds === null) return null;
  return typeof bounds === 'object' ? (bounds as Rect) : null;
}

/** Arguments of `pen.set`: the pen settings to change. */
export type PenSetArgs = Partial<PenSettings>;

function penSetArgs(args: unknown): PenSetArgs {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw new TypeError('pen.set needs an object of pen settings');
  }
  return args as PenSetArgs;
}

/** Arguments of `shape.set`: the style new shapes are created with. */
export type ShapeSetArgs = ShapeSettingsChange;

function shapeSetArgs(args: unknown): ShapeSetArgs {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw new TypeError('shape.set needs an object of shape settings');
  }
  return args as ShapeSetArgs;
}

export const BUILTIN_COMMAND_LABEL_KEYS: readonly string[] = [
  ...TOOL_COMMANDS.map(([, key]) => key),
  'command.pen.set',
  'command.shape.set',
  'command.edit.undo',
  'command.edit.redo',
  'command.edit.cancel',
  'command.selection.delete',
  'command.selection.lock',
  'command.selection.unlock',
  'command.view.zoomFit',
  'command.view.zoom100',
  'command.view.zoomIn',
  'command.view.zoomOut',
  'command.snap.toggle',
  'command.precision.toggle',
];

export function registerBuiltinCommands(registry: CommandRegistry): void {
  for (const [tool, labelKey] of TOOL_COMMANDS) {
    registry.register({
      id: `tool.${tool}`,
      labelKey,
      when: (s) => s.toolIds.includes(tool) && !s.interacting,
      run: (engine) => {
        engine.tools.activate(tool);
      },
    });
  }

  registry.register({
    id: 'edit.undo',
    labelKey: 'command.edit.undo',
    repeatable: true,
    when: (s) => s.canUndo && !s.interacting && !s.readOnly,
    run: (engine) => {
      engine.store.undo();
    },
  });
  registry.register({
    id: 'edit.redo',
    labelKey: 'command.edit.redo',
    repeatable: true,
    when: (s) => s.canRedo && !s.interacting && !s.readOnly,
    run: (engine) => {
      engine.store.redo();
    },
  });
  registry.register({
    id: 'edit.cancel',
    labelKey: 'command.edit.cancel',
    hidden: true,
    run: (engine) => {
      engine.cancelInteraction();
    },
  });

  // Commands on the selection. Locked items are never deleted; locking and unlocking are the way
  // to change that. Each is one transaction, so one undo step.
  const hasSelection = (s: {
    session: { selection: readonly unknown[] };
    readOnly: boolean;
    interacting: boolean;
  }): boolean => s.session.selection.length > 0 && !s.readOnly && !s.interacting;
  registry.register({
    id: 'selection.delete',
    labelKey: 'command.selection.delete',
    when: hasSelection,
    run: (engine) => {
      deleteItems(engine.store, engine.session.getState().selection);
    },
  });
  registry.register({
    id: 'selection.lock',
    labelKey: 'command.selection.lock',
    when: hasSelection,
    run: (engine) => {
      setItemsLocked(engine.store, engine.session.getState().selection, true);
    },
  });
  registry.register({
    id: 'selection.unlock',
    labelKey: 'command.selection.unlock',
    when: hasSelection,
    run: (engine) => {
      setItemsLocked(engine.store, engine.session.getState().selection, false);
    },
  });

  registry.register<ZoomFitArgs | undefined>({
    id: 'view.zoomFit',
    labelKey: 'command.view.zoomFit',
    run: (engine, args) => {
      const given = zoomFitBounds(args);
      const pageId = engine.camera.pageId;
      const bounds =
        given !== undefined ? given : pageId === null ? null : engine.scene.contentBounds(pageId);
      engine.camera.zoomToFit(bounds);
    },
  });
  registry.register({
    id: 'view.zoom100',
    labelKey: 'command.view.zoom100',
    run: (engine) => {
      engine.camera.zoomTo100();
    },
  });
  registry.register({
    id: 'view.zoomIn',
    labelKey: 'command.view.zoomIn',
    repeatable: true,
    run: (engine) => {
      engine.camera.zoomIn();
    },
  });
  registry.register({
    id: 'view.zoomOut',
    labelKey: 'command.view.zoomOut',
    repeatable: true,
    run: (engine) => {
      engine.camera.zoomOut();
    },
  });

  registry.register<PenSetArgs>({
    id: 'pen.set',
    labelKey: 'command.pen.set',
    // It needs settings no palette row can supply; the ink options bar sends them.
    hidden: true,
    run: (engine, args) => {
      engine.ink.set(penSetArgs(args));
    },
  });

  registry.register<ShapeSetArgs>({
    id: 'shape.set',
    labelKey: 'command.shape.set',
    // Like `pen.set`, it needs settings no palette row can supply.
    hidden: true,
    run: (engine, args) => {
      engine.shapeSettings.set(shapeSetArgs(args));
    },
  });

  registry.register({
    id: 'snap.toggle',
    labelKey: 'command.snap.toggle',
    run: (engine) => {
      engine.session.setSnapEnabled(!engine.session.getState().snapEnabled);
    },
  });
  registry.register({
    id: 'precision.toggle',
    labelKey: 'command.precision.toggle',
    run: (engine) => {
      engine.session.setPrecision(!engine.session.getState().precision);
    },
  });
}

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
import {
  ALIGN_MODES,
  DISTRIBUTE_AXES,
  alignItems,
  distributeItems,
  isAlignMode,
  isDistributeAxis,
} from '../selection/arrange';
import { groupItems, ungroupItems } from '../selection/groups';
import { moveInOrder, type OrderMove } from '../selection/order';
import { styleItems, type StyleChange } from '../selection/style';
import { SHAPE_TOOLS } from '../tools/shape';
import type { ItemId } from '@dvizh/schema';
import type { CommandRegistry } from './registry';
import type { CommandEngine, EngineSnapshot } from './types';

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

/** Arguments of `selection.style`: the parts of the stroke and fill styles to change. */
export type SelectionStyleArgs = StyleChange;

function selectionStyleArgs(args: unknown): SelectionStyleArgs {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    throw new TypeError('selection.style needs an object of style changes');
  }
  return args as SelectionStyleArgs;
}

const ORDER_MOVES: readonly OrderMove[] = ['front', 'forward', 'backward', 'back'];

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
  'command.selection.duplicate',
  'command.selection.group',
  'command.selection.ungroup',
  'command.selection.style',
  ...ALIGN_MODES.map((mode) => `command.selection.align.${mode}`),
  ...DISTRIBUTE_AXES.map((axis) => `command.selection.distribute.${axis}`),
  ...ORDER_MOVES.map((move) => `command.selection.order.${move}`),
  'command.edit.copy',
  'command.edit.cut',
  'command.edit.paste',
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

  const selectionOf = (engine: CommandEngine): readonly ItemId[] =>
    engine.session.getState().selection;
  const atLeast =
    (n: number) =>
    (s: EngineSnapshot): boolean =>
      s.session.selection.length >= n && !s.readOnly && !s.interacting;

  registry.register({
    id: 'selection.group',
    labelKey: 'command.selection.group',
    when: atLeast(2),
    run: (engine) => {
      const pageId = engine.camera.pageId;
      if (pageId === null) return;
      const group = groupItems(engine.store, selectionOf(engine), pageId);
      if (group !== null) engine.session.setSelection([group.id]);
    },
  });
  registry.register({
    id: 'selection.ungroup',
    labelKey: 'command.selection.ungroup',
    when: hasSelection,
    run: (engine) => {
      const freed = ungroupItems(engine.store, selectionOf(engine));
      if (freed.length > 0) engine.session.setSelection(freed);
    },
  });
  for (const mode of ALIGN_MODES) {
    registry.register({
      id: `selection.align.${mode}`,
      labelKey: `command.selection.align.${mode}`,
      when: atLeast(2),
      run: (engine) => {
        if (!isAlignMode(mode)) return;
        alignItems(engine.store, engine.items, engine.scene.ctx, selectionOf(engine), mode);
      },
    });
  }
  for (const axis of DISTRIBUTE_AXES) {
    registry.register({
      id: `selection.distribute.${axis}`,
      labelKey: `command.selection.distribute.${axis}`,
      when: atLeast(3),
      run: (engine) => {
        if (!isDistributeAxis(axis)) return;
        distributeItems(engine.store, engine.items, engine.scene.ctx, selectionOf(engine), axis);
      },
    });
  }
  for (const move of ORDER_MOVES) {
    registry.register({
      id: `selection.order.${move}`,
      labelKey: `command.selection.order.${move}`,
      repeatable: true,
      when: hasSelection,
      run: (engine) => {
        moveInOrder(engine.store, selectionOf(engine), move);
      },
    });
  }
  registry.register({
    id: 'selection.duplicate',
    labelKey: 'command.selection.duplicate',
    when: hasSelection,
    run: (engine) => {
      engine.clipboard.duplicate(selectionOf(engine));
    },
  });
  registry.register<SelectionStyleArgs>({
    id: 'selection.style',
    labelKey: 'command.selection.style',
    // It needs a style no palette row can supply; the color picker and shape options send it.
    hidden: true,
    when: hasSelection,
    run: (engine, args) => {
      styleItems(engine.store, selectionOf(engine), selectionStyleArgs(args));
    },
  });

  // The clipboard. Ctrl+C, Ctrl+X and Ctrl+V are not shortcuts of these commands: the browser
  // turns them into copy, cut and paste events, which also carry images from outside (see
  // `clipboard/dom.ts`). Binding the keys here would stop those events.
  registry.register({
    id: 'edit.copy',
    labelKey: 'command.edit.copy',
    when: (s) => s.session.selection.length > 0 && !s.interacting,
    run: async (engine) => {
      await engine.clipboard.copy(selectionOf(engine));
    },
  });
  registry.register({
    id: 'edit.cut',
    labelKey: 'command.edit.cut',
    when: hasSelection,
    run: async (engine) => {
      await engine.clipboard.cut(selectionOf(engine));
    },
  });
  registry.register({
    id: 'edit.paste',
    labelKey: 'command.edit.paste',
    when: (s) => !s.readOnly && !s.interacting,
    run: async (engine) => {
      await engine.clipboard.paste();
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

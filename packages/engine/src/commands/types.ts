/**
 * Command contracts (ARCHITECTURE.md section 11.4).
 */
import type { ItemDefRegistry, SceneIndex } from '@dvizh/render';
import type { PageId } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import type { CameraController } from '../camera/controller';
import type { ClipboardService } from '../clipboard/service';
import type { InkSettingsStore } from '../ink/settings';
import type { CasProvider, MathGraph, SnapEngine } from '../services';
import type { ShapeSettingsStore } from '../shapes/settings';
import type { SessionState, ToolId } from '../session/state';
import type { SessionStore } from '../session/store';
import type { ToolManager } from '../tools/manager';

export type CommandId = string;

/**
 * A read-only picture of the engine for `when` guards: cheap to build, safe to keep, and enough to
 * decide whether a command applies. A guard never reaches into the engine itself.
 */
export interface EngineSnapshot {
  readonly session: SessionState;
  readonly pageId: PageId | null;
  /** The tool receiving events (a temporary eraser override shows here). */
  readonly activeTool: ToolId | null;
  /** Ids of the registered tools. */
  readonly toolIds: readonly ToolId[];
  /** A tool state or a gesture is mid-interaction. */
  readonly interacting: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly readOnly: boolean;
}

/**
 * The engine as a command sees it: the parts a command may use. `BoardEngine` implements it.
 * It is declared here rather than imported as the class, because `BoardEngine` owns the registry
 * and a type import back to it would be a dependency cycle. A later milestone that needs another
 * part of the engine adds it here.
 */
export interface CommandEngine {
  readonly store: DocStore;
  readonly session: SessionStore;
  readonly camera: CameraController;
  /** The pen's settings (not document state). */
  readonly ink: InkSettingsStore;
  /** The style new shapes are created with (not document state). */
  readonly shapeSettings: ShapeSettingsStore;
  readonly tools: ToolManager;
  readonly graph: MathGraph;
  readonly snap: SnapEngine;
  readonly cas: CasProvider;
  /** The spatial index and hit tester over the document's items. */
  readonly scene: SceneIndex;
  /** The item definitions in use (bounds and geometry for align and distribute). */
  readonly items: ItemDefRegistry;
  /** Cut, copy, paste and duplicate. */
  readonly clipboard: ClipboardService;
  /** Esc: cancels a gesture or the active tool state, else leaves plane focus. */
  cancelInteraction(): boolean;
  /** Runs another command by id, as the UI would. */
  dispatch(id: CommandId, args?: unknown): Promise<void>;
}

export interface Command<A = void> {
  readonly id: CommandId;
  /** Translation key of the label; the UI resolves it with `t()`. */
  readonly labelKey: string;
  /** Default shortcut(s) as chord text such as `Ctrl+Shift+Z`. Falls back to Appendix C. */
  readonly shortcut?: string | readonly string[];
  /** The command applies only when this returns true. Absent means always. */
  readonly when?: (s: EngineSnapshot) => boolean;
  /** Holding the shortcut repeats the command (zoom, undo). Default false. */
  readonly repeatable?: boolean;
  /**
   * Keep the command out of the palette and menus: it needs arguments no palette can supply
   * (`page.select`), or it is the palette itself. Shortcuts and `dispatch` still reach it.
   */
  readonly hidden?: boolean;
  run(engine: CommandEngine, args: A): void | Promise<void>;
}

/** What `execute` did. `disabled` means the command exists but its `when` guard said no. */
export type CommandOutcome = 'ran' | 'disabled';

/** A command as the palette and menus see it. */
export interface CommandInfo {
  readonly id: CommandId;
  readonly labelKey: string;
  /** Canonical chord text of every binding, in order. */
  readonly shortcuts: readonly string[];
  readonly enabled: boolean;
  /** The command is not offered in the palette or menus (see `Command.hidden`). */
  readonly hidden: boolean;
}

/**
 * `CommandRegistry` (ARCHITECTURE.md section 11.4): the one place a command runs from.
 *
 * Menus, the palette, shortcuts and tests all reach a command through `execute`, so a command
 * behaves identically however it is invoked. A shortcut is a lookup from a chord to command ids
 * followed by `execute`'s own steps, not a second code path.
 *
 * `run` is called synchronously: the effect of a command is visible as soon as `execute` returns
 * its promise, which only waits for an asynchronous `run` to finish.
 */
import { canonicalChord } from '../input/keys';
import { DEFAULT_SHORTCUTS } from './keymap';
import type {
  Command,
  CommandEngine,
  CommandId,
  CommandInfo,
  CommandOutcome,
  EngineSnapshot,
} from './types';

export class UnknownCommandError extends Error {
  constructor(readonly commandId: CommandId) {
    super(`There is no command "${commandId}"`);
    this.name = 'UnknownCommandError';
  }
}

export class DuplicateCommandError extends Error {
  constructor(readonly commandId: CommandId) {
    super(`The command "${commandId}" is already registered`);
    this.name = 'DuplicateCommandError';
  }
}

/** What the registry needs from the engine, passed as an object so the two can be built in any order. */
export interface CommandHost {
  readonly engine: CommandEngine;
  snapshot(): EngineSnapshot;
  /** Receives a failure of a command run from a shortcut (there is no caller to reject to). */
  onError?(error: unknown, id: CommandId): void;
}

type AnyCommand = Command<unknown>;

function chordsOf(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return (typeof value === 'string' ? [value] : [...value]).map(canonicalChord);
}

export class CommandRegistry {
  readonly #host: CommandHost;
  readonly #commands = new Map<CommandId, AnyCommand>();
  readonly #overrides = new Map<CommandId, string[]>();
  /** chord -> command ids, in registration order. */
  #bindings = new Map<string, CommandId[]>();

  constructor(host: CommandHost) {
    this.#host = host;
  }

  /**
   * Adds a command. Throws `DuplicateCommandError` for a taken id and `InvalidChordError` for a
   * bad `shortcut`; nothing is registered then. Returns a function that removes it.
   */
  register<A = void>(command: Command<A>): () => void {
    if (this.#commands.has(command.id)) throw new DuplicateCommandError(command.id);
    chordsOf(command.shortcut);
    const stored = command as unknown as AnyCommand;
    this.#commands.set(command.id, stored);
    this.#rebuild();
    return () => {
      if (this.#commands.get(command.id) === stored) {
        this.#commands.delete(command.id);
        this.#rebuild();
      }
    };
  }

  has(id: CommandId): boolean {
    return this.#commands.has(id);
  }

  /** Every command, with its current bindings and whether its guard passes now. */
  list(): CommandInfo[] {
    const snapshot = this.#host.snapshot();
    return [...this.#commands.values()].map((command) => ({
      id: command.id,
      labelKey: command.labelKey,
      shortcuts: this.shortcutsOf(command.id),
      enabled: this.#enabled(command, snapshot),
      hidden: command.hidden === true,
    }));
  }

  /** True when the command exists and its `when` guard passes. */
  canRun(id: CommandId): boolean {
    const command = this.#commands.get(id);
    return command !== undefined && this.#enabled(command, this.#host.snapshot());
  }

  // --- Running -------------------------------------------------------------------------------

  /**
   * Runs a command. Rejects with `UnknownCommandError` for an id that is not registered, and with
   * whatever `run` throws. Resolves `disabled`, doing nothing, when the `when` guard fails.
   */
  execute(id: CommandId, args?: unknown): Promise<CommandOutcome> {
    const command = this.#commands.get(id);
    if (command === undefined) return Promise.reject(new UnknownCommandError(id));
    if (!this.#enabled(command, this.#host.snapshot())) return Promise.resolve('disabled');
    return this.#invoke(command, args);
  }

  // --- Shortcuts -----------------------------------------------------------------------------

  /** The canonical chords bound to `id`: the user's remapping, else its own, else Appendix C. */
  shortcutsOf(id: CommandId): string[] {
    const override = this.#overrides.get(id);
    if (override !== undefined) return [...override];
    const command = this.#commands.get(id);
    if (command?.shortcut !== undefined) return chordsOf(command.shortcut);
    const fallback = Object.hasOwn(DEFAULT_SHORTCUTS, id) ? DEFAULT_SHORTCUTS[id] : undefined;
    return chordsOf(fallback);
  }

  /** The ids bound to a chord (registered commands only), in registration order. */
  commandsFor(chord: string): readonly CommandId[] {
    return this.#bindings.get(canonicalChord(chord)) ?? [];
  }

  /**
   * Remaps a command's shortcuts; `null` restores the defaults. The ids need not be registered
   * yet, so saved preferences can be applied before a feature registers its command. Throws
   * `InvalidChordError` and changes nothing if any chord is bad.
   */
  setShortcuts(id: CommandId, chords: readonly string[] | null): void {
    if (chords === null) this.#overrides.delete(id);
    else this.#overrides.set(id, chords.map(canonicalChord));
    this.#rebuild();
  }

  /**
   * Runs the first enabled command bound to `chord`, the way a key press does. Returns true when
   * the chord was handled, so the caller can stop the browser's own action; a held key that the
   * command does not repeat is handled without running again.
   */
  runShortcut(chord: string, repeat = false): boolean {
    const ids = this.#bindings.get(chord);
    if (ids === undefined) return false;
    const snapshot = this.#host.snapshot();
    for (const id of ids) {
      const command = this.#commands.get(id);
      if (command === undefined || !this.#enabled(command, snapshot)) continue;
      if (repeat && command.repeatable !== true) return true;
      this.#invoke(command, undefined).catch((error: unknown) => {
        this.#host.onError?.(error, id);
      });
      return true;
    }
    return false;
  }

  // --- Internals -----------------------------------------------------------------------------

  #invoke(command: AnyCommand, args: unknown): Promise<CommandOutcome> {
    try {
      const result = command.run(this.#host.engine, args);
      return Promise.resolve(result).then(() => 'ran' as const);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  #enabled(command: AnyCommand, snapshot: EngineSnapshot): boolean {
    if (command.when === undefined) return true;
    try {
      return command.when(snapshot);
    } catch (error) {
      // A broken guard disables its command rather than breaking every other one.
      this.#host.onError?.(error, command.id);
      return false;
    }
  }

  #rebuild(): void {
    const bindings = new Map<string, CommandId[]>();
    for (const id of this.#commands.keys()) {
      for (const chord of this.shortcutsOf(id)) {
        const ids = bindings.get(chord);
        if (ids === undefined) bindings.set(chord, [id]);
        else if (!ids.includes(id)) ids.push(id);
      }
    }
    this.#bindings = bindings;
  }
}

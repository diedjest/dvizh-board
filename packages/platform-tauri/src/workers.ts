import type { PlatformWorker, WorkerPort } from '@dvizh/platform';
import { invalidArgument, TauriPlatformError } from './errors';

/**
 * Factories for the three background workers. The worker entry points live in `plot`, `tex` and
 * `cas`, which sit above this package, so the app (the composition root) passes them in. That also
 * lets Vite see each `new Worker(new URL(…, import.meta.url))` where the bundler needs it.
 */
export interface WorkerFactories {
  readonly plot?: () => PlatformWorker;
  readonly tex?: () => PlatformWorker;
  readonly cas?: () => PlatformWorker;
}

function isParentSegment(segment: string): boolean {
  try {
    return decodeURIComponent(segment) === '..';
  } catch {
    // A malformed escape cannot be a parent segment; the URL parser treats it as literal text.
    return false;
  }
}

/**
 * Workers and bundled resources. In the desktop app, resources are static files served from the
 * page's own origin, so a resource URL is the page URL plus a relative path.
 */
export class TauriWorkerPort implements WorkerPort {
  readonly #factories: WorkerFactories;
  readonly #base: URL | null;

  /**
   * @param factories Worker constructors supplied by the app.
   * @param resourceBase Base URL of the bundled resources; defaults to the page URL.
   */
  constructor(factories: WorkerFactories = {}, resourceBase?: string) {
    this.#factories = factories;
    const base = resourceBase ?? (typeof location === 'undefined' ? undefined : location.href);
    this.#base = base === undefined ? null : new URL(base);
  }

  plot(): PlatformWorker {
    return this.#create('plot');
  }

  tex(): PlatformWorker {
    return this.#create('tex');
  }

  cas(): PlatformWorker {
    return this.#create('cas');
  }

  resourceUrl(path: string): string {
    if (this.#base === null) {
      throw new TauriPlatformError('unsupported', 'There is no base URL for bundled resources.');
    }
    if (
      path === '' ||
      path.includes('\\') ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path) ||
      path.startsWith('//')
    ) {
      throw invalidArgument('A resource path must be relative and use forward slashes.');
    }
    // Parent segments are never needed for bundled files, so refuse them outright, also when
    // percent-encoded, instead of relying on the URL parser to clamp them at the root.
    if (path.split('/').some((segment) => isParentSegment(segment))) {
      throw invalidArgument('A resource path must not contain parent segments.');
    }
    const directory = this.#base.pathname.slice(0, this.#base.pathname.lastIndexOf('/') + 1);
    const resolved = new URL(path.replace(/^\/+/, ''), new URL(directory, this.#base.origin));
    // `..` segments (also percent-encoded ones) must not climb out of the base directory.
    if (resolved.origin !== this.#base.origin || !resolved.pathname.startsWith(directory)) {
      throw invalidArgument('A resource path must stay inside the application.');
    }
    return resolved.href;
  }

  #create(kind: keyof WorkerFactories): PlatformWorker {
    const factory = this.#factories[kind];
    if (factory === undefined) {
      throw new TauriPlatformError('unsupported', `No ${kind} worker is available yet.`);
    }
    return factory();
  }
}

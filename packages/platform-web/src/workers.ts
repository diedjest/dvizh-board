import type { PlatformWorker, WorkerPort } from '@dvizh/platform';
import { invalidArgument, WebPlatformError } from './errors';

/**
 * Factories for the three background workers. The worker entry points live in `plot`, `tex` and
 * `cas`, which sit above this package, so the app (the composition root) passes them in.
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
    return false;
  }
}

/** Workers and bundled resources, served from the page's own origin. */
export class WebWorkerPort implements WorkerPort {
  readonly #factories: WorkerFactories;
  readonly #base: URL | null;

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
      throw new WebPlatformError('unsupported', 'There is no base URL for bundled resources.');
    }
    if (
      path === '' ||
      path.includes('\\') ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path) ||
      path.startsWith('//')
    ) {
      throw invalidArgument('A resource path must be relative and use forward slashes.');
    }
    if (path.split('/').some((segment) => isParentSegment(segment))) {
      throw invalidArgument('A resource path must not contain parent segments.');
    }
    const directory = this.#base.pathname.slice(0, this.#base.pathname.lastIndexOf('/') + 1);
    const resolved = new URL(path.replace(/^\/+/, ''), new URL(directory, this.#base.origin));
    if (resolved.origin !== this.#base.origin || !resolved.pathname.startsWith(directory)) {
      throw invalidArgument('A resource path must stay inside the application.');
    }
    return resolved.href;
  }

  #create(kind: keyof WorkerFactories): PlatformWorker {
    const factory = this.#factories[kind];
    if (factory === undefined) {
      throw new WebPlatformError('unsupported', `No ${kind} worker is available yet.`);
    }
    return factory();
  }
}

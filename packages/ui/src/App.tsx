import { useEffect, useState, type ReactElement } from 'react';
import { BoardLibrary, type LifecycleHost, type OpenBoardHandle } from '@dvizh/engine';
import type { BoardId, Platform } from '@dvizh/platform';
import { BoardScreen } from './BoardScreen';
import { errorMessage } from './errors';
import { t } from './i18n';
import { LibraryScreen } from './LibraryScreen';

export interface AppProps {
  /** The platform, or a promise of it for hosts that build it asynchronously. */
  readonly platform: Platform | Promise<Platform>;
  readonly lifecycle?: LifecycleHost;
}

type Screen =
  | { readonly kind: 'starting' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'library'; readonly library: BoardLibrary; readonly notice: string | null }
  | { readonly kind: 'opening'; readonly library: BoardLibrary }
  | {
      readonly kind: 'board';
      readonly library: BoardLibrary;
      readonly handle: OpenBoardHandle;
      readonly closing: boolean;
    };

export function App({ platform, lifecycle }: AppProps): ReactElement {
  const [screen, setScreen] = useState<Screen>({ kind: 'starting' });

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(platform).then(
      (resolved) => {
        if (!cancelled) {
          setScreen({ kind: 'library', library: new BoardLibrary(resolved), notice: null });
        }
      },
      () => {
        if (!cancelled) setScreen({ kind: 'failed' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [platform]);

  const open = (library: BoardLibrary, id: BoardId): void => {
    setScreen({ kind: 'opening', library });
    library
      .open(id, {
        initialPageTitle: t('board.defaultPageTitle', { n: 1 }),
        ...(lifecycle === undefined ? {} : { lifecycle }),
      })
      .then(
        (handle) => setScreen({ kind: 'board', library, handle, closing: false }),
        (failure: unknown) =>
          setScreen({ kind: 'library', library, notice: errorMessage(failure) }),
      );
  };

  const close = (library: BoardLibrary, handle: OpenBoardHandle): void => {
    setScreen({ kind: 'board', library, handle, closing: true });
    handle.close().then(
      () => setScreen({ kind: 'library', library, notice: null }),
      (failure: unknown) => setScreen({ kind: 'library', library, notice: errorMessage(failure) }),
    );
  };

  switch (screen.kind) {
    case 'starting':
      return (
        <main className="dz-screen">
          <h1>{t('app.title')}</h1>
          <p role="status">{t('app.starting')}</p>
        </main>
      );
    case 'failed':
      return (
        <main className="dz-screen">
          <h1>{t('app.title')}</h1>
          <p role="alert" className="dz-alert">
            {t('app.startFailed')}
          </p>
        </main>
      );
    case 'opening':
      return (
        <main className="dz-screen">
          <h1>{t('app.title')}</h1>
          <p role="status">{t('library.loading')}</p>
        </main>
      );
    case 'library':
      return (
        <LibraryScreen
          library={screen.library}
          notice={screen.notice}
          onOpen={(id) => open(screen.library, id)}
        />
      );
    case 'board':
      return (
        <BoardScreen
          handle={screen.handle}
          closing={screen.closing}
          onClose={() => close(screen.library, screen.handle)}
        />
      );
  }
}

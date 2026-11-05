import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { BoardEngine, BoardLibrary, type LifecycleHost } from '@dvizh/engine';
import type { BoardId, Platform } from '@dvizh/platform';
import { createSchemaRegistry } from '@dvizh/schema';
import { useDocumentAppearance } from './appearance';
import { BoardScreen } from './BoardScreen';
import { StoresProvider, type Stores } from './context';
import { errorMessage } from './errors';
import { t } from './i18n';
import { BrandMark } from './icons';
import { LibraryScreen } from './LibraryScreen';
import { PrefsStore } from './stores/prefs-store';
import { UiStore, layoutOf } from './stores/ui-store';

export interface AppProps {
  /** The platform, or a promise of it for hosts that build it asynchronously. */
  readonly platform: Platform | Promise<Platform>;
  readonly lifecycle?: LifecycleHost;
  /** A development build: the engine exposes itself as `window.__dvizh` for tests. */
  readonly dev?: boolean;
}

interface Ready {
  readonly platform: Platform;
  readonly library: BoardLibrary;
  readonly stores: Stores;
}

type Screen =
  | { readonly kind: 'starting' }
  | { readonly kind: 'failed' }
  | (Ready & { readonly kind: 'library'; readonly notice: string | null })
  | (Ready & { readonly kind: 'opening' })
  | (Ready & { readonly kind: 'board'; readonly engine: BoardEngine; readonly closing: boolean });

const readyOf = ({ platform, library, stores }: Ready): Ready => ({ platform, library, stores });

/** Builds the preferences and UI stores, wired so a layout change is saved with the preferences. */
async function createStores(platform: Platform): Promise<{ stores: Stores; stop: () => void }> {
  let ui: UiStore | null = null;
  const prefs = new PrefsStore(platform.settings, {
    onSaveError: () => ui?.toast('error', t('toast.prefsSaveFailed')),
  });
  await prefs.load();
  const store = new UiStore(prefs.savedLayout);
  ui = store;
  prefs.setLayout(layoutOf(store.getState()));
  const unsubscribe = store.subscribe((state, previous) => {
    if (
      state.dockOpen !== previous.dockOpen ||
      state.dockTab !== previous.dockTab ||
      state.dockWidth !== previous.dockWidth ||
      state.pageStripOpen !== previous.pageStripOpen
    ) {
      prefs.setLayout(layoutOf(state));
    }
  });
  return {
    stores: { prefs, ui: store },
    stop: () => {
      unsubscribe();
      void prefs.flush();
      prefs.dispose();
      store.dispose();
    },
  };
}

function Splash({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <main className="dz-splash">
      <BrandMark />
      <h1>{t('app.title')}</h1>
      {children}
    </main>
  );
}

/** Keeps `html[data-theme]` and `html[data-touch]` in step with the preferences. */
function AppearanceSync(): null {
  useDocumentAppearance();
  return null;
}

export function App({ platform, lifecycle, dev = false }: AppProps): ReactElement {
  const [screen, setScreen] = useState<Screen>({ kind: 'starting' });

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | null = null;
    (async () => {
      const resolved = await platform;
      const created = await createStores(resolved);
      if (cancelled) {
        created.stop();
        return;
      }
      stop = created.stop;
      setScreen({
        kind: 'library',
        platform: resolved,
        library: new BoardLibrary(resolved),
        stores: created.stores,
        notice: null,
      });
    })().catch(() => {
      if (!cancelled) setScreen({ kind: 'failed' });
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [platform]);

  // Preferences are written on a short delay; make sure a pending write is not lost on exit.
  const stores = 'stores' in screen ? screen.stores : null;
  useEffect(() => {
    if (stores === null) return;
    const flush = (): void => void stores.prefs.flush();
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [stores]);

  const open = (ready: Ready, id: BoardId): void => {
    setScreen({ kind: 'opening', ...ready });
    BoardEngine.openById(
      { platform: ready.platform, registries: { schema: createSchemaRegistry() } },
      id,
      {
        initialPageTitle: t('board.defaultPageTitle', { n: 1 }),
        dev,
        features: ready.stores.prefs.features,
        ...(lifecycle === undefined ? {} : { lifecycle }),
        onError: (error) => {
          console.error(error);
          ready.stores.ui.toast('error', t('toast.engineError'));
        },
      },
    ).then(
      (engine) => setScreen({ kind: 'board', ...ready, engine, closing: false }),
      (failure: unknown) => setScreen({ kind: 'library', ...ready, notice: errorMessage(failure) }),
    );
  };

  const close = (ready: Ready, engine: BoardEngine): void => {
    setScreen({ kind: 'board', ...ready, engine, closing: true });
    engine.dispose().then(
      () => setScreen({ kind: 'library', ...ready, notice: null }),
      (failure: unknown) => setScreen({ kind: 'library', ...ready, notice: errorMessage(failure) }),
    );
  };

  switch (screen.kind) {
    case 'starting':
      return (
        <Splash>
          <p role="status">{t('app.starting')}</p>
        </Splash>
      );
    case 'failed':
      return (
        <Splash>
          <p role="alert" className="dz-alert">
            {t('app.startFailed')}
          </p>
        </Splash>
      );
    case 'opening':
      return (
        <StoresProvider {...screen.stores}>
          <AppearanceSync />
          <Splash>
            <p role="status">{t('library.loading')}</p>
          </Splash>
        </StoresProvider>
      );
    case 'library':
      return (
        <StoresProvider {...screen.stores}>
          <AppearanceSync />
          <LibraryScreen
            library={screen.library}
            notice={screen.notice}
            onOpen={(id) => open(readyOf(screen), id)}
          />
        </StoresProvider>
      );
    case 'board':
      return (
        <StoresProvider {...screen.stores}>
          <AppearanceSync />
          <BoardScreen
            engine={screen.engine}
            closing={screen.closing}
            onClose={() => close(readyOf(screen), screen.engine)}
          />
        </StoresProvider>
      );
  }
}

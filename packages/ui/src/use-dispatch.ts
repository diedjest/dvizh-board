import { useCallback } from 'react';
import { useEngine, useStores } from './context';
import { t } from './i18n';

/**
 * The one way a component runs a command: `engine.dispatch`. A failure is shown as a toast and
 * logged; it never escapes as an unhandled rejection.
 */
export function useDispatch(): (id: string, args?: unknown) => void {
  const engine = useEngine();
  const { ui } = useStores();
  return useCallback(
    (id, args) => {
      engine.dispatch(id, args).catch((error: unknown) => {
        console.error(error);
        ui.toast('error', t('toast.commandFailed'));
      });
    },
    [engine, ui],
  );
}

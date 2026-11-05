import type { ReactElement } from 'react';
import { useStores, useUi } from '../context';
import { t } from '../i18n';
import { IconButton } from '../widgets';

/**
 * Transient messages. The container always exists so assistive technology has a live region to
 * watch before the first message arrives.
 */
export function ToastHost(): ReactElement {
  const { ui } = useStores();
  const toasts = useUi((state) => state.toasts);
  return (
    <div
      className="dz-toasts"
      role="region"
      aria-label={t('toast.region')}
      aria-live="polite"
      data-testid="toasts"
    >
      {toasts.map((toast) => (
        <div key={toast.id} className="dz-toast" data-kind={toast.kind} data-testid="toast">
          <span className="dz-toast__message">{toast.message}</span>
          <IconButton
            icon="close"
            label={t('toast.dismiss')}
            tipSide="top"
            onClick={() => ui.dismissToast(toast.id)}
          />
        </div>
      ))}
    </div>
  );
}

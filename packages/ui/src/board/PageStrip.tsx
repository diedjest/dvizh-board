import type { ReactElement } from 'react';
import { useBoardView, useUi } from '../context';
import { t } from '../i18n';
import { useDispatch } from '../use-dispatch';
import { IconButton } from '../widgets';

/**
 * The bottom page strip. Thumbnails come with rendering of other pages; for now each page is a
 * tab with its title, which is all that switching needs. Toggled from the status bar.
 */
export function PageStrip(): ReactElement | null {
  const open = useUi((state) => state.pageStripOpen);
  const view = useBoardView();
  const dispatch = useDispatch();
  if (!open) return null;
  return (
    <nav className="dz-pagestrip" aria-label={t('strip.label')} data-testid="page-strip">
      <ul className="dz-pagestrip__list">
        {view.pages.map((page) => (
          <li key={page.id}>
            <button
              type="button"
              className="dz-pagetab"
              aria-current={page.id === view.currentPageId ? 'page' : undefined}
              onClick={() => dispatch('page.select', { pageId: page.id })}
            >
              {page.title}
            </button>
          </li>
        ))}
      </ul>
      <IconButton
        icon="plus"
        label={t('board.addPage')}
        disabled={view.readOnly}
        tipSide="top"
        onClick={() => dispatch('page.add')}
      />
    </nav>
  );
}

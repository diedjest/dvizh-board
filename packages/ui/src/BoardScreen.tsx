import { useCallback, useState, useSyncExternalStore, type ReactElement } from 'react';
import type { OpenBoardHandle, PageSummary, PersistenceState } from '@dvizh/engine';
import { t, type MessageKey } from './i18n';

export interface BoardScreenProps {
  readonly handle: OpenBoardHandle;
  readonly closing: boolean;
  readonly onClose: () => void;
}

const SAVE_TEXT: Record<PersistenceState, MessageKey> = {
  saved: 'board.save.saved',
  saving: 'board.save.saving',
  dirty: 'board.save.dirty',
  error: 'board.save.error',
  'read-only': 'board.save.readOnly',
  closed: 'board.save.closed',
};

interface PageTitleFieldProps {
  readonly page: PageSummary;
  readonly disabled: boolean;
  readonly onCommit: (title: string) => void;
}

/** Edits one page title; commits on Enter or blur. Remounted (by key) when the stored title changes. */
function PageTitleField({ page, disabled, onCommit }: PageTitleFieldProps): ReactElement {
  const [text, setText] = useState(page.title);
  const commit = (): void => {
    const next = text.trim();
    if (next.length > 0 && next !== page.title) onCommit(next);
    else setText(page.title);
  };
  return (
    <label className="dz-field">
      <span>{t('board.pageTitle')}</span>
      <input
        value={text}
        disabled={disabled}
        maxLength={200}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </label>
  );
}

export function BoardScreen({ handle, closing, onClose }: BoardScreenProps): ReactElement {
  const board = handle.board;
  const subscribe = useCallback((listener: () => void) => board.subscribe(listener), [board]);
  const view = useSyncExternalStore(subscribe, () => board.view);
  const current = view.pages.find((page) => page.id === view.currentPageId);

  return (
    <main className="dz-screen" data-testid="board">
      <header className="dz-header">
        <button type="button" className="dz-button" disabled={closing} onClick={onClose}>
          {t('board.back')}
        </button>
        <h1 data-testid="board-title">{view.title}</h1>
        <span
          role="status"
          className="dz-muted"
          data-testid="save-status"
          data-state={view.save.state}
        >
          {t(SAVE_TEXT[view.save.state])}
        </span>
      </header>

      {view.readOnly && (
        <p role="alert" className="dz-alert" data-testid="read-only-notice">
          {t('board.readOnly')}
        </p>
      )}
      {!view.valid && (
        <p role="alert" className="dz-alert">
          {t('board.invalid')}
        </p>
      )}
      {view.loadIssues.length > 0 && (
        <p role="alert" className="dz-alert">
          {t('board.loadIssues')}
        </p>
      )}

      <section aria-labelledby="pages-heading">
        <h2 id="pages-heading" className="dz-subheading">
          {t('board.pages')}
        </h2>
        <ul className="dz-list" aria-label={t('board.pages')}>
          {view.pages.map((page) => (
            <li key={page.id}>
              <button
                type="button"
                className="dz-button dz-page"
                aria-current={page.id === view.currentPageId ? 'page' : undefined}
                onClick={() => board.dispatch({ type: 'page.select', pageId: page.id })}
              >
                {page.title}
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="dz-button dz-primary"
          disabled={view.readOnly}
          onClick={() =>
            board.dispatch({
              type: 'page.add',
              title: t('board.defaultPageTitle', { n: view.pages.length + 1 }),
            })
          }
        >
          {t('board.addPage')}
        </button>
        {current !== undefined && (
          <PageTitleField
            key={`${current.id}:${current.title}`}
            page={current}
            disabled={view.readOnly}
            onCommit={(title) => board.dispatch({ type: 'page.rename', pageId: current.id, title })}
          />
        )}
      </section>
    </main>
  );
}

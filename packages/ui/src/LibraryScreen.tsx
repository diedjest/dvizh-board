import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import type { BoardId, BoardSummary } from '@dvizh/platform';
import { MAX_TITLE_LENGTH, type BoardLibrary } from '@dvizh/engine';
import { errorMessage } from './errors';
import { t } from './i18n';
import { BrandMark, Icon } from './icons';

export interface LibraryScreenProps {
  readonly library: BoardLibrary;
  /** Called with the id of the board to open, for both "Open" and a freshly created board. */
  readonly onOpen: (id: BoardId) => void;
  /** A failure from a previous screen (for example a board that would not open). */
  readonly notice?: string | null;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function LibraryScreen({
  library,
  onOpen,
  notice = null,
}: LibraryScreenProps): ReactElement {
  const [boards, setBoards] = useState<readonly BoardSummary[] | null>(null);
  const [error, setError] = useState<string | null>(notice);
  const [renaming, setRenaming] = useState<BoardId | null>(null);
  const [draft, setDraft] = useState('');
  const [confirming, setConfirming] = useState<BoardId | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setBoards(await library.list());
    } catch (failure) {
      setError(errorMessage(failure));
      setBoards([]);
    }
  }, [library]);

  useEffect(() => {
    let cancelled = false;
    library.list().then(
      (list) => {
        if (!cancelled) setBoards(list);
      },
      (failure: unknown) => {
        if (cancelled) return;
        setError(errorMessage(failure));
        setBoards([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [library]);

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const create = (): Promise<void> =>
    run(async () => {
      const id = await library.create(t('library.defaultTitle'));
      onOpen(id);
    });

  const submitRename = (event: FormEvent<HTMLFormElement>, id: BoardId): void => {
    event.preventDefault();
    const title = draft.trim();
    if (title.length === 0 || title.length > MAX_TITLE_LENGTH) {
      setError(t('library.titleInvalid'));
      return;
    }
    void run(async () => {
      await library.rename(id, title);
      setRenaming(null);
      await refresh();
    });
  };

  const remove = (id: BoardId): Promise<void> =>
    run(async () => {
      await library.delete(id);
      setConfirming(null);
      await refresh();
    });

  return (
    <main className="dz-lib" data-testid="library">
      <div className="dz-lib__inner">
        <header className="dz-lib__header">
          <div className="dz-brand">
            <BrandMark />
            <div>
              <h1>{t('app.title')}</h1>
              <p className="dz-brand__tagline">{t('app.tagline')}</p>
            </div>
          </div>
          <button type="button" className="dz-btn dz-btn--primary" disabled={busy} onClick={create}>
            <Icon name="plus" />
            {t('library.new')}
          </button>
        </header>

        <div className="dz-lib__section">
          <h2>{t('library.heading')}</h2>
        </div>
        {error !== null && (
          <p role="alert" className="dz-alert">
            {error}
          </p>
        )}
        {boards === null && <p className="dz-muted">{t('library.loading')}</p>}
        {boards !== null && boards.length === 0 && (
          <p className="dz-lib__empty">{t('library.empty')}</p>
        )}
        {boards !== null && boards.length > 0 && (
          <ul className="dz-lib__list" aria-label={t('library.heading')}>
            {boards.map((board) => (
              <li key={board.id} className="dz-lib__row" data-testid="board-row">
                {renaming === board.id ? (
                  <form
                    className="dz-lib__rename"
                    onSubmit={(event) => submitRename(event, board.id)}
                  >
                    <label className="dz-field">
                      <span>{t('library.renameLabel')}</span>
                      <input
                        className="dz-input"
                        autoFocus
                        value={draft}
                        maxLength={MAX_TITLE_LENGTH}
                        onChange={(event) => setDraft(event.target.value)}
                      />
                    </label>
                    <button type="submit" className="dz-btn dz-btn--primary" disabled={busy}>
                      {t('library.save')}
                    </button>
                    <button type="button" className="dz-btn" onClick={() => setRenaming(null)}>
                      {t('library.cancel')}
                    </button>
                  </form>
                ) : (
                  <>
                    <span className="dz-lib__tile" aria-hidden="true">
                      <Icon name="page" />
                    </span>
                    <div className="dz-lib__main">
                      <strong className="dz-lib__title">{board.title}</strong>
                      <span className="dz-lib__meta">
                        {t('library.updated', { when: dateFormat.format(board.updatedAt) })}
                      </span>
                    </div>
                    {confirming === board.id ? (
                      <div
                        className="dz-lib__confirm"
                        role="group"
                        aria-label={t('library.delete')}
                      >
                        <span>{t('library.confirmDelete', { title: board.title })}</span>
                        <button
                          type="button"
                          className="dz-btn dz-btn--danger"
                          disabled={busy}
                          onClick={() => void remove(board.id)}
                        >
                          {t('library.confirmDeleteYes')}
                        </button>
                        <button
                          type="button"
                          className="dz-btn"
                          onClick={() => setConfirming(null)}
                        >
                          {t('library.cancel')}
                        </button>
                      </div>
                    ) : (
                      <div className="dz-lib__actions">
                        <button
                          type="button"
                          className="dz-btn dz-btn--primary"
                          aria-label={`${t('library.open')}: ${board.title}`}
                          onClick={() => onOpen(board.id)}
                        >
                          {t('library.open')}
                        </button>
                        <button
                          type="button"
                          className="dz-btn"
                          aria-label={`${t('library.rename')}: ${board.title}`}
                          onClick={() => {
                            setRenaming(board.id);
                            setDraft(board.title);
                            setError(null);
                          }}
                        >
                          {t('library.rename')}
                        </button>
                        <button
                          type="button"
                          className="dz-btn dz-btn--ghost"
                          aria-label={`${t('library.delete')}: ${board.title}`}
                          onClick={() => setConfirming(board.id)}
                        >
                          {t('library.delete')}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}

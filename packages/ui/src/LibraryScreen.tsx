import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import type { BoardId, BoardSummary } from '@dvizh/platform';
import { MAX_TITLE_LENGTH, type BoardLibrary } from '@dvizh/engine';
import { errorMessage } from './errors';
import { t } from './i18n';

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
    <main className="dz-screen" data-testid="library">
      <header className="dz-header">
        <h1>{t('app.title')}</h1>
        <button type="button" className="dz-button dz-primary" disabled={busy} onClick={create}>
          {t('library.new')}
        </button>
      </header>
      <h2 className="dz-subheading">{t('library.heading')}</h2>
      {error !== null && (
        <p role="alert" className="dz-alert">
          {error}
        </p>
      )}
      {boards === null && <p>{t('library.loading')}</p>}
      {boards !== null && boards.length === 0 && <p>{t('library.empty')}</p>}
      {boards !== null && boards.length > 0 && (
        <ul className="dz-list" aria-label={t('library.heading')}>
          {boards.map((board) => (
            <li key={board.id} className="dz-row" data-testid="board-row">
              {renaming === board.id ? (
                <form className="dz-inline" onSubmit={(event) => submitRename(event, board.id)}>
                  <label className="dz-field">
                    <span>{t('library.renameLabel')}</span>
                    <input
                      autoFocus
                      value={draft}
                      maxLength={MAX_TITLE_LENGTH}
                      onChange={(event) => setDraft(event.target.value)}
                    />
                  </label>
                  <button type="submit" className="dz-button dz-primary" disabled={busy}>
                    {t('library.save')}
                  </button>
                  <button type="button" className="dz-button" onClick={() => setRenaming(null)}>
                    {t('library.cancel')}
                  </button>
                </form>
              ) : (
                <>
                  <div className="dz-grow">
                    <strong className="dz-title">{board.title}</strong>
                    <span className="dz-muted">
                      {t('library.updated', { when: dateFormat.format(board.updatedAt) })}
                    </span>
                  </div>
                  {confirming === board.id ? (
                    <div className="dz-inline" role="group" aria-label={t('library.delete')}>
                      <span>{t('library.confirmDelete', { title: board.title })}</span>
                      <button
                        type="button"
                        className="dz-button dz-danger"
                        disabled={busy}
                        onClick={() => void remove(board.id)}
                      >
                        {t('library.confirmDeleteYes')}
                      </button>
                      <button
                        type="button"
                        className="dz-button"
                        onClick={() => setConfirming(null)}
                      >
                        {t('library.cancel')}
                      </button>
                    </div>
                  ) : (
                    <div className="dz-inline">
                      <button
                        type="button"
                        className="dz-button dz-primary"
                        aria-label={`${t('library.open')}: ${board.title}`}
                        onClick={() => onOpen(board.id)}
                      >
                        {t('library.open')}
                      </button>
                      <button
                        type="button"
                        className="dz-button"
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
                        className="dz-button"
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
    </main>
  );
}

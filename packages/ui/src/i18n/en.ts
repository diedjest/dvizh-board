/**
 * English strings (ARCHITECTURE.md section 3: "English first; every string through `t()`").
 *
 * Keys are flat and dotted by area. Interpolation uses `{{name}}`.
 */
export const en = {
  'app.title': 'Dvizh Board',
  'app.starting': 'Starting…',
  'app.startFailed': 'Dvizh Board could not start. Close it and try again.',

  'library.heading': 'Your boards',
  'library.loading': 'Loading boards…',
  'library.empty': 'No boards yet. Create your first one.',
  'library.new': 'New board',
  'library.defaultTitle': 'Untitled board',
  'library.open': 'Open',
  'library.rename': 'Rename',
  'library.renameLabel': 'Board title',
  'library.save': 'Save',
  'library.cancel': 'Cancel',
  'library.delete': 'Delete',
  'library.confirmDelete': 'Delete “{{title}}”? This cannot be undone.',
  'library.confirmDeleteYes': 'Delete board',
  'library.updated': 'Updated {{when}}',
  'library.titleInvalid': 'A title needs 1 to 200 characters.',

  'board.back': 'All boards',
  'board.pages': 'Pages',
  'board.addPage': 'Add page',
  'board.defaultPageTitle': 'Page {{n}}',
  'board.pageTitle': 'Page title',
  'board.readOnly':
    'This board was made with a newer version of Dvizh Board. You can look at it, but it cannot be changed.',
  'board.invalid': 'This board has problems that could not be repaired.',
  'board.loadIssues': 'Some parts of this board could not be read.',
  'board.save.saved': 'All changes saved',
  'board.save.saving': 'Saving…',
  'board.save.dirty': 'Unsaved changes',
  'board.save.error': 'Could not save. Trying again…',
  'board.save.readOnly': 'Read-only',
  'board.save.closed': 'Closed',

  'error.generic': 'Something went wrong. Please try again.',
  'error.busy': 'This board is open in another window.',
  'error.notFound': 'This board no longer exists.',
  'error.loadFailed': 'This board could not be opened.',
  'error.diskFull': 'There is not enough storage space.',
} as const;

export type MessageKey = keyof typeof en;

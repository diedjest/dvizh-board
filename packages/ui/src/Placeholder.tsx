import type { ReactElement } from 'react';

// M00 placeholder. The i18n layer (`t()`) and theme tokens arrive with the UI shell milestone,
// so the only strings here live in one place to be moved behind `t()` then.
const text = {
  title: 'Dvizh Board',
  subtitle: 'A whiteboard built for mathematics.',
} as const;

export function Placeholder(): ReactElement {
  return (
    <main className="placeholder" data-testid="app-placeholder">
      <h1>{text.title}</h1>
      <p>{text.subtitle}</p>
    </main>
  );
}

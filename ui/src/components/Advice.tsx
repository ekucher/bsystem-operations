import type { ReactNode } from 'react';
import { lowerFirst } from '../fmt';

// Під причиною: що це означає й що робити. Немає тексту — немає й рядка.
export function Advice({ meaning, action }: { meaning?: string; action?: string }) {
  return (
    <>
      {meaning && <span className="advice">{meaning}</span>}
      {action && <span className="advice"><b>Що робити:</b> {lowerFirst(action)}</span>}
    </>
  );
}

// Коди, назви кроків Toolkit, шляхи й ID: оператору вони не потрібні.
export function TechDetails({ lines }: { lines: ReactNode[] }) {
  if (!lines.length) return null;
  return (
    <details className="tech">
      <summary>Подробиці для техпідтримки</summary>
      <ul>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
    </details>
  );
}

import { useEffect, useState } from 'react';
import type { RunStage } from '../types';
import { IconCritical, IconPending, IconSkipped, IconSuccess, IconWarning } from '../icons';

const ICON = { ok: IconSuccess, warning: IconWarning, error: IconCritical, skipped: IconSkipped, unknown: IconPending };
const STAGE_TEXT: Record<RunStage['status'], string> = { ok: 'готово', warning: 'попередження', error: 'помилка', skipped: 'пропущено', unknown: 'невідомо' };

export function stageSummary(stages: RunStage[]): string {
  const c = { ok: 0, warning: 0, error: 0, skipped: 0, unknown: 0 };
  for (const s of stages) c[s.status] += 1;
  return `готово ${c.ok} · попереджень ${c.warning} · пропущено ${c.skipped} · помилок ${c.error}${c.unknown ? ` · невідомо ${c.unknown}` : ''}`;
}

// Коротші за хвилину показуємо як «<1 хв»; без тривалості — нічого.
export function duration(ms: number | null): string {
  if (ms === null) return '';
  const min = Math.round(ms / 60_000);
  if (!min) return '<1 хв';
  return min >= 60 ? `${Math.floor(min / 60)} год ${min % 60} хв` : `${min} хв`;
}

const PHONE = '(max-width: 767px)';
export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => !!window.matchMedia?.(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia?.(PHONE);
    if (!query) return;
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return phone;
}

export default function StageList({ stages, columns }: { stages: RunStage[]; columns?: boolean }) {
  return (
    <ol className={columns ? 'stages stages-columns' : 'stages'}>
      {stages.map((s, i) => {
        const Icon = ICON[s.status];
        return (
          <li key={`${i}:${s.name}`} className={`stage-${s.status}`}>
            <span className="stage-name">{s.name}{s.details && <span className="stage-note"> — {s.details}</span>}</span>
            <span className="stage-state"><Icon />{STAGE_TEXT[s.status]}</span>
            <span className="stage-time num">{s.status === 'skipped' ? '' : duration(s.durationMs)}</span>
          </li>
        );
      })}
    </ol>
  );
}

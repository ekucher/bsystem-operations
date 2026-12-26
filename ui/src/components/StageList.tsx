import { useEffect, useState } from 'react';
import type { RunStage } from '../types';
import { IconCritical, IconPending, IconSkipped, IconSuccess, IconWarning } from '../icons';
import { Advice } from './Advice';

const ICON = { ok: IconSuccess, warning: IconWarning, error: IconCritical, skipped: IconSkipped, unknown: IconPending };
const STAGE_TEXT: Record<RunStage['status'], string> = { ok: 'готово', warning: 'увага', error: 'збій', skipped: 'пропущено', unknown: 'невідомо' };

// Порада є й у пропущеного кроку, якщо пропуск — наслідок обриву.
export const isBadStage = (s: RunStage): boolean => s.status === 'error' || s.status === 'warning' || !!s.action;

// «10 готово, 2 пропущено»: нулів не пишемо.
export function stageSummary(stages: RunStage[]): string {
  return (['error', 'warning', 'ok', 'skipped', 'unknown'] as const)
    .map((status) => [stages.filter((s) => s.status === status).length, STAGE_TEXT[status]] as const)
    .filter(([n]) => n > 0)
    .map(([n, text]) => `${n} ${text}`)
    .join(', ');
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

export default function StageList({ stages, columns, brief }: { stages: RunStage[]; columns?: boolean; brief?: boolean }) {
  return (
    <ol className={columns ? 'stages stages-columns' : 'stages'}>
      {stages.map((s, i) => {
        const Icon = ICON[s.status];
        return (
          <li key={`${i}:${s.name}`} className={`stage-${s.status}`}>
            <span className="stage-name">
              {s.title ?? s.name}{s.note && <span className="stage-note"> — {s.note}</span>}
              {!brief && isBadStage(s) && <Advice meaning={s.meaning} action={s.action} />}
            </span>
            <span className="stage-state"><Icon />{STAGE_TEXT[s.status]}</span>
            <span className="stage-time num">{s.status === 'skipped' ? '' : duration(s.durationMs)}</span>
          </li>
        );
      })}
    </ol>
  );
}

// Проблемні кроки видно одразу, решта — під підсумком.
export function Stages({ stages, columns }: { stages: RunStage[] | null; columns?: boolean }) {
  if (!stages?.length) return <p className="muted">Подробиць про кроки немає.</p>;
  const bad = stages.filter(isBadStage);
  return (
    <>
      {bad.length > 0 && <StageList stages={bad} />}
      <details className="stage-more">
        <summary>Усі кроки: {stageSummary(stages)}</summary>
        {/* Пораду вже дано вище. */}
        <StageList stages={stages} columns={columns} brief />
      </details>
    </>
  );
}

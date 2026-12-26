import { nightLabel } from '../fmt';
import type { NightState } from '../types';
import NightBar, { NIGHT_TEXT } from './NightBar';

type Night = { night: string; state: NightState };

export function summaryOfNights(nights: Night[]): string {
  const count = new Map<string, number>();
  for (const n of nights) count.set(NIGHT_TEXT[n.state], (count.get(NIGHT_TEXT[n.state]) ?? 0) + 1);
  return `Ночей: ${nights.length}. ${[...count].map(([k, v]) => `${k} — ${v}`).join(', ')}`;
}

// Мала матриця в рядку списку: картинка з текстовим відповідником.
export default function NightMatrix({ nights, height = 26 }: { nights: Night[]; height?: number }) {
  const w = 7;
  const gap = 3;
  const width = nights.length * (w + gap) - gap;
  return (
    <svg className="matrix" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={summaryOfNights(nights)}>
      {nights.map((n, i) => (
        <g key={n.night}>
          <title>{`${nightLabel(n.night)}: ${NIGHT_TEXT[n.state]}`}</title>
          <NightBar state={n.state} x={i * (w + gap)} width={w} height={height} />
        </g>
      ))}
    </svg>
  );
}

export function Legend() {
  return (
    <ul className="legend" aria-label="Позначення стовпчиків">
      {(['ok', 'warning', 'local_only', 'partial', 'failed', 'nodata', 'pending'] as const).map((state) => (
        <li key={state}>
          <svg width={8} height={18} aria-hidden="true">
            <NightBar state={state} x={0} width={8} height={18} />
          </svg>
          {NIGHT_TEXT[state]}
        </li>
      ))}
    </ul>
  );
}

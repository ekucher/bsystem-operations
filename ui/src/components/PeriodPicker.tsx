import { addDays, NIGHTS_LIMIT, type Period } from '../period';

// from, to — межі показаного періоду: з них починається «Свій період».
export default function PeriodPicker({ period, latest, from, to, onChange }: { period: Period; latest: string; from: string; to: string; onChange: (p: Period) => void }) {
  const option = (label: string, pressed: boolean, next: Period) => (
    <button type="button" className="tab" aria-pressed={pressed} onClick={() => onChange(next)}>{label}</button>
  );
  const range = (from: string, to: string) => { if (from && to) onChange({ kind: 'range', from: from < to ? from : to, to: from < to ? to : from }); };
  return (
    <div className="period">
      <div className="period-options" role="group" aria-label="Період" title="Доба рахується від полудня до полудня, щоб нічні завдання не розривалися; нова з’являється о 22:00">
        {option('Поточна доба', period.kind === 'night', { kind: 'night' })}
        {option('7 діб', period.kind === 'days' && period.n === 7, { kind: 'days', n: 7 })}
        {option('30 діб', period.kind === 'days' && period.n === 30, { kind: 'days', n: 30 })}
        {option('Свій період', period.kind === 'range', { kind: 'range', from: from < to ? from : addDays(to, -13), to })}
      </div>
      {period.kind === 'range' && (
        <div className="period-range">
          <label>від <input type="date" value={period.from} min={addDays(latest, 1 - NIGHTS_LIMIT)} max={latest} onChange={(e) => range(e.target.value, period.to)} /></label>
          <label>до <input type="date" value={period.to} min={addDays(latest, 1 - NIGHTS_LIMIT)} max={latest} onChange={(e) => range(period.from, e.target.value)} /></label>
        </div>
      )}
    </div>
  );
}

import { getServices } from '../api';
import { plural, stamp } from '../fmt';
import { IconCritical, IconService, IconSkipped, IconSuccess, IconWarning } from '../icons';
import { periodLabel, periodQuery } from '../period';
import { useStore } from '../store';
import type { ServiceState, ServicesHistory } from '../types';
import { ROWS_QUERY } from '../useFleet';
import { useLoad } from '../useLoad';
import LoadState from './Load';
import PeriodPicker from './PeriodPicker';

const TEXT: Record<ServiceState, string> = { running: 'працює', stopped: 'зупинена', disabled: 'вимкнено навмисно', unknown: 'невідомо' };
const START: Record<string, string> = { Automatic: 'запускається автоматично', Manual: 'запускається вручну', Disabled: 'запуск вимкнено навмисно' };
const ICON = { running: IconSuccess, stopped: IconCritical, disabled: IconSkipped, unknown: IconWarning };

interface Span { from: number; to: number; state: ServiceState | 'service' }

// Зупинка в межах обслуговування — очікувана: таку частину відрізка показано окремо.
function split(spans: ServicesHistory['services'][number]['spans'], windows: ServicesHistory['maintenance']): Span[] {
  return spans.flatMap((span): Span[] => {
    const from = Date.parse(span.from);
    const to = Date.parse(span.to);
    if (span.state !== 'stopped') return [{ from, to, state: span.state }];
    const out: Span[] = [];
    let at = from;
    for (const w of windows) {
      const start = Math.max(at, Date.parse(w.from));
      const end = Math.min(to, Date.parse(w.to));
      if (end <= start) continue;
      if (start > at) out.push({ from: at, to: start, state: 'stopped' });
      out.push({ from: start, to: end, state: 'service' });
      at = end;
    }
    if (to > at) out.push({ from: at, to, state: 'stopped' });
    return out;
  });
}

export default function ServicesTab({ serverId }: { serverId: string }) {
  const { period, setPeriod, nights } = useStore();
  const query = periodQuery(period) || 'days=1';
  const load = useLoad(() => getServices(serverId, query), `${serverId}:${query}`);
  const latest = nights[ROWS_QUERY]?.latest;
  const data = load.data;
  const own = data && latest ? { from: data.from.slice(0, 10), to: period.kind === 'range' && period.to < latest ? period.to : latest } : null;
  return (
    <>
      {latest && <PeriodPicker period={period} latest={latest} from={period.kind === 'range' ? period.from : own?.from ?? latest} to={own?.to ?? latest} onChange={setPeriod} />}
      <section className="panel">
        <h2><IconService /> Служби BRAVO</h2>
        <LoadState load={load} />
        {data && (data.services.length === 0 ? <p className="muted">Сервер ще не повідомив про служби.</p> : (
          <>
            <p className="muted">Стан відомий лише на час перевірок, тому момент зміни приблизний. Стрічка: {latest && periodLabel(period, period.kind === 'range' ? period.from : latest, period.kind === 'range' ? period.to : latest).replace('поточна доба · ', 'ця доба ')}. Керування службами з монітора немає.</p>
            <ul className="service-list">
              {data.services.map((s) => {
                const Icon = ICON[s.state];
                const line = split(s.spans, data.maintenance);
                const total = line.length ? line[line.length - 1].to - line[0].from : 0;
                const stops = line.filter((x) => x.state === 'stopped').length;
                const planned = line.filter((x) => x.state === 'service').length;
                return (
                  <li key={s.name} className={`service service-${s.state}`}>
                    <div className="service-head">
                      <strong>{s.name}</strong>
                      <span className="service-state"><Icon />{TEXT[s.state]}{s.state !== 'disabled' && (s.since ? ` з ${stamp(s.since)}` : `, без змін з ${stamp(s.knownFrom)}`)}</span>
                      <span className="muted">{s.state === 'disabled' ? '' : `${s.startMode ? START[s.startMode] ?? s.startMode : 'як запускається, невідомо'} · `}станом на {stamp(s.reportedAt)}</span>
                    </div>
                    <div className="strip" role="img" aria-label={`${s.name}: зупинок поза обслуговуванням ${stops}, на час обслуговування ${planned}`}>
                      {line.map((x, i) => <i key={i} className={`strip-${x.state}`} style={{ flexGrow: Math.max(x.to - x.from, total / 250) }} title={`${stamp(x.from)} – ${stamp(x.to)}: ${x.state === 'service' ? 'зупинка на обслуговування' : TEXT[x.state]}`} />)}
                    </div>
                    <p className="muted">Зупинок поза обслуговуванням: {stops} · на обслуговування: {planned}</p>
                  </li>
                );
              })}
            </ul>
            <p className="legend-line"><span><i className="strip-running" /> працює</span><span><i className="strip-service" /> обслуговування</span><span><i className="strip-stopped" /> зупинена</span><span><i className="strip-disabled" /> вимкнено навмисно</span><span><i className="strip-unknown" /> невідомо</span></p>
            <p className="muted">{plural(data.services.length, 'служба', 'служби', 'служб')}. Історія з подій сервера.</p>
          </>
        ))}
      </section>
    </>
  );
}

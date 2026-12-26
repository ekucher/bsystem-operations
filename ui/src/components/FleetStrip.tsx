import { byUrgency } from '../fleet';
import { nightsOfServer } from '../progress';
import type { FleetNights, MonitorServer, NightState } from '../types';
import { useWidth } from '../useWidth';
import NightBar from './NightBar';

// Стан стовпчика «сервер зараз»: без свіжої копії успішним не показуємо.
function stripState(s: MonitorServer, rows: FleetNights | undefined): NightState {
  const last = rows && nightsOfServer(rows, s.id).filter((n) => n.state !== 'pending').pop()?.state;
  if (!s.copies.fresh && last !== 'failed' && last !== 'partial') return 'nodata';
  return last ?? 'nodata';
}

// Настінний екран: стовпчик на сервер, спершу без свіжої копії. Вузькі (< 6 px) стають частками.
export default function FleetStrip({ servers, rows, height, maxBar }: { servers: MonitorServer[]; rows: FleetNights | undefined; height: number; maxBar: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const sorted = servers.filter((s) => s.status === 'approved').sort(byUrgency);
  const n = sorted.length;
  const gap = n > 40 ? 2 : 4;
  const bar = n ? Math.min(maxBar, (width - gap * (n - 1)) / n) : 0;
  const stale = sorted.filter((s) => !s.copies.fresh).length;
  const fresh = n - stale;
  return (
    <div ref={ref} className="strip-wall" role="img" aria-label={`Без свіжої копії: ${stale}. Зі свіжою: ${fresh}.`}>
      {width > 0 && n > 0 && (bar >= 6 ? (
        <svg width={width} height={height} aria-hidden="true">
          {sorted.map((s, i) => (
            <g key={s.id}>
              <title>{s.institution_name ?? s.institution_code}</title>
              <NightBar state={stripState(s, rows)} alert={!s.copies.fresh} x={i * (bar + gap)} width={bar} height={height} />
            </g>
          ))}
        </svg>
      ) : (
        <div className="shares" style={{ height }}>
          {stale > 0 && <span className="share share-bad" style={{ flexGrow: stale }}>{stale}</span>}
          {fresh > 0 && <span className="share share-good" style={{ flexGrow: fresh }}>{fresh}</span>}
        </div>
      ))}
    </div>
  );
}

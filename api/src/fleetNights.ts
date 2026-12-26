import { addDays, isNightAwaited, latestNight, nightOf, DAY_MS } from './kyivTime.js';
import type { FleetNightsView, NightCounts, StageKey, StageResult } from './monitorViews.js';
import type { NightStore } from './nightStore.js';
import { NIGHTS_LIMIT, type PeriodQuery } from './schemas.js';

export interface Period {
  from: string;
  to: string;
  latest: string;
  detailsFrom: string;
}

export function resolvePeriod(query: PeriodQuery, now: Date, retentionDays: number): Period {
  const latest = latestNight(now);
  const floor = addDays(latest, 1 - NIGHTS_LIMIT);
  const clamp = (night: string): string => (night > latest ? latest : night < floor ? floor : night);
  const to = clamp(query.to ?? latest);
  const from = clamp(query.from ?? addDays(to, 1 - (query.days ?? 1)));
  return { from, to, latest, detailsFrom: addDays(nightOf(now.getTime() - retentionDays * DAY_MS), 1) };
}

export function nightsOf(from: string, to: string): string[] {
  const count = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  return Array.from({ length: count }, (_, i) => addDays(from, i));
}

// Перша ніч, за яку сервер уже міг звітувати: підключений удень — уже
// найближча, підключений пізно ввечері — наступна.
export const firstExpectedNight = (approvedAt: string): string => addDays(latestNight(new Date(approvedAt)), 1);

export interface FleetServer {
  id: string;
  approvedAt: string;
  workingHours: boolean;
  // Копіювання поза сервер вимкнено: до смуги не входить.
  localOnly: boolean;
}

const LETTER: Record<string, string> = { ok: 'O', warning: 'W', local_only: 'L', partial: 'P', failed: 'F', skipped: '.' };
const CLASS: Record<string, keyof NightCounts> = { O: 'full', W: 'full', L: 'local', P: 'partial', F: 'failed', N: 'nodata', '.': 'wait' };
// Від найгіршого: знак тижня — найгірша з його ночей.
const WORST = 'FPLNW.O-';
const RESULTS: StageResult[] = ['ok', 'warning', 'error', 'none', 'off'];
const BACKUP_RANK: Record<string, number> = { ok: 1, local_only: 1, warning: 2, partial: 3, failed: 3, skipped: 0 };
const BY_RANK: StageResult[] = ['none', 'ok', 'warning', 'error'];

function offsiteRank(outcome: string, sftp: string | null, smb: string | null): number {
  if (outcome === 'failed' || sftp === 'failed' || smb === 'failed') {
    return 3;
  }
  const sent = [sftp, smb].filter((state) => state === 'ok' || state === 'warning');
  if (sent.length === 0) {
    return 0;
  }
  return outcome === 'partial' || sent.includes('warning') ? 2 : 1;
}

export function fleetNights(store: NightStore, servers: FleetServer[], period: Period, now: Date): FleetNightsView {
  const nights = nightsOf(period.from, period.to);
  const nightIndex = new Map(nights.map((night, i) => [night, i]));
  // Скількох ночей ще чекають (це щонайбільше остання).
  const awaited = nights.map((night) => isNightAwaited(night, now));
  const rows = new Map(
    servers.map((server) => [server.id, { server, letters: new Array<string>(nights.length).fill(''), backup: 0, offsite: 0, maintenance: 0, health: 0 }]),
  );
  for (const [serverId, night, outcome, sftp, smb] of store.fleetBackupNights(period.from, period.to)) {
    const row = rows.get(serverId);
    if (row) {
      row.letters[nightIndex.get(night)!] = LETTER[outcome];
      row.backup = Math.max(row.backup, BACKUP_RANK[outcome]);
      row.offsite = Math.max(row.offsite, offsiteRank(outcome, sftp, smb));
    }
  }
  for (const { server_id: serverId, stream, worst } of store.fleetStreamResults(period.from, period.to)) {
    const row = rows.get(serverId);
    if (row) {
      row[stream] = worst;
    }
  }

  const weekly = nights.length > 90;
  // Стовпчик кожної ночі: сама ніч або тиждень від понеділка.
  const columns: { from: string; to: string; first: number; last: number }[] = [];
  nights.forEach((night, i) => {
    if (i === 0 || !weekly || new Date(night).getUTCDay() === 1) {
      columns.push({ from: night, to: night, first: i, last: i });
    } else {
      const column = columns[columns.length - 1];
      column.to = night;
      column.last = i;
    }
  });
  const counts = columns.map((): NightCounts => ({ full: 0, local: 0, partial: 0, failed: 0, nodata: 0, wait: 0 }));
  const stages = Object.fromEntries(
    (['backup', 'offsite', 'maintenance', 'health'] as StageKey[]).map((key) => [
      key,
      {
        total: 0,
        counts: { ok: 0, warning: 0, error: 0, none: 0, off: 0 },
        servers: { ok: [], warning: [], error: [], none: [], off: [] },
      },
    ]),
  ) as unknown as FleetNightsView['stages'];

  const list = [...rows.values()].map(({ server, letters, ...ranks }) => {
    const first = firstExpectedNight(server.approvedAt);
    const filled = letters.map((letter, i) => letter || (nights[i] < first ? '-' : awaited[i] ? '.' : 'N'));
    const cells = columns.map((column, c) => {
      let worst = '-';
      for (let i = column.first; i <= column.last; i += 1) {
        const letter = filled[i];
        if (letter !== '-') {
          counts[c][CLASS[letter]] += 1;
        }
        if (WORST.indexOf(letter) < WORST.indexOf(worst)) {
          worst = letter;
        }
      }
      return worst;
    });
    const results = {} as Record<StageKey, StageResult | null>;
    for (const key of Object.keys(stages) as StageKey[]) {
      if (key === 'offsite' && server.localOnly) {
        results[key] = null;
        continue;
      }
      const result = ranks[key] === 0 && (server.workingHours || filled.every((letter) => letter === '-')) ? 'off' : BY_RANK[ranks[key]];
      results[key] = result;
      stages[key].counts[result] += 1;
      stages[key].servers[result].push(server.id);
    }
    return { serverId: server.id, cells: cells.join(''), results };
  });
  for (const stage of Object.values(stages)) {
    stage.total = RESULTS.reduce((sum, result) => sum + (result === 'off' ? 0 : stage.counts[result]), 0);
  }
  return {
    from: period.from,
    to: period.to,
    latest: period.latest,
    granularity: weekly ? 'week' : 'night',
    detailsFrom: period.detailsFrom,
    stages,
    columns: columns.map(({ from, to }, i) => ({ from, to, counts: counts[i], total: Object.values(counts[i]).reduce((a: number, b: number) => a + b, 0) })),
    servers: list,
  };
}

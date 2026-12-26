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

// skipped (код 20): копії не було, тож після 08:00 це ніч без даних.
const LETTER: Record<string, string> = { ok: 'O', warning: 'W', local_only: 'L', partial: 'P', failed: 'F', skipped: '' };
const CLASS: Record<string, keyof NightCounts> = { O: 'full', W: 'full', L: 'local', P: 'partial', F: 'failed', N: 'nodata', '.': 'wait' };
// Від найгіршого: знак тижня — найгірша з його ночей.
const WORST = 'FPLWN.O-';
const RESULTS: StageResult[] = ['ok', 'warning', 'error', 'none', 'off'];
const BACKUP_RANK: Record<string, number> = { ok: 1, local_only: 1, warning: 2, partial: 3, failed: 3, skipped: 0 };
// Скільки ночей без жодного результату робить тишу сервера робочого часу
// помітною: окремі порожні ночі для нього звичайні.
const WORKING_HOURS_SILENT_NIGHTS = 7;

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

// Найгірше за період: помилка, попередження, очікувана ніч без результату, успіх.
function periodResult(worst: number, settled: number, expected: number, workingHours: boolean): StageResult {
  if (worst >= 2) {
    return worst === 3 ? 'error' : 'warning';
  }
  if (workingHours) {
    return worst === 1 ? 'ok' : expected >= WORKING_HOURS_SILENT_NIGHTS ? 'none' : 'off';
  }
  return worst === 1 && settled >= expected ? 'ok' : 'none';
}

export function fleetNights(store: NightStore, servers: FleetServer[], period: Period, now: Date): FleetNightsView {
  const nights = nightsOf(period.from, period.to);
  const nightIndex = new Map(nights.map((night, i) => [night, i]));
  const awaited = nights.map((night) => isNightAwaited(night, now));
  // Ночі, результат яких уже мав бути: від firstIndex до settledCount.
  const settledCount = awaited.includes(true) ? awaited.indexOf(true) : nights.length;
  const first = Object.fromEntries(servers.map(({ id, approvedAt }) => [id, firstExpectedNight(approvedAt)]));
  const tally = () => ({ worst: 0, settled: 0 });
  const rows = new Map(
    servers.map((server) => {
      const firstIndex = nights.findIndex((night) => night >= first[server.id]);
      return [
        server.id,
        {
          server,
          firstIndex: firstIndex === -1 ? nights.length : firstIndex,
          letters: new Array<string>(nights.length).fill(''),
          stages: { backup: tally(), offsite: tally(), maintenance: tally(), health: tally() },
        },
      ];
    }),
  );
  for (const [serverId, night, outcome, sftp, smb] of store.fleetBackupNights(period.from, period.to)) {
    const row = rows.get(serverId);
    if (!row) {
      continue;
    }
    const i = nightIndex.get(night)!;
    row.letters[i] = LETTER[outcome];
    const expected = i >= row.firstIndex && i < settledCount;
    const note = (stage: { worst: number; settled: number }, rank: number, done: boolean): void => {
      stage.worst = Math.max(stage.worst, rank);
      stage.settled += expected && done ? 1 : 0;
    };
    const backup = BACKUP_RANK[outcome];
    const offsite = offsiteRank(outcome, sftp, smb);
    note(row.stages.backup, backup, backup > 0);
    // Поки копіювання поза сервер було вимкнено, його й не чекали.
    note(row.stages.offsite, offsite, offsite > 0 || (sftp === 'off' && smb === 'off'));
  }
  const settledTo = settledCount > 0 ? nights[settledCount - 1] : '';
  for (const { server_id: serverId, stream, ...tallied } of store.fleetStreamResults(period.from, period.to, first, settledTo)) {
    rows.get(serverId)!.stages[stream] = tallied;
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

  const list = [...rows.values()].map(({ server, firstIndex, letters, stages: tallies }) => {
    const filled = letters.map((letter, i) => letter || (i < firstIndex ? '-' : awaited[i] ? '.' : 'N'));
    const expected = Math.max(0, settledCount - firstIndex);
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
      const { worst, settled } = tallies[key];
      const result =
        worst === 0 && filled.every((letter) => letter === '-') ? 'off' : periodResult(worst, settled, expected, server.workingHours);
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

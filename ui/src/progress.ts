// Загальний прогрес парку: числа й стани беруться з /admin/fleet/nights,
// тут лише відбір серверів і слова.
import { form, nightAwaited, nightLabel } from './fmt';
import type { FleetNights, MonitorServer, NightCounts, NightState, StageKey, StageResult } from './types';

export type NightClass = keyof NightCounts;
export type Pick =
  | { kind: 'tonight'; stage: StageKey; result: StageResult }
  | { kind: 'night'; date: string; cls: NightClass | 'notfull' }
  | { kind: 'since'; value: 'new' | 'ongoing' | 'resolved' };

export const STAGES: [StageKey, string][] = [
  ['backup', 'Резервна копія'],
  ['offsite', 'Копія поза сервером'],
  ['maintenance', 'Обслуговування'],
  ['health', 'Перевірка стану'],
];
export const RESULTS: StageResult[] = ['ok', 'warning', 'error', 'none'];
export const NIGHT_CLASSES: NightClass[] = ['full', 'local', 'partial', 'failed', 'nodata', 'wait'];
export const CLASS_TITLE: Record<NightClass, string> = {
  full: 'повних', local: 'лише на сервері', partial: 'неповних', failed: 'збоїв', nodata: 'немає даних', wait: 'результату ще немає',
};

export const resultText = (result: StageResult, n: number): string => ({
  ok: 'готово',
  warning: 'із зауваженням',
  error: form(n, 'збій', 'збої', 'збоїв'),
  none: 'без результату',
  off: 'результату не очікували',
})[result];

// Знак ночі з відповіді. «-» — сервера ще не було.
const CELL: Record<string, [NightState, NightClass]> = {
  O: ['ok', 'full'],
  W: ['warning', 'full'],
  L: ['local_only', 'local'],
  P: ['partial', 'partial'],
  F: ['failed', 'failed'],
  N: ['nodata', 'nodata'],
  '.': ['pending', 'wait'],
};

// Незнайомий знак — даних немає, а не вчорашній успіх.
const cellOf = (ch: string | undefined): [NightState, NightClass] | undefined => (ch === undefined || ch === '-' ? undefined : CELL[ch] ?? CELL.N);

export const cellsOf = (data: FleetNights, id: string): string => data.servers.find((s) => s.serverId === id)?.cells ?? '';

// Копія: ніч ще триває там, де знак «.». Обслуговування й перевірка стану такого знака не мають, тож до 08:00 їх чекаємо.
export function noneText(data: FleetNights, stage: StageKey, ids: string[]): string {
  const column = data.columns.findIndex((c) => c.from === data.latest);
  const early = (stage === 'maintenance' || stage === 'health') && nightAwaited(data.latest);
  const waiting = early ? ids.length : ids.filter((id) => cellsOf(data, id)[column] === '.').length;
  const rest = ids.length - waiting;
  return [waiting && `${waiting} ще немає результату`, rest && `${rest} немає даних`].filter(Boolean).join(', ');
}

// Чому від сервера цієї ночі нічого не чекали.
export function offText(data: FleetNights, ids: string[]): string {
  const fresh = ids.filter((id) => /^-*$/.test(cellsOf(data, id))).length;
  const idle = ids.length - fresh;
  return [fresh && `${fresh} щойно підключено`, idle && `${idle} робочого часу, міг бути вимкнений`].filter(Boolean).join(', ');
}

export function nightsOfServer(data: FleetNights, id: string): { night: string; state: NightState }[] {
  const cells = cellsOf(data, id);
  return data.columns.flatMap((c, i) => (cellOf(cells[i]) ? [{ night: c.from, state: cellOf(cells[i])![0] }] : []));
}

// Підсумок останньої ночі (найкращий її прогін); null — даних немає.
export function lastCopyNight(data: FleetNights, id: string): 'ok' | 'warning' | 'error' | null {
  const state = nightsOfServer(data, id).filter((n) => n.state !== 'pending').pop()?.state;
  if (state === 'failed' || state === 'partial') return 'error';
  if (state === 'warning' || state === 'local_only') return 'warning';
  return state === 'ok' ? 'ok' : null;
}

export function stageCount(data: FleetNights, stage: StageKey, selected: Set<string>) {
  const count = { ok: 0, warning: 0, error: 0, none: 0, off: 0 } as Record<StageResult, number>;
  for (const result of Object.keys(count) as StageResult[]) {
    count[result] = data.stages[stage].servers[result].filter((id) => selected.has(id)).length;
  }
  return { count, total: count.ok + count.warning + count.error + count.none };
}

// Без відбору — числа відповіді. З відбором рахуємо ті самі знаки лише вибраних
// (для тижня знак — найгірша ніч тижня).
export function columnsFor(data: FleetNights, selected: Set<string> | null) {
  if (!selected) return data.columns;
  const rows = data.servers.filter((s) => selected.has(s.serverId));
  return data.columns.map((column, i) => {
    const counts: NightCounts = { full: 0, local: 0, partial: 0, failed: 0, nodata: 0, wait: 0 };
    let total = 0;
    for (const { cells } of rows) {
      const cell = cellOf(cells[i]);
      if (cell) {
        counts[cell[1]] += 1;
        total += 1;
      }
    }
    return { from: column.from, to: column.to, counts, total };
  });
}

export function matchesPick(s: MonitorServer, pick: Pick, data: FleetNights | undefined): boolean {
  if (pick.kind === 'since') return s.since === pick.value;
  if (!data) return false;
  if (pick.kind === 'tonight') return data.stages[pick.stage].servers[pick.result].includes(s.id);
  const cell = cellOf(cellsOf(data, s.id)[data.columns.findIndex((c) => c.from === pick.date)]);
  if (!cell) return false;
  return pick.cls === 'notfull' ? cell[1] !== 'full' : cell[1] === pick.cls;
}

export function pickLabel(pick: Pick, period: string): string {
  if (pick.kind === 'since') return `з учора: ${{ new: 'нові проблеми', ongoing: 'досі не вирішено', resolved: 'вирішено' }[pick.value]}`;
  if (pick.kind === 'tonight') return `${period}, ${STAGES.find((x) => x[0] === pick.stage)![1].toLocaleLowerCase('uk')}: ${resultText(pick.result, 2)}`;
  return `${nightLabel(pick.date)}: ${pick.cls === 'notfull' ? 'без повної копії' : CLASS_TITLE[pick.cls]}`;
}

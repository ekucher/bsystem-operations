import { plural, stamp } from '../fmt';
import { IconArchive, IconCritical, IconFolder, IconList, IconPulse, IconWarning, IconWrench } from '../icons';
import { detailLabel, formatDetailValue } from '../labels';
import type { MonitorEvent } from '../types';
import { TechDetails } from './Advice';
import { isBadStage, Stages } from './StageList';

const KIND: Record<MonitorEvent['kind'], [typeof IconList, string]> = {
  backup: [IconArchive, 'Копія'], baza: [IconFolder, 'Синхронізація BAZA'], maintenance: [IconWrench, 'Обслуговування'], health: [IconPulse, 'Перевірка стану'], other: [IconList, 'Інше'],
};
const RESULT = { success: 'успішно', warning: 'є зауваження', critical: 'збій', skipped: 'не запускалося' };

function resultOf({ outcome, severity }: MonitorEvent): keyof typeof RESULT {
  if (outcome) return outcome === 'ok' ? 'success' : outcome === 'error' ? 'critical' : outcome;
  return severity === 'SUCCESS' ? 'success' : severity === 'WARNING' ? 'warning' : 'critical';
}
const titleOf = (e: MonitorEvent): string => e.title ?? e.message;

// Однакові події одного сервера поспіль — одним рядком, від новішої. Інший
// результат того самого виду розриває групу. Копії завжди окремо: кожна — своя.
export function groupEvents(events: MonitorEvent[]): MonitorEvent[][] {
  const groups: MonitorEvent[][] = [];
  const latest = new Map<string, MonitorEvent[]>();
  for (const e of events) {
    const key = `${e.serverId}:${e.kind}`;
    const group = latest.get(key);
    if (group && e.kind !== 'backup' && titleOf(group[0]) === titleOf(e) && resultOf(group[0]) === resultOf(e)) {
      group.push(e);
    } else {
      const own = [e];
      latest.set(key, own);
      groups.push(own);
    }
  }
  return groups;
}

// Лише відомі поля з простим значенням: решту даних сервера не показуємо.
const techRows = (e: MonitorEvent): string[] => [
  `Повідомлення сервера: ${e.message}`,
  ...(e.tech ?? []),
  ...Object.entries(e.details).flatMap(([key, value]) => {
    const label = detailLabel(key);
    return label && typeof value !== 'object' ? [`${label}: ${formatDetailValue(key, value)}`] : [];
  }),
];

function EventBody({ event: e }: { event: MonitorEvent }) {
  return (
    <>
      {/* Першу причину вже названо в рядку, причини кроків — у самих кроках. */}
      {e.reasons.length > 1 && !e.stages?.some(isBadStage) && <ul>{e.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      {!!e.stages?.length && <Stages stages={e.stages} />}
      <TechDetails lines={techRows(e)} />
    </>
  );
}

// apart — не групувати: у відборі «з проблемами» не видно успіхів між збоями.
export default function EventList({ events, names, apart }: { events: MonitorEvent[]; apart?: boolean; names?: Map<string, { name: string; hostname: string }> }) {
  return (
    <ul className="events">
      {(apart ? events.map((e) => [e]) : groupEvents(events)).map((group) => {
        const [e] = group;
        const oldest = group[group.length - 1];
        const [Icon, kind] = KIND[e.kind] ?? KIND.other;
        const result = resultOf(e);
        const server = names?.get(e.serverId);
        return (
          // Нова подія стає на початок групи: за найстаршою відкрите лишається відкритим.
          <li key={oldest.id}>
            <details>
              <summary>
                <span className="num muted">{stamp(e.at)}</span>
                <span className={`event-icon ${result}`}>
                  <Icon />
                  {(result === 'warning' || result === 'critical') && <span className="mark-badge">{result === 'warning' ? <IconWarning /> : <IconCritical />}</span>}
                  <span className="visually-hidden">{RESULT[result]}</span>
                </span>
                {names && <span className="event-server">{server?.name ?? 'сервер'}</span>}
                <span className="event-kind">{kind}</span>
                <span className="event-message">
                  {titleOf(e)}
                  {group.length > 1 && <span className="muted"> · {plural(group.length, 'раз', 'рази', 'разів')}, {stamp(oldest.at)} – {stamp(e.at)}</span>}
                </span>
              </summary>
              <div className="event-body">
                {group.length === 1 ? <EventBody event={e} /> : (
                  <ul className="event-runs">
                    {group.map((one) => <li key={one.id}><details><summary className="num">{stamp(one.at)}</summary><EventBody event={one} /></details></li>)}
                  </ul>
                )}
                {names && <a href={`#/server/${e.serverId}`}>Відкрити сервер {server?.hostname}</a>}
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

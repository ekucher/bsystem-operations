import { stamp } from '../fmt';
import { IconArchive, IconCritical, IconFolder, IconList, IconPulse, IconWarning, IconWrench } from '../icons';
import { detailLabel, formatDetailValue, humanMessage, SUMMARIZED_DETAILS } from '../labels';
import type { MonitorEvent, Severity } from '../types';
import StageList from './StageList';

const KIND: Record<MonitorEvent['kind'], [typeof IconList, string]> = {
  backup: [IconArchive, 'Копія'], baza: [IconFolder, 'BAZA'], maintenance: [IconWrench, 'Обслуговування'], health: [IconPulse, 'Стан'], other: [IconList, 'Інше'],
};
const level = (severity: Severity): 'success' | 'warning' | 'critical' => (severity === 'SUCCESS' ? 'success' : severity === 'WARNING' ? 'warning' : 'critical');

// Лише відомі поля з простим значенням; решту агентських даних не показуємо.
const detailRows = (details: Record<string, unknown>): [string, string][] => Object.entries(details).flatMap(([key, value]) => {
  const label = detailLabel(key);
  return label && !SUMMARIZED_DETAILS.includes(key) && typeof value !== 'object' ? [[label, formatDetailValue(key, value)] as [string, string]] : [];
});

export default function EventList({ events, names }: { events: MonitorEvent[]; names?: Map<string, { name: string; hostname: string }> }) {
  return (
    <ul className="events">
      {events.map((e) => {
        const [Icon, kind] = KIND[e.kind] ?? KIND.other;
        const state = level(e.severity);
        const server = names?.get(e.serverId);
        const rows = detailRows(e.details);
        return (
          <li key={e.id}>
            <details>
              <summary>
                <span className="num muted">{stamp(e.at)}</span>
                <span className={`event-icon ${state}`}>
                  <Icon />
                  {state !== 'success' && <span className="mark-badge">{state === 'warning' ? <IconWarning /> : <IconCritical />}</span>}
                  <span className="visually-hidden">{state === 'success' ? 'успішно' : state === 'warning' ? 'попередження' : 'помилка'}</span>
                </span>
                {names && <span className="event-server">{server?.name ?? 'сервер'}</span>}
                <span className="event-kind">{kind}</span>
                <span className="event-message">{humanMessage(e.message)}</span>
              </summary>
              <div className="event-body">
                {e.reasons.length > 0 && <ul>{e.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
                {!!e.stages?.length && <StageList stages={e.stages} />}
                {rows.length > 0 && <ul>{rows.map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul>}
                {!e.reasons.length && !e.stages?.length && !rows.length && <p className="muted">Подробиць немає.</p>}
                {names && <a href={`#/server/${e.serverId}`}>Відкрити сервер {server?.hostname}</a>}
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

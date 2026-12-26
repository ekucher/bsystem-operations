import { useState } from 'react';
import { getNotifications } from '../api';
import { stamp } from '../fmt';
import { IconCritical, IconPending, IconSkipped, IconSuccess, IconWarning } from '../icons';
import { useStore } from '../store';
import type { NotificationItem } from '../types';
import { SILENT_TEXT, useAlerting } from '../useAlerting';
import { useLoad } from '../useLoad';
import { nameOfChannel } from './Channels';
import LoadState from './Load';
import MessengerIcon from './MessengerIcon';

const STATE: Record<NotificationItem['status'], { text: string; cls: string; Icon: typeof IconSuccess }> = {
  pending: { text: 'Очікує', cls: 'wait', Icon: IconPending },
  delivered: { text: 'Доставлено', cls: 'good', Icon: IconSuccess },
  partial: { text: 'Доставлено не всюди', cls: 'warn', Icon: IconWarning },
  failed: { text: 'Не доставлено', cls: 'bad', Icon: IconCritical },
  stored: { text: 'Лише збережено', cls: 'wait', Icon: IconSkipped },
};
const REASON: Record<string, string> = {
  timeout: 'немає відповіді', network: 'немає з’єднання', rate_limited: 'забагато повідомлень', rejected: 'відхилено', bad_response: 'незрозуміла відповідь',
  no_superadmin: 'немає суперадміністратора', over_limit: 'понад ліміт, піде зведенням', channel_off: 'канал вимкнено', stale: 'уже неактуальне', revoked: 'сервер відкликано', expired: 'строк минув',
};
const DELIVERY = { pending: 'очікує', delivered: 'доставлено', failed: 'не доставлено', skipped: 'не надсилалося' };

// Ідентифікатор із «:» без назви — група, якої вже немає.
const target = (d: NotificationItem['deliveries'][number]): string =>
  d.groupName != null ? `Група «${d.groupName}»` : d.channel.includes(':') ? 'Видалена група' : nameOfChannel(d.channel);
function Targets({ item }: { item: NotificationItem }) {
  if (item.deliveries.length === 0) return <span className="muted">канал не задано</span>;
  return (
    <ul className="delivery-targets muted">
      {item.deliveries.map((d) => (
        <li key={d.channel}><MessengerIcon channel={d.channel} /><span>{target(d)}: {DELIVERY[d.status]}{d.reason && ` (${REASON[d.reason] ?? d.reason})`}</span></li>
      ))}
    </ul>
  );
}

const FILTERS = [['all', 'Усі'], ['failed', 'Не доставлено'], ['partial', 'Не всюди'], ['pending', 'Очікують']] as const;

function Deliveries() {
  const [filter, setFilter] = useState<string>('all');
  const [limit, setLimit] = useState(50);
  const query = `limit=${limit}${filter === 'all' ? '' : `&status=${filter}`}`;
  const load = useLoad(() => getNotifications(query), query);
  const list = load.data?.notifications;
  return (
    <>
      <h2>Доставка</h2>
      <p className="muted">Чи дійшли повідомлення про проблеми до месенджерів</p>
      <div className="tabs journal-tabs" role="group" aria-label="Фільтр доставки">
        {FILTERS.map(([key, label]) => <button key={key} type="button" className="tab" aria-pressed={filter === key} onClick={() => { setFilter(key); setLimit(50); }}>{label}</button>)}
      </div>
      <LoadState load={load} />
      {list && (list.length === 0 ? <div className="empty"><p>{filter === 'all' ? 'Повідомлень ще не було.' : 'Таких повідомлень немає.'}</p></div> : (
        <ul className="panel flush deliveries">
          {list.map((d) => {
            const { text, cls, Icon } = STATE[d.status];
            return (
              <li key={d.id}>
                <span className="num muted">{stamp(d.receivedAt)}</span>
                <div>
                  <a href={`#/server/${d.serverId}`}>{d.institutionName ?? `Заклад ${d.institutionCode}`}</a>
                  <span className="muted">{d.hostname} · {d.test && 'перевірне: '}{d.title}</span>
                </div>
                <div className={`delivery-state ${cls}`}>
                  <span><Icon /> {text}</span>
                  <Targets item={d} />
                </div>
              </li>
            );
          })}
        </ul>
      ))}
      {load.data?.nextBefore != null && limit < 200 && <button type="button" className="btn more" onClick={() => setLimit(limit + 50)}>Показати ще</button>}
    </>
  );
}

function Silent() {
  const { silent } = useAlerting();
  return silent ? <p role="status" className="picked"><span>{SILENT_TEXT}</span> <a href="#/settings/alerts">Налаштувати</a></p> : null;
}

export default function AlertsPage() {
  const { admin } = useStore();
  return (
    <section>
      <div className="page-head">
        <h1>Сповіщення</h1>
        {admin && <a className="btn" href="#/settings/alerts">Налаштувати сповіщення</a>}
      </div>
      {admin && <Silent />}
      <Deliveries />
    </section>
  );
}

import { useState } from 'react';
import { getNotifications, listAlertChannels, setAlertChannel, testAlertChannel } from '../api';
import { stamp } from '../fmt';
import { IconBell, IconChat, IconCritical, IconPending, IconSend, IconSkipped, IconSuccess, IconWarning } from '../icons';
import { useStore } from '../store';
import type { AlertChannelName, AlertChannelState, AlertTestResult, DeliveryFailure, NotificationItem } from '../types';
import { useLoad } from '../useLoad';
import LoadState from './Load';

const NAMES: Record<string, string> = { discord: 'Discord', telegram: 'Telegram', slack: 'Slack', teams: 'Microsoft Teams', viber: 'Viber' };
const nameOfChannel = (channel: string): string => {
  const [kind, ...route] = channel.split('-');
  return NAMES[kind] ? `${NAMES[kind]}${route.length ? ` (${route.join('-')})` : ''}` : channel;
};
const CHANNEL_ICON: Record<string, typeof IconBell> = { discord: IconChat, telegram: IconSend };

const REJECTED_HINTS: Partial<Record<AlertChannelName, string>> = {
  telegram: 'Перевірте токен, ідентифікатор чату й чи додано туди бота.',
};

// Для Viber код — це код помилки Viber, а не HTTP.
const VIBER_HINTS: Record<number, string> = {
  2: ' Перевірте токен каналу у .env.',
  10: ' Канал ще не зареєстровано: виконайте команду viber-setup з інструкції.',
};

function failureText(channel: AlertChannelName, reason: DeliveryFailure | undefined, status: number | null | undefined): string {
  switch (reason) {
    case 'timeout':
      return 'Месенджер не відповів за 10 секунд. Перевірте доступ до інтернету на машині монітора.';
    case 'network':
      return 'Не вдалося з’єднатися з месенджером. Перевірте доступ до інтернету на машині монітора.';
    case 'rate_limited':
      return 'Месенджер просить зачекати: забагато повідомлень поспіль.';
    case 'no_superadmin':
      return 'У каналі Viber немає суперадміністратора, від імені якого можна писати. Перевірте учасників каналу.';
    case 'bad_response':
      return 'Месенджер дав незрозумілу відповідь: можливо, тимчасовий збій або проксі на шляху до інтернету.';
    default: {
      const rejected = `Месенджер відхилив повідомлення (код ${status ?? 'невідомий'}).`;
      return channel === 'viber'
        ? `${rejected}${VIBER_HINTS[status ?? -1] ?? ''}`
        : `${rejected} ${REJECTED_HINTS[channel] ?? 'Перевірте адресу вебхука у .env.'}`;
    }
  }
}

function testText(channel: AlertChannelName, result: AlertTestResult): string {
  if (result.delivered) {
    return channel === 'teams' ? 'Teams прийняв запит. Перевірте, чи з’явилося повідомлення в каналі.' : 'Повідомлення надіслано.';
  }
  return `${failureText(channel, result.reason, result.status)}${result.reason === 'rate_limited' ? ' Спробуйте за хвилину.' : ''}`;
}

function DeliveryStatus({ channel, lastSuccessAt, lastFailure }: AlertChannelState) {
  if (lastFailure && (!lastSuccessAt || Date.parse(lastFailure.at) > Date.parse(lastSuccessAt))) {
    return (
      <p className="channel-result error">
        Останнє надсилання не вдалося, {stamp(lastFailure.at)}. {failureText(channel, lastFailure.reason, lastFailure.status)}{' '}
        {lastSuccessAt ? `Останнє успішне: ${stamp(lastSuccessAt)}.` : 'Успішних надсилань після запуску монітора не було.'}
      </p>
    );
  }
  return (
    <p className="channel-result muted">
      {lastSuccessAt ? `Востаннє надіслано: ${stamp(lastSuccessAt)}.` : 'Після запуску монітора ще не надсилалося.'}
      {lastFailure && ` Попередня помилка: ${stamp(lastFailure.at)}.`}
    </p>
  );
}

function Channels() {
  const { offline } = useStore();
  const load = useLoad(async () => (await listAlertChannels()).channels, 'channels');
  const [own, setOwn] = useState<{ base: AlertChannelState[] | null; channels: AlertChannelState[] } | null>(null);
  const [busy, setBusy] = useState<AlertChannelName | null>(null);
  const [notice, setNotice] = useState<{ channel: AlertChannelName; ok: boolean; text: string } | null>(null);
  // Відповідь на власну дію свіжіша за попереднє опитування.
  const channels = own && own.base === load.data ? own.channels : load.data;
  const show = (next: AlertChannelState[]) => setOwn({ base: load.data, channels: next });

  // Поки дія триває, елементи лише aria-disabled: справжній disabled забрав би в них фокус клавіатури.
  const run = (channel: AlertChannelName, action: () => Promise<void>): void => {
    if (busy !== null || offline) return;
    setBusy(channel);
    setNotice(null);
    action()
      .catch(() => setNotice({ channel, ok: false, text: 'Не вдалося виконати дію. Спробуйте ще раз.' }))
      .finally(() => setBusy(null));
  };
  const active = channels?.some((c) => c.configured && c.enabled);

  return (
    <>
      <h2>Канали</h2>
      <p className="muted">Куди повідомляти, що сервер зник зі зв’язку або знову з’явився.</p>
      <LoadState load={load} />
      {channels && !active && <p role="status" className="picked">Жодного каналу не ввімкнено: сповіщення нікуди не надсилаються.</p>}
      {channels && (
        <div className="panel flush">
          <ul className="channels">
            {channels.map((c) => {
              const Icon = CHANNEL_ICON[c.channel] ?? IconBell;
              return (
                <li key={c.channel} role="group" aria-label={NAMES[c.channel]}>
                  <label className="channel-name">
                    <input
                      type="checkbox"
                      checked={c.configured && c.enabled}
                      disabled={!c.configured}
                      aria-disabled={!c.configured || busy !== null || offline}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        run(c.channel, async () => show((await setAlertChannel(c.channel, enabled)).channels));
                      }}
                    />
                    <strong><Icon />{NAMES[c.channel]}</strong>
                  </label>
                  <span className="muted">
                    {!c.configured
                      ? 'Не налаштовано: задайте значення у .env на машині монітора'
                      : c.updatedAt && `Змінено: ${c.updatedBy}, ${stamp(c.updatedAt)}`}
                  </span>
                  {c.configured && (
                    <button
                      type="button"
                      className="btn"
                      aria-disabled={busy !== null || offline}
                      onClick={() =>
                        run(c.channel, async () => {
                          const result = await testAlertChannel(c.channel);
                          setNotice({ channel: c.channel, ok: result.delivered, text: testText(c.channel, result) });
                          show((await listAlertChannels()).channels);
                        })
                      }
                    >
                      Надіслати перевірне
                    </button>
                  )}
                  {c.configured && <DeliveryStatus {...c} />}
                  {notice?.channel === c.channel && (
                    <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'channel-result' : 'channel-result error'}>{notice.text}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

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

const note = (item: NotificationItem): string =>
  item.deliveries.length === 0 ? 'канал не задано' : item.deliveries.map((d) => `${nameOfChannel(d.channel)}: ${DELIVERY[d.status]}${d.reason ? ` (${REASON[d.reason] ?? d.reason})` : ''}`).join(' · ');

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
      <div className="tabs" role="group" aria-label="Фільтр доставки">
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
                  <span className="muted">{note(d)}</span>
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

export default function AlertsPage() {
  const { admin } = useStore();
  return (
    <section>
      <h1>Сповіщення</h1>
      {admin && <Channels />}
      <Deliveries />
    </section>
  );
}

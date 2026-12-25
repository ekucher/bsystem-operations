import { useEffect, useState } from 'react';
import { listAlertChannels, setAlertChannel, testAlertChannel } from '../api';
import { IconChevronLeft } from '../icons';
import { formatTimestamp } from '../time';
import type { AlertChannelName, AlertChannelState, AlertTestResult, DeliveryFailure } from '../types';

const NAMES: Record<AlertChannelName, string> = {
  discord: 'Discord',
  telegram: 'Telegram',
  slack: 'Slack',
  teams: 'Microsoft Teams',
  viber: 'Viber',
};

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
      return 'Месенджер не відповів за 10 секунд. Перевірте доступ до інтернету на машині dashboard.';
    case 'network':
      return 'Не вдалося з’єднатися з месенджером. Перевірте доступ до інтернету на машині dashboard.';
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
    return channel === 'teams'
      ? 'Teams прийняв запит. Перевірте, чи з’явилося повідомлення в каналі.'
      : 'Повідомлення надіслано.';
  }
  return `${failureText(channel, result.reason, result.status)}${result.reason === 'rate_limited' ? ' Спробуйте за хвилину.' : ''}`;
}

function DeliveryStatus({ channel, lastSuccessAt, lastFailure }: AlertChannelState) {
  if (lastFailure && (!lastSuccessAt || Date.parse(lastFailure.at) > Date.parse(lastSuccessAt))) {
    return (
      <p className="channel-result form-error">
        Останнє надсилання не вдалося, {formatTimestamp(lastFailure.at)}.{' '}
        {failureText(channel, lastFailure.reason, lastFailure.status)}{' '}
        {lastSuccessAt
          ? `Останнє успішне: ${formatTimestamp(lastSuccessAt)}.`
          : 'Успішних надсилань після запуску dashboard не було.'}
      </p>
    );
  }
  return (
    <p className="channel-result channel-meta">
      {lastSuccessAt
        ? `Востаннє надіслано: ${formatTimestamp(lastSuccessAt)}.`
        : 'Після запуску dashboard ще не надсилалося.'}
      {lastFailure && ` Попередня помилка: ${formatTimestamp(lastFailure.at)}.`}
    </p>
  );
}

export default function NotificationsPage({ onBack }: { onBack: () => void }) {
  const [channels, setChannels] = useState<AlertChannelState[] | null>(null);
  const [busy, setBusy] = useState<AlertChannelName | null>(null);
  const [notice, setNotice] = useState<{ channel: AlertChannelName; ok: boolean; text: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    listAlertChannels()
      .then((res) => setChannels(res.channels))
      .catch(() => setFailed(true));
  }, []);

  // Поки дія триває, елементи лише aria-disabled: справжній disabled забрав
  // би в них фокус клавіатури.
  const run = (channel: AlertChannelName, action: () => Promise<void>): void => {
    if (busy !== null) {
      return;
    }
    setBusy(channel);
    setNotice(null);
    action()
      .catch(() => setNotice({ channel, ok: false, text: 'Не вдалося виконати дію. Спробуйте ще раз.' }))
      .finally(() => setBusy(null));
  };

  const active = channels?.some((c) => c.configured && c.enabled);

  return (
    <>
      <button type="button" className="back-link" onClick={onBack}>
        <IconChevronLeft /> До списку серверів
      </button>
      <div className="page-head">
        <div>
          <h1>Сповіщення</h1>
          <p className="meta">Куди повідомляти, що сервер зник зі зв’язку або знову з’явився.</p>
        </div>
      </div>
      {failed && (
        <p role="alert" className="form-error">
          Не вдалося завантажити налаштування. Оновіть сторінку.
        </p>
      )}
      {channels && !active && (
        <p role="status" className="form-notice">
          Жодного каналу не ввімкнено: сповіщення нікуди не надсилаються.
        </p>
      )}
      {channels && (
        <div className="card">
          {channels.map((c) => (
            <div key={c.channel} className="channel-row" role="group" aria-label={NAMES[c.channel]}>
              <label className="channel-name">
                <input
                  type="checkbox"
                  checked={c.configured && c.enabled}
                  disabled={!c.configured}
                  aria-disabled={!c.configured || busy !== null}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    run(c.channel, async () => setChannels((await setAlertChannel(c.channel, enabled)).channels));
                  }}
                />
                {NAMES[c.channel]}
              </label>
              <span className="channel-meta">
                {!c.configured
                  ? 'Не налаштовано: задайте значення у .env на машині dashboard'
                  : c.updatedAt && `Змінено: ${c.updatedBy}, ${formatTimestamp(c.updatedAt)}`}
              </span>
              {c.configured && (
                <button
                  type="button"
                  className="btn"
                  aria-disabled={busy !== null}
                  onClick={() =>
                    run(c.channel, async () => {
                      const result = await testAlertChannel(c.channel);
                      setNotice({ channel: c.channel, ok: result.delivered, text: testText(c.channel, result) });
                      await listAlertChannels().then((res) => setChannels(res.channels), () => setFailed(true));
                    })
                  }
                >
                  Надіслати перевірне
                </button>
              )}
              {c.configured && <DeliveryStatus {...c} />}
              {notice?.channel === c.channel && (
                <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'channel-result' : 'channel-result form-error'}>
                  {notice.text}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

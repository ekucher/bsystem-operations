import { useEffect, useState } from 'react';
import { listAlertChannels, setAlertChannel, testAlertChannel } from '../api';
import { IconChevronLeft } from '../icons';
import { formatTimestamp } from '../time';
import type { AlertChannelName, AlertChannelState, AlertTestResult } from '../types';

const NAMES: Record<AlertChannelName, string> = {
  discord: 'Discord',
  telegram: 'Telegram',
  slack: 'Slack',
  teams: 'Microsoft Teams',
  viber: 'Viber',
};

const REJECTED_HINTS: Partial<Record<AlertChannelName, string>> = {
  telegram: 'Перевірте токен, ідентифікатор чату й чи додано туди бота.',
  viber: 'Перевірте токен каналу у .env.',
};

function testText(channel: AlertChannelName, result: AlertTestResult): string {
  if (result.delivered) {
    return channel === 'teams'
      ? 'Teams прийняв запит. Перевірте, чи з’явилося повідомлення в каналі.'
      : 'Повідомлення надіслано.';
  }
  switch (result.reason) {
    case 'timeout':
      return 'Месенджер не відповів за 10 секунд. Перевірте доступ до інтернету на машині dashboard.';
    case 'network':
      return 'Не вдалося з’єднатися з месенджером. Перевірте доступ до інтернету на машині dashboard.';
    case 'rate_limited':
      return 'Месенджер просить зачекати. Спробуйте за хвилину.';
    default:
      if (channel === 'viber' && result.status === 10) {
        return 'Канал Viber ще не зареєстровано (код 10). Виконайте команду viber-setup з інструкції.';
      }
      return `Месенджер відхилив повідомлення (код ${result.status ?? 'невідомий'}). ${REJECTED_HINTS[channel] ?? 'Перевірте адресу вебхука у .env.'}`;
  }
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

  const run = (channel: AlertChannelName, action: () => Promise<void>): void => {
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
                  disabled={!c.configured || busy !== null}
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
                  disabled={busy !== null}
                  onClick={() =>
                    run(c.channel, async () => {
                      const result = await testAlertChannel(c.channel);
                      setNotice({ channel: c.channel, ok: result.delivered, text: testText(c.channel, result) });
                    })
                  }
                >
                  Надіслати перевірне
                </button>
              )}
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

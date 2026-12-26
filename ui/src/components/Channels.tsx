import { useState } from 'react';
import { setAlertChannel, testAlertChannel, listAlertChannels } from '../api';
import { stamp } from '../fmt';
import { IconBell, IconChat, IconSend } from '../icons';
import { useStore } from '../store';
import type { AlertChannelName, AlertChannelState, AlertTestResult, DeliveryFailure } from '../types';
import type { Alerting } from '../useAlerting';
import LoadState from './Load';

export const NAMES: Record<string, string> = { discord: 'Discord', telegram: 'Telegram', slack: 'Slack', teams: 'Microsoft Teams', viber: 'Viber' };
export const nameOfChannel = (channel: string): string => {
  const [kind, ...route] = channel.split('-');
  return NAMES[kind] ? `${NAMES[kind]}${route.length ? ` (${route.join('-')})` : ''}` : channel;
};
const CHANNEL_ICON: Record<string, typeof IconBell> = { discord: IconChat, telegram: IconSend };
export const channelIcon = (channel: string): typeof IconBell => CHANNEL_ICON[channel] ?? IconBell;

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

export function testText(channel: AlertChannelName, result: AlertTestResult): string {
  if (result.delivered) {
    return channel === 'teams' ? 'Teams прийняв запит. Перевірте, чи з’явилося повідомлення в каналі.' : 'Повідомлення надіслано.';
  }
  return `${failureText(channel, result.reason, result.status)}${result.reason === 'rate_limited' ? ' Спробуйте за хвилину.' : ''}`;
}

export function DeliveryStatus({ channel, lastSuccessAt, lastFailure, never = 'Після запуску монітора ще не надсилалося.' }:
  Pick<AlertChannelState, 'channel' | 'lastSuccessAt' | 'lastFailure'> & { never?: string }) {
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
      {lastSuccessAt ? `Востаннє надіслано: ${stamp(lastSuccessAt)}.` : never}
      {lastFailure && ` Попередня помилка: ${stamp(lastFailure.at)}.`}
    </p>
  );
}

export default function Channels({ state, onChanged }: { state: Alerting['channels']; onChanged: () => void }) {
  const { offline } = useStore();
  const { load, data: channels, set } = state;
  const [busy, setBusy] = useState<AlertChannelName | null>(null);
  const [notice, setNotice] = useState<{ channel: AlertChannelName; ok: boolean; text: string } | null>(null);

  // Поки дія триває, елементи лише aria-disabled: справжній disabled забрав би в них фокус клавіатури.
  const run = (channel: AlertChannelName, action: () => Promise<void>): void => {
    if (busy !== null || offline) return;
    setBusy(channel);
    setNotice(null);
    action()
      .catch(() => setNotice({ channel, ok: false, text: 'Не вдалося виконати дію. Спробуйте ще раз.' }))
      .finally(() => setBusy(null));
  };

  return (
    <>
      <div className="settings-head"><h2>Загальні канали</h2></div>
      <p className="muted">Сюди йдуть повідомлення серверів про збої, а також про те, що сервер зник зі зв’язку або знову з’явився. Групи колег налаштовуються окремо.</p>
      <LoadState load={load} />
      {channels && (
        <div className="panel flush">
          <ul className="channels">
            {channels.map((c) => {
              const Icon = channelIcon(c.channel);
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
                        run(c.channel, async () => {
                          set((await setAlertChannel(c.channel, enabled)).channels);
                          onChanged();
                        });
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
                          set((await listAlertChannels()).channels);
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

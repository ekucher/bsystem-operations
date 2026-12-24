// Доставка сповіщень у месенджери. Адреси вебхуків і токен бота живуть
// лише в .env і не потрапляють ні в базу, ні у відповіді API, ні в
// журнал: помилки назовні йдуть тільки як AlertDeliveryError без адреси
// (у Telegram токен є частиною URL).

export const ALERT_CHANNELS = ['discord', 'telegram', 'slack', 'teams'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

export interface AlertTargets {
  discord?: { url: string };
  telegram?: { botToken: string; chatId: string };
  slack?: { url: string };
  teams?: { url: string };
}

export type DeliveryFailure = 'timeout' | 'network' | 'rate_limited' | 'rejected';

export class AlertDeliveryError extends Error {
  constructor(
    public readonly channel: AlertChannel,
    public readonly reason: DeliveryFailure,
    public readonly status?: number,
  ) {
    super(`${channel}: ${reason}${status === undefined ? '' : ` (HTTP ${status})`}`);
    this.name = 'AlertDeliveryError';
  }
}

export function isAlertChannel(value: string): value is AlertChannel {
  return (ALERT_CHANNELS as readonly string[]).includes(value);
}

export function configuredChannels(targets: AlertTargets): AlertChannel[] {
  return ALERT_CHANNELS.filter((channel) => targets[channel] !== undefined);
}

const REQUEST_TIMEOUT_MS = 10_000;
// Довше за це на прохання месенджера не чекаємо: повторить наступний тик.
const MAX_RATE_LIMIT_WAIT_MS = 10_000;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;

// Довше повідомлення Discord (2000) і Telegram (4096) відхиляють, і воно
// повторювалося б щотику, ніколи не дійшовши.
const MAX_LENGTH: Record<AlertChannel, number> = { discord: 2000, telegram: 4096, slack: 4000, teams: 4000 };

function truncate(text: string, max: number): string {
  // Не розрізати сурогатну пару навпіл.
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

// Назва сервера приходить від агента, тож у жодному месенджері вона не
// мусить когось згадати чи стати розміткою.
function buildRequest(channel: AlertChannel, targets: AlertTargets, message: string): { url: string; body: unknown } {
  const text = truncate(message, MAX_LENGTH[channel]);
  switch (channel) {
    case 'discord':
      return { url: targets.discord!.url, body: { content: text, allowed_mentions: { parse: [] } } };
    case 'telegram':
      return {
        url: `https://api.telegram.org/bot${targets.telegram!.botToken}/sendMessage`,
        // Без parse_mode: текст іде як є.
        body: { chat_id: targets.telegram!.chatId, text, link_preview_options: { is_disabled: true } },
      };
    case 'slack':
      return {
        url: targets.slack!.url,
        body: { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), mrkdwn: false },
      };
    case 'teams':
      // Формат, який приймає Teams Workflows («When a Teams webhook request is received»).
      return {
        url: targets.teams!.url,
        body: {
          type: 'message',
          attachments: [
            {
              contentType: 'application/vnd.microsoft.card.adaptive',
              contentUrl: null,
              content: {
                $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
                type: 'AdaptiveCard',
                version: '1.4',
                body: [{ type: 'TextBlock', text, wrap: true }],
              },
            },
          ],
        },
      };
  }
}

async function post(channel: AlertChannel, url: string, body: unknown): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    // Початкову помилку не передаємо далі: у ній може бути адреса.
    throw new AlertDeliveryError(channel, controller.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timeout);
  }
}

// Пауза в секундах: заголовок Retry-After, інакше тіло — `retry_after` у
// Discord, `parameters.retry_after` у Telegram.
async function readRetryAfterMs(res: Response): Promise<number> {
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const header = res.headers.get('retry-after');
  if (header !== null && header.trim() !== '' && valid(Number(header))) {
    return Number(header) * 1000;
  }
  try {
    const body = (await res.json()) as { retry_after?: unknown; parameters?: { retry_after?: unknown } } | null;
    const seconds = body?.retry_after ?? body?.parameters?.retry_after;
    if (valid(seconds)) {
      return seconds * 1000;
    }
  } catch {
    // Тіла немає або це не JSON.
  }
  return DEFAULT_RATE_LIMIT_WAIT_MS;
}

export async function sendAlert(channel: AlertChannel, targets: AlertTargets, message: string): Promise<void> {
  const { url, body } = buildRequest(channel, targets, message);
  let res = await post(channel, url, body);
  if (res.status === 429) {
    // Рівно одна повторна спроба; далі — наступний тик монітора.
    const waitMs = Math.min(await readRetryAfterMs(res), MAX_RATE_LIMIT_WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    res = await post(channel, url, body);
  }
  if (!res.ok) {
    throw new AlertDeliveryError(channel, res.status === 429 ? 'rate_limited' : 'rejected', res.status);
  }
}

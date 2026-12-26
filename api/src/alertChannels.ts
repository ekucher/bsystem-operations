// Доставка сповіщень у месенджери. Адреси вебхуків і токен бота живуть
// лише в .env і не потрапляють ні в базу, ні у відповіді API, ні в
// журнал: помилки назовні йдуть тільки як AlertDeliveryError без адреси
// (у Telegram токен є частиною URL).

export const ALERT_CHANNELS = ['discord', 'telegram', 'slack', 'teams', 'viber'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

// Канал звичайних повідомлень (general) окремо від тривог (alerts).
export const GENERAL_CHANNELS = ['discord-general', 'slack-general'] as const;
export const DESTINATIONS = [...ALERT_CHANNELS, ...GENERAL_CHANNELS] as const;
export type StaticDestination = (typeof DESTINATIONS)[number];

// Адресати груп колег (alertGroups.ts): '<месенджер>:<uuid>'.
export const WEBHOOK_MESSENGERS = ['discord', 'slack', 'teams'] as const;
// Канали, які для груп задають у .env під назвою: вебхук або токен Viber.
export const NAMED_MESSENGERS = [...WEBHOOK_MESSENGERS, 'viber'] as const;
export const GROUP_MESSENGERS = ['telegram', ...NAMED_MESSENGERS] as const;
export type GroupMessenger = (typeof GROUP_MESSENGERS)[number];
export type GroupDestination = `${GroupMessenger}:${string}`;
export type Destination = StaticDestination | GroupDestination;
export type GroupTarget = { url: string } | { botToken: string; chatId: string } | { authToken: string };

export interface AlertTargets {
  discord?: { url: string };
  telegram?: { botToken: string; chatId: string };
  slack?: { url: string };
  teams?: { url: string };
  viber?: { authToken: string };
  'discord-general'?: { url: string };
  'slack-general'?: { url: string };
  [group: GroupDestination]: GroupTarget | undefined;
}

// Месенджер визначає формат тіла, розмітку й межу довжини.
export function messengerOf(channel: Destination): AlertChannel {
  return channel.replace(/(?:-general|:.*)$/, '') as AlertChannel;
}

export function isGroupDestination(channel: Destination): channel is GroupDestination {
  return channel.includes(':');
}

// no_superadmin і bad_response дає лише Viber: у каналі нема від чийого
// імені писати; відповідь не схожа на відповідь Viber (проксі, збій).
export type DeliveryFailure = 'timeout' | 'network' | 'rate_limited' | 'rejected' | 'no_superadmin' | 'bad_response';

export class AlertDeliveryError extends Error {
  constructor(
    public readonly channel: Destination,
    public readonly reason: DeliveryFailure,
    // HTTP-код, а для Viber — код помилки з тіла відповіді.
    public readonly status?: number,
    // Скільки месенджер просив чекати (лише rate_limited і лише якщо сказав).
    public readonly retryAfterMs?: number,
    // Не прийнято саму адресу, а не це повідомлення: решта теж не дійде.
    public readonly wrongAddress = false,
  ) {
    super(`${channel}: ${reason}${status === undefined ? '' : ` (${messengerOf(channel) === 'viber' ? 'code' : 'HTTP'} ${status})`}`);
    this.name = 'AlertDeliveryError';
  }
}

export function isDestination(value: string): value is StaticDestination {
  return (DESTINATIONS as readonly string[]).includes(value);
}

export function configuredChannels(targets: AlertTargets): AlertChannel[] {
  return ALERT_CHANNELS.filter((channel) => targets[channel] !== undefined);
}

const REQUEST_TIMEOUT_MS = 10_000;
// Довше за це в межах однієї відправки не чекаємо: повторить наступний тик.
const MAX_RATE_LIMIT_WAIT_MS = 10_000;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;

// Довше повідомлення Discord (2000) і Telegram (4096) відхиляють, і воно
// повторювалося б щотику, ніколи не дійшовши.
export const MAX_LENGTH: Record<AlertChannel, number> = { discord: 2000, telegram: 4096, slack: 4000, teams: 4000, viber: 7000 };

export function truncate(text: string, max: number): string {
  // Не розрізати сурогатну пару навпіл.
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

// Розмітка Discord і Teams. Slack екранує buildRequest, Telegram і Viber
// показують текст як є.
const MARKUP = /[\\*_~`|>#[\]()<:]/g;

// Слова рядка: шлях X:\… чи \\сервер\… (зокрема з пробілами в каталогах) або
// будь-що між роздільниками.
const SEPARATORS = String.raw`\s;,|<>"'\x60()«»[\]`;
const WORDS = new RegExp(
  String.raw`((?:[A-Za-z]:\\|\\\\)[^${SEPARATORS}]*(?: [^${SEPARATORS}\\/]+\\[^${SEPARATORS}]*)*)|[^${SEPARATORS}]+`,
  'g',
);
// Лише розширення, яких немає серед доменних зон (на відміну від .zip і .md).
const FILE_TYPES = 'ps1|log|config|json|exe';
const FILE_NAME = new RegExp(String.raw`^(?!www\.)[\p{L}\p{N}_.\\-]+\.(?:${FILE_TYPES})[.:!?]*$`, 'iu');
const DOMAIN_DOT = new RegExp(String.raw`\.(?!(?:${FILE_TYPES})[.:!?]*$)(?=\p{L}{2})`, 'giu');
const URL_DOT = /\.(?=\p{L}{2})/gu;

// Невидимий пробіл не дає месенджеру зробити посилання навіть із голого
// домену. Справжні шляхи й назви файлів лишаються дослівними: їх копіюють.
function breakLinks(line: string): string {
  return line.replace(WORDS, (word: string, filePath: string | undefined) => {
    if ((filePath !== undefined && !word.includes('/')) || FILE_NAME.test(word)) {
      return word;
    }
    const dot = word.includes('//') || /^www\./i.test(word) ? URL_DOT : DOMAIN_DOT;
    return word.replace(/:(?=\/\/)/g, ':\u200B').replace(dot, '.\u200B');
  });
}

// Рядок чужого тексту (зокрема назва сервера), знешкоджений для месенджера: не
// згадує, не стає розміткою чи посиланням.
export function plainLine(line: string, messenger: AlertChannel): string {
  const safe = breakLinks(line).replace(/@/g, '@\u200B');
  return messenger === 'discord' || messenger === 'teams'
    ? safe.replace(MARKUP, '\\$&').replace(/^(\s*)-/, '$1\\-')
    : safe;
}

type HttpChannel = Exclude<AlertChannel, 'viber'>;

function buildRequest(channel: Destination, targets: AlertTargets, text: string): { url: string; body: unknown } {
  switch (messengerOf(channel) as HttpChannel) {
    case 'discord':
      return { url: (targets[channel] as { url: string }).url, body: { content: text, allowed_mentions: { parse: [] } } };
    case 'telegram': {
      const { botToken, chatId } = targets[channel] as { botToken: string; chatId: string };
      return {
        url: `https://api.telegram.org/bot${botToken}/sendMessage`,
        // Без parse_mode: текст іде як є.
        body: { chat_id: chatId, text, link_preview_options: { is_disabled: true } },
      };
    }
    case 'slack':
      return {
        url: (targets[channel] as { url: string }).url,
        body: { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), mrkdwn: false },
      };
    case 'teams':
      // Формат, який приймає Teams Workflows («When a Teams webhook request is received»).
      return {
        url: (targets[channel] as { url: string }).url,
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
                // Переносу рядка всередині TextBlock Teams не показує, тож
                // кожен рядок — окремий блок; перший жирний.
                body: text.split('\n').map((line, index) => ({
                  type: 'TextBlock',
                  text: line,
                  wrap: true,
                  ...(index === 0 && { weight: 'Bolder' }),
                })),
              },
            },
          ],
        },
      };
  }
}

interface Reply {
  ok: boolean;
  status: number;
  retryAfter: string | null;
  text: string;
}

async function post(channel: Destination, url: string, body: unknown): Promise<Reply> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      // Жоден месенджер не переспрямовує, а перехід перетворив би POST на
      // GET і видав би чужу сторінку з кодом 200 за доставку. 'manual', а
      // не 'error': оператор побачить код 3xx, а не «немає зв'язку».
      redirect: 'manual',
    });
    // Тіло теж читаємо в межах того самого часу.
    return { ok: res.ok, status: res.status, retryAfter: res.headers.get('retry-after'), text: await res.text() };
  } catch {
    // Початкову помилку не передаємо далі: у ній може бути адреса.
    throw new AlertDeliveryError(channel, controller.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timeout);
  }
}

// Пауза в секундах: заголовок Retry-After, інакше тіло — `retry_after` у
// Discord, `parameters.retry_after` у Telegram. undefined — месенджер не сказав.
function readRetryAfterMs(res: Reply): number | undefined {
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const header = res.retryAfter;
  if (header !== null && header.trim() !== '' && valid(Number(header))) {
    return Number(header) * 1000;
  }
  const date = Date.parse(header ?? '');
  if (!Number.isNaN(date)) {
    return Math.max(0, date - Date.now());
  }
  try {
    const body = JSON.parse(res.text) as { retry_after?: unknown; parameters?: { retry_after?: unknown } } | null;
    const seconds = body?.retry_after ?? body?.parameters?.retry_after;
    if (valid(seconds)) {
      return seconds * 1000;
    }
  } catch {
    // Тіла немає або це не JSON.
  }
  return undefined;
}

// Telegram відповідає 400 і на негодящий чат, і на негодящий текст; розрізняє їх
// лише опис.
const NO_SUCH_CHAT = /chat not found|chat_id is empty|peer_id_invalid|upgraded to a supergroup|not enough rights|write_forbidden|bot is not a member/i;

function isWrongAddress(res: Reply): boolean {
  return [401, 403, 404, 410].includes(res.status) || (res.status === 400 && NO_SUCH_CHAT.test(res.text));
}

const VIBER_TOO_MANY_REQUESTS = 12;
// Хибний токен; канал заблоковано, не знайдено, призупинено; не зареєстровано
// командою viber-setup.
const VIBER_WRONG_CHANNEL = [2, 7, 8, 9, 10];

// Viber Channels Post API: результат — у полі status тіла, 0 = успіх.
export async function callViber(
  method: 'set_webhook' | 'get_account_info' | 'post',
  authToken: string,
  params: object = {},
  channel: Destination = 'viber',
): Promise<Record<string, unknown>> {
  const res = await post(channel, `https://chatapi.viber.com/pa/${method}`, { auth_token: authToken, ...params });
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(res.text) as Record<string, unknown> | null;
  } catch {
    // Не JSON — нижче це відмова.
  }
  if (!res.ok || typeof body?.status !== 'number') {
    throw new AlertDeliveryError(channel, 'bad_response');
  }
  if (body.status !== 0) {
    throw new AlertDeliveryError(
      channel,
      body.status === VIBER_TOO_MANY_REQUESTS ? 'rate_limited' : 'rejected',
      body.status,
      undefined,
      VIBER_WRONG_CHANNEL.includes(body.status),
    );
  }
  return body;
}

async function sendViber(channel: Destination, authToken: string, text: string): Promise<void> {
  // Писати в канал API дозволяє лише від імені суперадміністратора.
  const { members } = await callViber('get_account_info', authToken, {}, channel);
  const sender = (Array.isArray(members) ? (members as Array<{ id?: unknown; role?: unknown } | null>) : []).find(
    (member) => member?.role === 'superadmin' && typeof member.id === 'string',
  );
  if (!sender) {
    throw new AlertDeliveryError(channel, 'no_superadmin');
  }
  await callViber('post', authToken, { from: sender.id, type: 'text', text }, channel);
}

export async function sendAlert(
  channel: Destination,
  targets: AlertTargets,
  message: string,
  // false — на 429 одразу відмова з retryAfterMs: паузу веде черга.
  retryRateLimited = true,
): Promise<void> {
  const text = truncate(message, MAX_LENGTH[messengerOf(channel)]);
  if (messengerOf(channel) === 'viber') {
    await sendViber(channel, (targets[channel] as { authToken: string }).authToken, text);
    return;
  }
  const { url, body } = buildRequest(channel, targets, text);
  let res = await post(channel, url, body);
  if (res.status === 429 && retryRateLimited) {
    const waitMs = readRetryAfterMs(res) ?? DEFAULT_RATE_LIMIT_WAIT_MS;
    if (waitMs <= MAX_RATE_LIMIT_WAIT_MS) {
      // Рівно одна повторна спроба; далі — наступний тик монітора.
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      res = await post(channel, url, body);
    }
  }
  if (res.status === 429) {
    throw new AlertDeliveryError(channel, 'rate_limited', 429, readRetryAfterMs(res));
  }
  if (!res.ok) {
    throw new AlertDeliveryError(channel, 'rejected', res.status, undefined, isWrongAddress(res));
  }
}

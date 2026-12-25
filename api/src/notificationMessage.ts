import { MAX_LENGTH, messengerOf, plainLine, truncate, type AlertChannel, type Destination } from './alertChannels.js';
import { kyivTime } from './kyivTime.js';
import { cleanLine } from './notificationText.js';
import type { Severity } from './schemas.js';

// Від кого повідомлення: завжди з реєстру дашборда, а не з тексту закладу.
export interface Sender {
  institution_name: string | null;
  institution_code: string;
  hostname: string;
}

export interface Message extends Sender {
  severity: Severity;
  title: string;
  text: string;
  test: number;
  occurred_at: string;
}

export type DigestItem = Pick<Message, 'severity' | 'title'>;

const LATE_AFTER_MS = 15 * 60_000;
const ICONS: Record<Severity, string> = { SUCCESS: '✅', WARNING: '⚠️', ERROR: '❌', CRITICAL: '🚨' };
const MAX_INSTITUTION = 60;
const MAX_HOSTNAME = 63;

// «Заклад · сервер», знешкоджене для месенджера.
export function senderPlace(sender: Sender, messenger: AlertChannel): string {
  const institution = truncate(cleanLine(sender.institution_name ?? sender.institution_code), MAX_INSTITUTION);
  return plainLine(`${institution} · ${truncate(cleanLine(sender.hostname), MAX_HOSTNAME)}`, messenger);
}

function headline(icon: string, sender: Sender, event: string, messenger: AlertChannel): string {
  const line = `${icon} ${senderPlace(sender, messenger)}: ${plainLine(event, messenger)}`;
  return messenger === 'discord' ? `**${line}**` : line;
}

// Рядок тіла. Риска відрізняє текст закладу від заголовка, який пише сам
// dashboard: підробити в тілі «заголовок» іншого закладу не вийде.
function bodyLine(raw: string, messenger: AlertChannel): string {
  return `│ ${plainLine(raw, messenger)}`.trimEnd();
}

// Межа (щонайменше 4) стосується вже знешкодженого рядка: екранування його
// подовжує.
function clip(raw: string, max: number, messenger: AlertChannel): string {
  let kept = raw;
  let line = bodyLine(raw, messenger);
  while (line.length > max) {
    const excess = Math.max(1, Math.ceil((line.length - max) / 2));
    // Не розрізати сурогатну пару навпіл.
    kept = kept.slice(0, Math.max(0, kept.length - excess)).replace(/[\uD800-\uDBFF]$/, '');
    line = `${bodyLine(kept, messenger)}…`;
  }
  return line;
}

// Перший рядок (дія) і «Журнал: …» лишаються завжди; решта — скільки
// вміститься.
function fitBody(text: string, max: number, messenger: AlertChannel): string {
  const lines = text.split('\n');
  const full = lines.map((line) => bodyLine(line, messenger)).join('\n');
  if (full.length <= max) {
    return full;
  }
  const journalAt = lines.map((line) => line.includes('Журнал:')).lastIndexOf(true);
  const tail = journalAt > 0 ? `\n${clip(lines[journalAt], Math.floor(max / 2), messenger)}` : '';
  let body = clip(lines[0], max - tail.length, messenger);
  for (const line of lines.slice(1, journalAt > 0 ? journalAt : undefined)) {
    const room = max - tail.length - body.length - 1;
    const next = bodyLine(line, messenger);
    // 4 — місце для «│ …» окремим рядком, якщо не вміститься наступний.
    if (next.length > room - 4) {
      return `${body}${room < 4 ? '' : `\n${next.length > room ? clip(line, room, messenger) : '│ …'}`}${tail}`;
    }
    body += `\n${next}`;
  }
  return body + tail;
}

export function formatNotification(message: Message, channel: Destination, now: Date): string {
  const messenger = messengerOf(channel);
  const head = headline(message.test === 1 ? '🔔' : ICONS[message.severity], message, message.title, messenger);
  const late =
    now.getTime() - Date.parse(message.occurred_at) > LATE_AFTER_MS
      ? `\nСталося ${kyivTime(message.occurred_at)}; надіслано із затримкою.`
      : '';
  return `${head}\n${fitBody(message.text, MAX_LENGTH[messenger] - head.length - late.length - 1, messenger)}${late}`;
}

const SEVERITY_LABELS: Array<[Severity, string]> = [
  ['CRITICAL', 'критичних'],
  ['ERROR', 'помилок'],
  ['WARNING', 'попереджень'],
  ['SUCCESS', 'успішних'],
];

function notificationsWord(count: number): string {
  const form = new Intl.PluralRules('uk').select(count);
  return form === 'one' || form === 'few' ? 'повідомлення' : 'повідомлень';
}

// Стільки CRITICAL зведення називає поіменно.
const DIGEST_CRITICAL_TITLES = 5;
const DIGEST_TITLE_LENGTH = 100;

export function formatDigest(sender: Sender, items: DigestItem[], channel: Destination): string {
  const messenger = messengerOf(channel);
  const count = items.length;
  const parts = SEVERITY_LABELS.map(
    ([severity, label]) => [severity, label, items.filter((item) => item.severity === severity).length] as const,
  ).filter(([, , n]) => n > 0);
  const critical = items.filter(({ severity }) => severity === 'CRITICAL');
  const unnamed = critical.length - DIGEST_CRITICAL_TITLES;
  return [
    headline(ICONS[parts[0][0]], sender, `ще ${count} ${notificationsWord(count)} у дашборді`, messenger),
    'Сервер надсилає забагато повідомлень, тож решту зібрано тут.',
    ...critical
      .slice(0, DIGEST_CRITICAL_TITLES)
      .map(({ title }) => bodyLine(`${ICONS.CRITICAL} ${truncate(title, DIGEST_TITLE_LENGTH)}`, messenger)),
    ...(unnamed > 0 ? [`Не названо критичних: ${unnamed}`] : []),
    `Серед них — ${parts.map(([, label, n]) => `${label}: ${n}`).join(' · ')}`,
  ].join('\n');
}

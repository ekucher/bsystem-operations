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

const LATE_AFTER_MS = 15 * 60_000;
const ICONS: Record<Severity, string> = { SUCCESS: '✅', WARNING: '⚠️', ERROR: '❌', CRITICAL: '🚨' };
const MAX_INSTITUTION = 60;
const MAX_HOSTNAME = 63;

function headline(icon: string, sender: Sender, event: string, messenger: AlertChannel): string {
  const institution = truncate(cleanLine(sender.institution_name ?? sender.institution_code), MAX_INSTITUTION);
  const hostname = truncate(cleanLine(sender.hostname), MAX_HOSTNAME);
  const line = plainLine(`${institution} · ${hostname}: ${event}`, messenger);
  return messenger === 'discord' ? `**${icon} ${line}**` : `${icon} ${line}`;
}

// Межа (щонайменше 1) стосується вже знешкодженого рядка: екранування його
// подовжує.
function clip(raw: string, max: number, messenger: AlertChannel): string {
  let kept = raw;
  let line = plainLine(raw, messenger);
  while (line.length > max) {
    const excess = Math.max(1, Math.ceil((line.length - max) / 2));
    // Не розрізати сурогатну пару навпіл.
    kept = kept.slice(0, Math.max(0, kept.length - excess)).replace(/[\uD800-\uDBFF]$/, '');
    line = `${plainLine(kept, messenger)}…`;
  }
  return line;
}

// Перший рядок (дія) і «Журнал: …» лишаються завжди; решта — скільки
// вміститься.
function fitBody(text: string, max: number, messenger: AlertChannel): string {
  const lines = text.split('\n');
  const full = lines.map((line) => plainLine(line, messenger)).join('\n');
  if (full.length <= max) {
    return full;
  }
  const journalAt = lines.map((line) => line.includes('Журнал:')).lastIndexOf(true);
  const tail = journalAt > 0 ? `\n${clip(lines[journalAt], Math.floor(max / 2), messenger)}` : '';
  let body = clip(lines[0], max - tail.length, messenger);
  for (const line of lines.slice(1, journalAt > 0 ? journalAt : undefined)) {
    const room = max - tail.length - body.length - 1;
    const next = plainLine(line, messenger);
    // 2 — місце для «…» окремим рядком, якщо не вміститься наступний.
    if (next.length > room - 2) {
      return `${body}${room < 1 ? '' : `\n${next.length > room ? clip(line, room, messenger) : '…'}`}${tail}`;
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

export function formatDigest(sender: Sender, severities: Severity[], channel: Destination): string {
  const messenger = messengerOf(channel);
  const count = severities.length;
  const worst = SEVERITY_LABELS.find(([severity]) => severities.includes(severity))?.[0] ?? 'WARNING';
  const parts = SEVERITY_LABELS.map(([severity, label]) => [severities.filter((s) => s === severity).length, label] as const)
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${label}: ${n}`);
  return [
    headline(ICONS[worst], sender, `ще ${count} ${notificationsWord(count)} у дашборді`, messenger),
    'Сервер надсилає забагато повідомлень, тож решту зібрано тут.',
    `Серед них — ${parts.join(' · ')}`,
  ].join('\n');
}

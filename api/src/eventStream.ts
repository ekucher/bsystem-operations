import type { EventPayload, Severity } from './schemas.js';

// BRAVO-Toolkit надсилає під category='backup' три різні речі: підсумок
// прогону архівації, підсумок синхронізації BAZA (окреме завдання, кожні
// 4 години) і проміжні сповіщення. Якщо брати просто «останню подію
// backup», успішна синхронізація за кілька годин ховає провалений нічний
// бекап. Тому кожна подія отримує потік (stream), і «останній стан»
// рахується в межах потоку, а не категорії.
// other — категорія, якої ця версія не знає.
export const EVENT_STREAMS = ['backup', 'baza_sync', 'backup_notice', 'maintenance', 'health', 'heartbeat', 'other'] as const;
export type EventStream = (typeof EVENT_STREAMS)[number];

type LoosePayload = Pick<EventPayload, 'component' | 'details'> | null | undefined;

export function classifyEvent(
  category: string,
  severity: Severity,
  payload: LoosePayload,
): EventStream {
  if (category === 'maintenance' || category === 'health' || category === 'heartbeat') {
    return category;
  }
  if (category !== 'backup') {
    return 'other';
  }
  const details = payload?.details ?? {};
  if (details.syncBaza === true) {
    return 'baza_sync';
  }
  // «Прогін завершився без зведення generation» без помилки: код 20
  // (зайнято іншим екземпляром) або пропущена синхронізація BAZA. Це не
  // результат бекапу. Рання зупинка з ERROR/CRITICAL — навпаки, збій.
  if (details.earlyTermination === true && (severity === 'SUCCESS' || severity === 'WARNING')) {
    return 'backup_notice';
  }
  // Проміжні сповіщення про окремий компонент (наприклад, несумісні для
  // SFTP імена у BAZA_APP): підсумок прогону завжди має component=Archive.
  if (payload?.component && payload.component !== 'Archive') {
    return 'backup_notice';
  }
  return 'backup';
}

// Успішний бекап = прогін архівації, що опублікував усі увімкнені
// компоненти (status=COMPLETE) і завершився кодом 0 або 10.
export function isSuccessfulBackup(stream: EventStream, severity: Severity, payload: LoosePayload): boolean {
  return (
    stream === 'backup' &&
    (severity === 'SUCCESS' || severity === 'WARNING') &&
    payload?.details?.status === 'COMPLETE'
  );
}

// Час події за годинником агента, але не пізніше за час отримання: сервер
// із годинником, що поспішає, інакше назавжди закріпив би свою подію як
// «останню» і ніколи не став би простроченим. Єдиний формат (мс, UTC)
// робить рядкове порівняння в SQL коректним.
export function eventTime(occurredAt: string | null | undefined, receivedAt: string): string {
  const received = Date.parse(receivedAt);
  const occurred = occurredAt ? Date.parse(occurredAt) : Number.NaN;
  return new Date(Number.isNaN(occurred) ? received : Math.min(occurred, received)).toISOString();
}

import type { EventPayload } from './schemas.js';

// Скільки займає в базі тіло однієї події. Найбільша справжня подія Toolkit
// (обслуговування з усіма етапами) — близько 12 КБ, тобто запас понад 5 разів.
export const MAX_PAYLOAD_BYTES = 64 * 1024;
// Для сервера, що вичерпав добовий обсяг: лише суть.
export const BRIEF_PAYLOAD_BYTES = 4 * 1024;

const size = (json: string): number => Buffer.byteLength(json, 'utf8');
const cut = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')}…`;

// null — структура надто глибока навіть для серіалізації.
function serialize(value: unknown): string | null {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function shrink(value: unknown, maxText: number, maxItems: number, depth = 5): unknown {
  if (typeof value === 'string') {
    return cut(value, maxText);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (depth === 0) {
    return '…';
  }
  if (Array.isArray(value)) {
    return value.slice(0, maxItems).map((item) => shrink(item, maxText, maxItems, depth - 1));
  }
  // Спершу прості поля (код завершення, стан), потім переліки.
  const nested = (item: unknown): number => (typeof item === 'object' && item !== null ? 1 : 0);
  return Object.fromEntries(
    Object.entries(value)
      .sort(([, a], [, b]) => nested(a) - nested(b))
      .slice(0, maxItems)
      .map(([key, item]) => [cut(key, 100), shrink(item, maxText, maxItems, depth - 1)]),
  );
}

// Тіло події як JSON, не довше за max. Завелика подія не відхиляється, а
// коротшає: «резервна копія не вдалася» важливіша за повноту подробиць.
// truncated: true каже, що подробиці неповні.
export function compactPayload(payload: EventPayload, max: number): string {
  const full = serialize(payload);
  if (full !== null && size(full) <= max) {
    return full;
  }
  for (const [maxText, maxItems] of [
    [1000, 100],
    [300, 50],
    [100, 20],
  ]) {
    const { message, component, services, details } = payload;
    const short = JSON.stringify({
      message: cut(String(message), maxText),
      component: typeof component === 'string' ? cut(component, 100) : undefined,
      services: Array.isArray(services) ? shrink(services, 200, maxItems) : undefined,
      details: { ...(shrink(details ?? {}, maxText, maxItems) as object), truncated: true },
    });
    if (size(short) <= max) {
      return short;
    }
  }
  return essence(payload, max);
}

// Найкоротший вигляд: що сталося, які етапи не вдалися і стан служб (без нього
// огляд показував би попередній знімок). Не вміщується все — спершу зупинені.
function essence({ message, component, services, details }: EventPayload, max: number): string {
  const { exitCode, status, stages } = details ?? {};
  const brief = {
    message: cut(message, 500),
    component: component === undefined ? undefined : cut(component, 100),
    services: services && ([] as typeof services),
    details: {
      truncated: true,
      exitCode: typeof exitCode === 'number' ? exitCode : undefined,
      status: typeof status === 'string' ? cut(status, 40) : undefined,
      stages: [] as { name: string; status: string }[],
    },
  };
  const addWhileFits = <T>(list: T[], items: T[]): void => {
    for (const item of items) {
      list.push(item);
      if (size(JSON.stringify(brief)) > max) {
        list.pop();
        return;
      }
    }
  };
  const failed = (Array.isArray(stages) ? (stages as unknown[]) : []).flatMap((stage) => {
    const { name, status: result } = (stage ?? {}) as Record<string, unknown>;
    return typeof name === 'string' && (result === 'FAIL' || result === 'ERROR') ? [{ name: cut(name, 100), status: result }] : [];
  });
  addWhileFits(brief.details.stages, failed.slice(0, 5));
  if (services && brief.services) {
    const running = (service: { status: string }): number => (service.status === 'running' ? 1 : 0);
    addWhileFits(brief.services, [...services].sort((a, b) => running(a) - running(b)));
  }
  return JSON.stringify(brief);
}

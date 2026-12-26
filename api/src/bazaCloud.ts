import { FILES_DIFFER, rawStages, toLoosePayload, type ProblemCause } from './eventText.js';
import type { EventStream } from './eventStream.js';

// Копія BAZA в хмарі: її передають і нічний прогін, і окрема синхронізація,
// тож збій одного потоку закриває пізніша повна передача в будь-якому з них.
export type BazaPart = 'BAZA_APP' | 'BAZA_WWW';
export const BAZA_PARTS: BazaPart[] = ['BAZA_APP', 'BAZA_WWW'];

// Захист зупинив передачу: файли відрізняються від уже переданих.
export const isStopped = ({ tech }: { tech?: string }): boolean => FILES_DIFFER.test(tech ?? '');

// Яких частин у хмарі стосується причина; локальної копії BAZA тут немає.
export function partsOf({ code }: ProblemCause, isSync: boolean): BazaPart[] {
  const named = code.startsWith('SFTP: ') ? code.slice('SFTP: '.length).split('/') : isSync ? [code.split(':')[0]] : [];
  return BAZA_PARTS.filter((part) => named.includes(part));
}

// Чи передав цей прогін частину повністю. Зупинку захисту знімає лише COMPLETE:
// MUTATION_AUTO_ARCHIVED — теж успіх Toolkit, але нових файлів ще не передано.
export function isPartSent(stream: EventStream, payload: unknown, part: BazaPart, stopped: boolean): boolean {
  const { details } = toLoosePayload(payload);
  if (stream === 'backup') {
    return (rawStages(details) ?? []).some(({ name, status }) => name === `SFTP: ${part}` && status === 'ok');
  }
  const result = (details.components as Record<string, { status?: unknown; success?: unknown } | null> | null | undefined)?.[part];
  return result?.success === true && (stopped ? result.status === 'COMPLETE' : result.status !== 'MUTATION_AUTO_ARCHIVED');
}

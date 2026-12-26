// Поля details події для «Подробиці для техпідтримки». Слова для оператора —
// причини, кроки, коди — складає API (api/src/eventText.ts).
const KNOWN_DETAIL_LABELS: Record<string, string> = {
  issueCount: 'Проблем',
  okCount: 'Успішно',
  warnCount: 'Попереджень',
  errorCount: 'Помилок',
  skippedCount: 'Пропущено',
  failCount: 'Провалено',
  durationMs: 'Тривалість',
  generationId: 'ID копії',
  publishedComponentCount: 'Опубліковано компонентів',
  snapshotSetId: 'ID знімку',
  failedPath: 'Шлях помилки',
  isPrivilegeFailure: 'Помилка прав доступу',
  exitCode: 'Код завершення',
  exitCodeName: 'Назва коду',
  statusReasonCode: 'Причина стану копії',
  markerOwner: 'Хто лишив позначку',
  status: 'Стан копії',
  runOutcome: 'Результат прогону',
  enabledComponentCount: 'Увімкнено компонентів',
  logWarningCount: 'Попереджень у журналі',
  minimumFreeSpaceGB: 'Потрібно вільного місця, ГБ',
  toolIntegrityShouldBlock: 'Порушено цілісність інструментів',
};

export function detailLabel(key: string): string | null {
  return KNOWN_DETAIL_LABELS[key] ?? null;
}

// Одна форма тривалості для етапів і полів деталей: «1 год 4 хв», «2 хв 5 с»,
// «41 с»; менше 10 с — з десятими («1,5 с»).
export function formatDuration(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  const tenths = Math.round(ms / 100) / 10;
  if (tenths < 10) {
    return `${String(tenths).replace('.', ',')} с`;
  }
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = hours > 0 ? [[hours, 'год'], [minutes, 'хв']] : [[minutes, 'хв'], [seconds, 'с']];
  return parts.filter(([value]) => value !== 0).map(([value, unit]) => `${value} ${unit}`).join(' ');
}

export function formatDetailValue(key: string, value: unknown): string {
  if (key === 'durationMs' && value !== null) {
    return formatDuration(value);
  }
  if (value === null) {
    return '—';
  }
  if (typeof value === 'boolean') {
    return value ? 'так' : 'ні';
  }
  return String(value);
}

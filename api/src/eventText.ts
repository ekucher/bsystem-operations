// Слова й розбір подій Toolkit для людини. Правила перенесено з
// ui/src/labels.ts і ui/src/problems.ts (монітор 1.0).
import type { StageView } from './monitorViews.js';

// Коди — контракт BRAVO.ExitCodes у BRAVO-Toolkit.
const EXIT_CODE_LABELS: Record<number, string> = {
  0: 'успішно',
  10: 'успішно, але є попередження',
  20: 'пропущено: уже працює інший екземпляр',
  30: 'некоректна конфігурація',
  31: 'недоступні облікові дані',
  32: 'порушено цілісність інструментів',
  33: 'порушено цілісність комплекту BRAVO',
  34: 'послаблено налаштування безпеки',
  35: 'заблоковано відкат на старішу версію',
  36: 'бракує прав адміністратора',
  37: 'недоступне середовище виконання',
  40: 'не вдалося створити локальний архів',
  41: 'архів не пройшов перевірку цілісності',
  42: 'не збіглася контрольна сума архіву',
  43: 'не вдалося відновити дані',
  50: 'не вдалося передати копії на SFTP',
  51: 'не вдалося передати копії на мережеву папку',
  60: 'обслуговування завершилося з помилкою',
  70: 'перевірка стану виявила критичні проблеми',
  90: 'внутрішня помилка BRAVO',
};

function exitCodeText(code: unknown): string | null {
  if (typeof code !== 'number') {
    return null;
  }
  const label = EXIT_CODE_LABELS[code];
  return label ? `${label} (код ${code})` : `код завершення ${code}`;
}

// Слова Toolkit, яких на екрані не має бути.
const TOOLKIT_TERMS: [RegExp, string][] = [
  [/Health-перевірки без issue/g, 'перевірки стану без проблем'],
  [/Health-перевірк(ою|ці|а|и|у)/g, 'перевірк$1 стану'],
  [/результат Health(?![-\w])/g, 'результат перевірки стану'],
  [/Post-backup [Hh]ealth/g, 'перевірка стану після копіювання'],
  [/без зведення generation/g, 'без підсумку копії'],
  [/старих backup generation/g, 'старих копій'],
];

export function humanTerms(text: string): string {
  const replaced = TOOLKIT_TERMS.reduce((result, [pattern, term]) => result.replace(pattern, term), text);
  // Заміна на початку рядка не повинна лишати малу літеру.
  return replaced !== text && !replaced.startsWith(text.charAt(0))
    ? replaced.charAt(0).toUpperCase() + replaced.slice(1)
    : replaced;
}

const GENERATION_STATUS: Record<string, string> = { COMPLETE: 'повна', INCOMPLETE: 'неповна', FAILED: 'не створена' };
const SEVERITY: Record<string, string> = {
  SUCCESS: 'успішно',
  WARNING: 'попередження',
  ERROR: 'помилка',
  CRITICAL: 'критично',
};

export function humanMessage(message: string): string {
  return humanTerms(message)
    .replace(
      /^Generation (\S+): (COMPLETE|INCOMPLETE|FAILED)/,
      (_match, id: string, status: string) => `Копія ${id}: ${GENERATION_STATUS[status]}`,
    )
    .replace(/\b(SUCCESS|WARNING|ERROR|CRITICAL)\b/g, (word) => SEVERITY[word]);
}

export interface LoosePayload {
  message: string;
  component?: string;
  services?: unknown;
  details: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
// Справжній прогін має до кількох десятків етапів; довший перелік — чужий.
const MAX_ITEMS = 100;
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.slice(0, MAX_ITEMS).filter(isRecord) : [];

// Тіло події чуже: далі ним користуються лише в цьому вигляді.
export function toLoosePayload(value: unknown): LoosePayload {
  const raw = isRecord(value) ? value : {};
  return {
    message: text(raw.message) || 'Подія без тексту',
    component: typeof raw.component === 'string' ? raw.component : undefined,
    services: raw.services,
    details: isRecord(raw.details) ? raw.details : {},
  };
}

// Archive і Health пишуть WARNING/ERROR, Maintenance — WARN/FAIL.
const STAGE_STATUS: Record<string, StageView['status']> = {
  OK: 'ok',
  SKIPPED: 'skipped',
  WARNING: 'warning',
  WARN: 'warning',
  ERROR: 'error',
  FAIL: 'error',
};
const STAGE_TEXT = { warning: 'попередження', error: 'помилка' };

// Назви — як їх надіслав Toolkit; null — етапів у події немає.
export function rawStages(details: Record<string, unknown>): StageView[] | null {
  if (!Array.isArray(details.stages)) {
    return null;
  }
  return records(details.stages).flatMap((stage) => {
    const name = text(stage.name);
    return name === ''
      ? []
      : [
          {
            name,
            status: STAGE_STATUS[text(stage.status)] ?? 'unknown',
            details: text(stage.details) || null,
            durationMs: typeof stage.durationMs === 'number' && stage.durationMs >= 0 ? stage.durationMs : null,
          },
        ];
  });
}

export const viewStages = (details: Record<string, unknown>): StageView[] | null =>
  rawStages(details)?.map((stage) => ({
    ...stage,
    name: humanTerms(stage.name),
    details: stage.details && humanTerms(stage.details),
  })) ?? null;

const stageProblem = (stage: StageView): string =>
  humanTerms(`${stage.name}: ${stage.details ?? STAGE_TEXT[stage.status as keyof typeof STAGE_TEXT]}`);

export interface ProblemCause {
  // Сталий між ночами: назва етапу, компонент із кодом причини або код
  // завершення, без чисел і часу.
  code: string;
  text: string;
}

const causeCode = (...parts: string[]): string =>
  parts
    .filter(Boolean)
    .join(':')
    .replace(/\d+([.:_-]\d+)*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

export const stageCause = (stage: StageView): ProblemCause => ({ code: causeCode(stage.name) || 'stage', text: stageProblem(stage) });

// Текст самої події узагальнений, а конкретика лежить у details різних форм.
// Тут вона збирається в список від конкретного до загального.
export function problemCauses(payload: unknown): ProblemCause[] {
  const { message, details } = toLoosePayload(payload);
  const found: ProblemCause[] = [];
  const add = (code: string, why: string): void => {
    const cause = { code, text: humanTerms(why) };
    if (why && !found.some(({ text: known }) => known === cause.text)) {
      found.push(cause);
    }
  };
  const reasons = records(details.componentReasons);
  for (const reason of reasons) {
    const why = text(reason.reason) || text(reason.reasonCode);
    const component = text(reason.component);
    if (why) {
      add(causeCode(component, text(reason.reasonCode)) || 'component', component ? `${component}: ${why}` : why);
    }
  }
  if (Array.isArray(details.problems)) {
    for (const problem of details.problems.slice(0, MAX_ITEMS)) {
      add('problems', text(problem));
    }
  }
  if (isRecord(details.components)) {
    for (const [name, component] of Object.entries(details.components).slice(0, MAX_ITEMS)) {
      if (isRecord(component) && component.success === false) {
        const status = text(component.status);
        add(causeCode(name, status), `${name}: ${text(component.error) || status || 'помилка'}`);
      }
    }
  }
  if (text(details.failedPath)) {
    const denied = details.isPrivilegeFailure === true;
    add(denied ? 'path-denied' : 'path', `${denied ? 'Немає прав на' : 'Недоступний шлях'} ${text(details.failedPath)}`);
  }
  const stages = rawStages(details) ?? [];
  const failed = stages.filter((stage) => stage.status === 'error');
  // componentReasons уже називає причину збою архіву компонента точніше,
  // ніж однойменний етап.
  const named = reasons.map((reason) => text(reason.component)).filter(Boolean);
  for (const stage of failed.length > 0 ? failed : stages.filter(({ status }) => status === 'warning')) {
    if (!named.some((component) => stage.name.endsWith(component))) {
      const cause = stageCause(stage);
      add(cause.code, cause.text);
    }
  }
  if (found.length > 0) {
    return found;
  }
  const byCode = exitCodeText(details.exitCode);
  return [byCode === null ? { code: 'last', text: humanMessage(message) } : { code: `код ${details.exitCode as number}`, text: byCode }];
}

export const describeProblems = (payload: unknown): string[] => problemCauses(payload).map((cause) => cause.text);

export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100;
  const units = n % 10;
  const word = tens > 10 && tens < 20 ? many : units === 1 ? one : units > 1 && units < 5 ? few : many;
  return `${n} ${word}`;
}

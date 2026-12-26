// Єдиний словник і розбір подій Toolkit для людини. Екран бере звідси готові
// тексти: що сталося, що це означає, що робити. Коди, назви кроків і шляхи —
// лише в tech («Подробиці для техпідтримки»).
import type { RunOutcome, StageView } from './monitorViews.js';

interface Words {
  text: string;
  meaning?: string;
  action?: string;
}

// Після двокрапки — askAdmin, окремим реченням — ASK_ADMIN.
const askAdmin = 'натисніть „Скопіювати опис проблеми“ і передайте адміністраторові BRAVO.';
const ASK_ADMIN = `Н${askAdmin.slice(1)}`;
const SERVER_LOG = 'Перегляньте журнал на сервері.';
export const CHECK_SFTP = 'Перевірте інтернет і доступ до SFTP.';
export const CHECK_SMB = 'Перевірте, чи папка доступна й чи є в ній місце.';
const RUN_SKIPPED = 'Не запускалося: ще тривала інша робота BRAVO';
export const CHECK_SERVICES = 'Зараз перевірте вкладку „Служби BRAVO“.';

// Коди — контракт BRAVO.ExitCodes у BRAVO-Toolkit.
const EXIT_CODES = new Map<number, Words>([
  [0, { text: 'Виконано' }],
  [10, { text: 'Виконано, є попередження', action: SERVER_LOG }],
  [20, { text: RUN_SKIPPED, action: 'Нічого не робіть. Якщо так кілька днів поспіль, змініть розклад.' }],
  [30, { text: 'Помилка в налаштуваннях BRAVO', action: `${ASK_ADMIN} Перевірка на сервері: BRAVO_SETUP.ps1 -ValidateOnly.` }],
  [31, { text: 'Немає збереженого пароля', action: 'Внесіть пароль на сервері: BRAVO_CREDENTIALS_SETUP.ps1.' }],
  [32, { text: 'Змінено програми архівації або передачі', meaning: 'Можлива підміна.', action: `Терміново! Нічого не перевстановлюйте. ${ASK_ADMIN}` }],
  [33, { text: 'Змінено файли BRAVO', meaning: 'Можлива підміна.', action: `Терміново! Нічого не перевстановлюйте. ${ASK_ADMIN}` }],
  [34, { text: 'У налаштуваннях послаблено захист', action: `Терміново! ${ASK_ADMIN}` }],
  [35, { text: 'Встановлено старішу версію BRAVO, запуск заблоковано', action: `Терміново! ${ASK_ADMIN}` }],
  [36, { text: 'Бракує прав адміністратора', action: 'Запустіть від імені адміністратора.' }],
  [37, { text: 'BRAVO не може писати у свої каталоги', action: 'Перевірте диск і місце на ньому.' }],
  [40, { text: 'Копію на сервері не створено', action: `Перевірте місце на диску. Якщо його досить: ${askAdmin}` }],
  [41, { text: 'Копія не пройшла перевірку', meaning: 'Покладатися на неї не можна.', action: `Старих копій не видаляйте. ${ASK_ADMIN}` }],
  [42, { text: 'Контрольну суму копії не створено або вона не збіглася', action: `Старих копій не видаляйте. ${ASK_ADMIN}` }],
  [43, { text: 'Не вдалося відновити дані', action: `Терміново! Повторно не запускайте, копій не видаляйте. ${ASK_ADMIN}` }],
  [50, { text: 'Копію не передано на SFTP', action: CHECK_SFTP }],
  [51, { text: 'Копію не передано в мережеву папку', action: CHECK_SMB }],
  [60, { text: 'Обслуговування завершилося зі збоєм', action: 'Перевірте місце на диску та служби.' }],
  [70, { text: 'Перевірка знайшла проблему', action: ASK_ADMIN }],
  [90, { text: 'Внутрішній збій BRAVO', action: `Самого перезапуску замало. ${ASK_ADMIN}` }],
]);
const UNKNOWN_CODE: Words = { text: 'Невідомий результат', action: ASK_ADMIN };

function exitCodeWords(code: number, component: string | undefined): Words {
  const words = EXIT_CODES.get(code) ?? UNKNOWN_CODE;
  return code === 43 && component === 'Maintenance' ? { ...words, text: 'Ремонт бази не вдався' } : words;
}

interface Step extends Words {
  title: string;
  // Слова справедливі й для попередження, а не лише для збою.
  warns?: true;
}

const LOW_SPACE: Words = {
  text: 'Замало місця на диску',
  meaning: 'Для роботи BRAVO місця може не вистачити.',
  action: 'Звільніть місце, але не видаляйте копії.',
};
const NETWORK_COPY: Step = {
  title: 'Копія в мережевій папці',
  text: 'Збій копії в мережевій папці',
  meaning: 'Папка могла не прийняти свіжої копії.',
  action: CHECK_SMB,
};
const COPY_CHECK: Step = {
  title: 'Перевірка готової копії',
  text: 'Готову копію не підтверджено',
  meaning: 'Чи придатна вона для відновлення, невідомо.',
  action: `Старих копій не видаляйте. ${ASK_ADMIN}`,
};
const MESSAGES: Step = {
  title: 'Повідомлення',
  text: 'Збій надсилання повідомлення',
  meaning: 'Повідомлення могло не дійти.',
  action: 'Перевірте канал повідомлень.',
};
const CLEANUP = { meaning: 'Місце на диску поступово закінчиться.', action: 'Перевірте місце на диску.', warns: true } as const;
const NOT_URGENT = 'Не терміново: перегляньте журнал на сервері.';

const STEPS = new Map<string, Step>([
  // Копія
  ['Перевірка вільного місця', { title: 'Місце на диску', ...LOW_SPACE, warns: true }],
  ['Перевірка середовища', { title: 'Готовність сервера', text: 'Є зауваження до готовності сервера', action: ASK_ADMIN, warns: true }],
  [
    'Перевірка складу джерел',
    {
      title: 'Що копіювати',
      text: 'Змінився склад даних для копіювання',
      meaning: 'Каталог порожній або змінився. Частина даних може не копіюватися.',
      action: 'Перевірте, чи дані на місці.',
      warns: true,
    },
  ],
  ['Перевірка шляхів', { title: 'Доступ до каталогів', text: 'Каталог недоступний', action: 'Перевірте диск і права на каталоги.' }],
  [
    'SFTP: резервні копії',
    { title: 'Копія на SFTP', text: 'Збій копії на SFTP', meaning: 'Свіжа копія могла не потрапити за межі сервера.', action: CHECK_SFTP },
  ],
  ['SMB', NETWORK_COPY],
  ['Копіювання архівів на NAS/SMB', NETWORK_COPY],
  ['Очищення старих журналів', { title: 'Прибирання старих журналів', text: 'Старі журнали не прибрано', ...CLEANUP }],
  ['Очищення старих backup generation', { title: 'Прибирання старих копій', text: 'Старі копії не прибрано', ...CLEANUP }],
  ['Перевірка резервних копій', COPY_CHECK],
  ['Post-backup health', COPY_CHECK],
  ['Post-backup Health', COPY_CHECK],
  ['Notification', MESSAGES],
  // Обслуговування
  ['Створення необхідних директорій', { title: 'Каталоги BRAVO', text: 'Каталог BRAVO не створено', action: 'Перевірте права й диск.' }],
  ['Міграція старих журналів', { title: 'Перенесення старих журналів', text: 'Частину старих журналів не перенесено', action: NOT_URGENT, warns: true }],
  ['Зупинка служб', { title: 'Зупинка BRAVO', text: 'BRAVO не зупинилася', meaning: 'Решту кроків могло бути пропущено.', action: ASK_ADMIN }],
  ['Реставрація моделі', { title: 'Ремонт бази', text: 'Ремонт бази не завершено', action: `Терміново! Повторно не запускайте. ${ASK_ADMIN}` }],
  [
    'Перевірка розмірів .md',
    {
      title: 'Розмір файлів бази',
      text: 'Файл бази завеликий',
      meaning: 'Файл бази більший за дозволену межу. Який саме і наскільки, Монітор не знає.',
      action: 'Сьогодні знайдіть назву й розмір у журналі обслуговування на сервері та передайте адміністраторові BRAVO. Файл не видаляйте.',
      warns: true,
    },
  ],
  ['Обробка trace і логів', { title: 'Журнали програми', text: 'Журнали програми не оброблено', action: NOT_URGENT, warns: true }],
  ['Trace: добовий архів і SFTP', { title: 'Архів журналів', text: 'Архів журналів не створено або не передано', action: NOT_URGENT, warns: true }],
  ['Відновлення стану служб', { title: 'Запуск BRAVO', text: 'BRAVO могла не запуститися', action: CHECK_SERVICES, warns: true }],
  ['Очистка старих даних/логів', { title: 'Прибирання старих даних', text: 'Старі дані не прибрано', ...CLEANUP }],
  ['Архівація після maintenance', { title: 'Копія після обслуговування', text: 'Копію після обслуговування не створено', action: 'Перевірте останню копію.' }],
  ['Автоматичне вимкнення сервера', { title: 'Вимкнення сервера', text: 'Сервер не вимкнувся', action: 'Вимкніть вручну, якщо треба.' }],
  // Перевірка стану
  ['Керовані служби', { title: 'Служби BRAVO', text: 'Служба BRAVO не працює', action: 'Відкрийте вкладку „Служби BRAVO“.' }],
  ['Локальні резервні копії', { title: 'Копії на сервері', text: 'На сервері бракує свіжої або справної копії', action: `Сьогодні ж: ${askAdmin}` }],
  ['Відновлюваність (restore drill)', { title: 'Пробне відновлення', text: 'Пробне відновлення не вдалося або давно не було', action: ASK_ADMIN }],
  ['NAS/SMB', NETWORK_COPY],
  ['Сповіщення', MESSAGES],
]);

function environmentStep(details: string): Step {
  const title = 'Система й програми BRAVO';
  const words = details.includes('порушено цілісність')
    ? EXIT_CODES.get(32)!
    : details.includes('підтримка ОС')
      ? { text: 'Windows застаріла для BRAVO', action: 'Заплануйте оновлення Windows.' }
      : details.includes('прав запису')
        ? EXIT_CODES.get(36)!
        : { text: 'Є зауваження до системи або програм BRAVO', action: ASK_ADMIN };
  return { title, ...words, warns: true };
}

function rangeStep(details: string): Step {
  const title = 'Запас номерів записів';
  // Решта випадків: файла з діапазонами немає або його не прочитати.
  return /перевищено поріг/i.test(details)
    ? { title, text: 'Вільні номери записів закінчуються', action: `Цього тижня: ${askAdmin}`, warns: true }
    : {
        title,
        text: 'Запас номерів записів не перевірено',
        meaning: 'BRAVO не дала файла для перевірки.',
        action: `Якщо повториться завтра: ${askAdmin}`,
        warns: true,
      };
}

function otherWarnings(details: string): Step {
  const count = /\d+/.exec(details)?.[0];
  return {
    title: 'Інші попередження',
    text: `Є попередження${count ? ` (${count})` : ''}`,
    meaning: 'Причини Монітор не знає.',
    action: 'Перегляньте журнал обслуговування на сервері.',
    warns: true,
  };
}

// BAZA — окрема резервна копія: її назва завжди з BAZA, щоб успіх не читався як
// успіх нічної копії.
const bazaPart = (part: string): string => (part === 'WWW' ? 'BAZA WWW' : 'BAZA');

// null — крок, якого ця версія не знає.
function stepOf(name: string, details: string | null): Step | null {
  const known = STEPS.get(name);
  if (known) {
    return known;
  }
  switch (name) {
    case 'Середовище й цілісність інструментів':
      return environmentStep(details ?? '');
    case 'Контроль діапазонів ID':
      return rangeStep(details ?? '');
    case 'Попередження поза кроками':
      return otherWarnings(details ?? '');
  }
  const archived = /^Архівація (\S+)$/.exec(name)?.[1];
  if (archived) {
    const what = archived === 'MODEL' ? 'бази (MODEL)' : archived;
    return {
      title: `Резервна копія ${what}`,
      text: `Резервну копію ${what} не створено`,
      meaning: 'Цієї частини в новій копії немає.',
      action: `Перевірте місце на диску. Якщо його досить: ${askAdmin}`,
    };
  }
  const local = /^Локальна синхронізація BAZA_(APP|WWW)$|^BAZA_(APP|WWW) \(локальна копія\)$/.exec(name);
  if (local) {
    const what = bazaPart(local[1] ?? local[2]);
    return {
      title: `Резервна копія ${what} на сервері`,
      text: `Резервна копія ${what} на сервері неповна`,
      meaning: 'Нових файлів може в ній не бути.',
      action: 'Перевірте диск.',
      warns: true,
    };
  }
  const sent = /^SFTP: BAZA_(APP|WWW)(?:\/BAZA_WWW)?$/.exec(name);
  if (sent) {
    const what = bazaPart(sent[1]);
    return {
      title: `Резервна копія ${what} на SFTP`,
      text: `Резервну копію ${what} не передано на SFTP`,
      meaning: 'Нові файли могли не потрапити за межі сервера.',
      action: CHECK_SFTP,
    };
  }
  return null;
}

// Слова Toolkit, яких на екрані не має бути.
const TOOLKIT_TERMS: [RegExp, string][] = [
  [/Health-перевірки без issue/g, 'перевірки стану без проблем'],
  [/Health-перевірк(ою|ці|а|и|у)/g, 'перевірк$1 стану'],
  [/результат Health(?![-\w])/g, 'результат перевірки стану'],
  [/Post-backup [Hh]ealth/g, 'перевірка стану після копіювання'],
  [/без зведення generation/g, 'без підсумку копії'],
  [/старих backup generation/g, 'старих копій'],
  [/старших за retention/g, 'старших за строк зберігання'],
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

// «Файл бази…» після двокрапки — «файл бази…»; SFTP, BRAVO і Windows лишаються.
export const lowerFirst = (value: string): string =>
  value.replace(/^[А-ЯІЇЄҐ](?=[а-яіїєґ'’ ])/, (letter) => letter.toLowerCase());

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
const STAGE_TEXT: Record<StageView['status'], string> = {
  ok: 'готово',
  skipped: 'пропущено',
  warning: 'увага',
  error: 'збій',
  unknown: 'невідомо',
};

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

// Про крок, який не вдався або має зауваження.
function stageWords({ name, status, details }: Pick<StageView, 'name' | 'status' | 'details'>): Words {
  const step = stepOf(name, details);
  if (!step) {
    return {
      text: `Крок „${humanTerms(name)}“: ${status === 'error' ? 'збій' : 'є зауваження'}`,
      meaning: 'Монітор не знає цього кроку.',
      action: ASK_ADMIN,
    };
  }
  if (status !== 'error' && !step.warns) {
    const why = details ? 'Яким саме, видно в подробицях.' : 'Яким саме, Монітор не знає.';
    return { text: `${step.title}: є зауваження`, meaning: `Крок виконано, але із зауваженням. ${why}`, action: SERVER_LOG };
  }
  return { text: step.text, ...(step.meaning && { meaning: step.meaning }), ...(step.action && { action: step.action }) };
}

// Пояснення без змісту для людини: лишається тільки в подробицях.
const TECHNICAL_NOTE = /у журнал|LOG|^проблем: \d+/;

export const viewStages = (details: Record<string, unknown>): StageView[] | null =>
  rawStages(details)?.map((stage) => {
    const view: StageView = {
      ...stage,
      name: humanTerms(stage.name),
      details: stage.details && humanTerms(stage.details),
      title: stepOf(stage.name, stage.details)?.title ?? humanTerms(stage.name),
    };
    if (stage.status === 'error' || stage.status === 'warning') {
      const { meaning, action } = stageWords(stage);
      return { ...view, meaning, action };
    }
    return view.details && !TECHNICAL_NOTE.test(view.details) ? { ...view, note: view.details } : view;
  }) ?? null;

export interface ProblemCause extends Words {
  // Сталий між ночами: назва етапу, компонент із кодом причини або код
  // завершення, без чисел і часу. На ньому тримається «Взяти в роботу»: зміна
  // тексту його не змінює.
  code: string;
  tech?: string;
}

const causeCode = (...parts: string[]): string =>
  parts
    .filter(Boolean)
    .join(':')
    .replace(/\d+([.:_-]\d+)*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

const stageTech = ({ name, status, details }: StageView): string =>
  `крок «${name}», ${STAGE_TEXT[status]}${details ? `: ${details}` : ''}`;

export const stageCause = (stage: StageView): ProblemCause => ({
  code: causeCode(stage.name) || 'stage',
  ...stageWords(stage),
  tech: stageTech(stage),
});

// Копію зроблено з даних, відновлення яких обірвалося.
const isInterruptedRestore = ({ message, details }: LoosePayload): boolean =>
  details.statusReasonCode === 'InterruptedRestore' || /відновлення даних .*перервано або не завершено/.test(message);
const INTERRUPTED_RESTORE = {
  text: 'Копія неповна: перед нею обірвалося відновлення даних',
  action: 'Для відновлення візьміть іншу копію.',
};

// Коли жоден крок причини не назвав: код завершення або сам текст події.
function generalCause(loose: LoosePayload): ProblemCause {
  const { message, component, details } = loose;
  const code = details.exitCode;
  const cause: ProblemCause =
    typeof code === 'number'
      ? { code: `код ${code}`, ...exitCodeWords(code, component), tech: `код завершення ${code}` }
      : { code: 'last', text: humanMessage(message), action: ASK_ADMIN };
  if (isInterruptedRestore(loose)) {
    return { code: cause.code, ...INTERRUPTED_RESTORE, tech: message };
  }
  // Перевірка стану, у якій нічого не зламано, але крок пропущено.
  const skipped =
    code === 10 && component === 'Health' ? rawStages(details)?.find(({ status }) => status === 'skipped') : undefined;
  if (!skipped) {
    return cause;
  }
  return {
    code: cause.code,
    text: `Не перевірено: ${lowerFirst(stepOf(skipped.name, skipped.details)?.title ?? humanTerms(skipped.name))}`,
    ...(skipped.details && { meaning: `Причина: ${humanTerms(skipped.details)}.` }),
    action: `Нічого не робіть: BRAVO перевірить наступного разу. Якщо повториться завтра: ${askAdmin}`,
    tech: `${cause.tech}; ${stageTech(skipped)}`,
  };
}

// Текст самої події узагальнений, а конкретика лежить у details різних форм.
// Тут вона збирається в список від конкретного до загального.
export function problemCauses(payload: unknown): ProblemCause[] {
  const loose = toLoosePayload(payload);
  const { details } = loose;
  const found: ProblemCause[] = [];
  const add = (cause: ProblemCause): void => {
    const same = found.find(({ code, text: known }) => code === cause.code && known === cause.text);
    if (!same) {
      found.push(cause);
    } else if (cause.tech && !same.tech?.includes(cause.tech)) {
      same.tech = `${same.tech}; ${cause.tech}`;
    }
  };
  const reasons = records(details.componentReasons);
  for (const reason of reasons) {
    const reasonCode = text(reason.reasonCode);
    const why = text(reason.reason) || reasonCode;
    const component = text(reason.component);
    if (why) {
      add({
        code: causeCode(component, reasonCode) || 'component',
        ...(component
          ? stageWords({ name: `Архівація ${component}`, status: 'error', details: null })
          : { text: 'Частину копії не створено', action: ASK_ADMIN }),
        ...(reasonCode === 'CloudPlaceholdersInSource' && {
          meaning: 'Частина файлів лежить лише в хмарі, тому BRAVO їх не копіює.',
          action: ASK_ADMIN,
        }),
        tech: component ? `${component}: ${why}` : why,
      });
    }
  }
  if (Array.isArray(details.problems)) {
    for (const problem of details.problems.slice(0, MAX_ITEMS).map(text).filter(Boolean)) {
      add({ code: 'problems', ...LOW_SPACE, tech: problem });
    }
  }
  if (isRecord(details.components)) {
    for (const [name, component] of Object.entries(details.components).slice(0, MAX_ITEMS)) {
      if (isRecord(component) && component.success === false) {
        const status = text(component.status);
        add({
          code: causeCode(name, status),
          ...stageWords({ name: `SFTP: ${name}`, status: 'error', details: null }),
          tech: `${name}: ${[status, text(component.error)].filter(Boolean).join(', ') || 'помилка'}`,
        });
      }
    }
  }
  if (text(details.failedPath)) {
    const denied = details.isPrivilegeFailure === true;
    add({
      code: denied ? 'path-denied' : 'path',
      text: denied ? 'Немає прав на каталог' : 'Каталог недоступний',
      action: 'Перевірте диск і права на каталог.',
      tech: text(details.failedPath),
    });
  }
  const stages = rawStages(details) ?? [];
  const failed = stages.filter((stage) => stage.status === 'error');
  // componentReasons уже називає причину збою архіву компонента точніше,
  // ніж однойменний етап.
  const named = reasons.map((reason) => text(reason.component)).filter(Boolean);
  for (const stage of failed.length > 0 ? failed : stages.filter(({ status }) => status === 'warning')) {
    if (!named.some((component) => stage.name.endsWith(component))) {
      add(stageCause(stage));
    }
  }
  return found.length > 0 ? found : [generalCause(loose)];
}

export const describeProblems = (payload: unknown): string[] => [...new Set(problemCauses(payload).map((cause) => cause.text))];

// Те саме словами Toolkit: шляхи, коди, назви кроків зі збоєм або зауваженням.
export function techLines(payload: unknown): string[] {
  const stages = rawStages(toLoosePayload(payload).details) ?? [];
  const lines = [
    ...problemCauses(payload).map(({ tech }) => tech ?? ''),
    ...stages.filter(({ status }) => status === 'error' || status === 'warning').map(stageTech),
  ];
  return [...new Set(lines.filter(Boolean))];
}

export interface HealthCount {
  passed: number;
  skipped: number;
  total: number;
  // null — сервер числа не назвав.
  logWarnings: number | null;
}

export function healthCount(payload: unknown): HealthCount | null {
  const { details } = toLoosePayload(payload);
  const stages = rawStages(details) ?? [];
  if (stages.length === 0) {
    return null;
  }
  const count = (wanted: StageView['status']): number => stages.filter(({ status }) => status === wanted).length;
  const logged = details.logWarningCount;
  return { passed: count('ok'), skipped: count('skipped'), total: stages.length, logWarnings: Number.isInteger(logged) ? (logged as number) : null };
}

function healthTitle(payload: unknown): string {
  const count = healthCount(payload);
  if (!count) {
    return 'Перевірку стану пройдено';
  }
  const { passed, skipped, total, logWarnings } = count;
  return `Пройдено ${passed} з ${total}${skipped > 0 ? `, пропущено ${skipped}` : ''}${logWarnings ? `. У журналі попереджень: ${logWarnings}` : ''}`;
}

function bazaTitle({ details }: LoosePayload): string {
  const sent = isRecord(details.components) && Object.values(details.components).some((part) => isRecord(part) && part.success === true);
  return sent ? 'Резервну копію BAZA передано' : 'Синхронізацію BAZA виконано';
}

function copyTitle(loose: LoosePayload): string | null {
  const { status, publishedComponentCount: done, enabledComponentCount: all } = loose.details;
  const parts = typeof done === 'number' && typeof all === 'number' ? `, частин ${done} з ${all}` : '';
  return status === 'COMPLETE' ? `Повна копія${parts}` : status === 'INCOMPLETE' ? `Копія неповна${parts}` : status === 'FAILED' ? 'Копію не створено' : null;
}

// Один рядок про подію: успіх — що зроблено, решта — назва причини.
export function eventTitle(kind: string, outcome: RunOutcome | 'skipped', payload: unknown): string {
  const loose = toLoosePayload(payload);
  if (outcome === 'skipped') {
    return RUN_SKIPPED;
  }
  const copy = kind === 'backup' ? copyTitle(loose) : null;
  if (copy && isInterruptedRestore(loose)) {
    return `${INTERRUPTED_RESTORE.text}. ${INTERRUPTED_RESTORE.action}`;
  }
  if (outcome !== 'ok') {
    const reasons = describeProblems(payload);
    const reason = `${reasons[0]}${reasons.length > 1 ? ` (і ще ${reasons.length - 1})` : ''}`;
    return copy ? `${copy}. ${reason}` : reason;
  }
  switch (kind) {
    case 'health':
      return healthTitle(payload);
    case 'baza':
      return bazaTitle(loose);
    case 'maintenance':
      return 'Обслуговування виконано';
    default:
      return copy ?? humanMessage(loose.message);
  }
}

export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100;
  const units = n % 10;
  const word = tens > 10 && tens < 20 ? many : units === 1 ? one : units > 1 && units < 5 ? few : many;
  return `${n} ${word}`;
}

// Єдиний словник і розбір подій Toolkit для людини. Екран бере звідси готові
// тексти: що сталося, що це означає, що робити. Коди, назви кроків і шляхи —
// лише в tech («Подробиці для техпідтримки»).
import type { RunOutcome, StageView, StatusColumn } from './monitorViews.js';

interface Words {
  text: string;
  meaning?: string;
  action?: string;
}

// Після двокрапки — askAdmin, окремим реченням — ASK_ADMIN.
const askAdmin = 'натисніть „Скопіювати опис проблеми“ і передайте адміністраторові BRAVO.';
const ASK_ADMIN = `Н${askAdmin.slice(1)}`;
const SERVER_LOG = 'Перегляньте журнал на сервері.';
// Зв'язок — найчастіша причина, але не єдина: порада має лишати й іншу.
export const CHECK_SFTP = `Перевірте інтернет і доступ до хмари. Якщо доступ є: ${askAdmin}`;
export const CHECK_SMB = `Перевірте, чи папка доступна й чи є в ній місце. Якщо так: ${askAdmin}`;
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
  [50, { text: 'Копію не передано в хмару', action: CHECK_SFTP }],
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

// Toolkit після 5.3.0: «недостатньо місця: D: вільно 5,00 ГБ із 200,00 ГБ,
// потрібно 20,00 ГБ; E: не перевірено». Копіювання до 5.3.0 включно називає
// шлях із кодом причини («D:\LIMS: AccessUnavailable»), обслуговування — нічого.
const DISK_TITLE = 'Місце на диску';
const NOT_MEASURED = /\b(AccessUnavailable|AccessUndetermined|CapacityUndetermined|VolumeResolutionFailed)\w*/;
const LOW_REASON = /\b(EstimatedRequirementNotMet|BelowF\w+)/;
function diskWords(details: string): Words {
  const unchecked = [...details.matchAll(/([A-Z]:|мережева папка|том) не перевірено/g)].map((found) => found[1]);
  const named = [...new Set([...details.matchAll(/(?<![\p{L}\d])([A-Z]:)\\/giu)].map((found) => found[1].toUpperCase()))];
  if (/^місце не перевірено/.test(details) || (NOT_MEASURED.test(details) && !LOW_REASON.test(details))) {
    const drives = unchecked.length > 0 ? unchecked : named;
    return {
      text: `Місце не перевірено${drives.length > 0 ? `: ${drives.join(', ')}` : ''}`,
      meaning: 'BRAVO не змогла дізнатися, скільки вільного місця.',
      action: 'Перевірте, чи диск або папка доступні на сервері.',
    };
  }
  const low = [...details.matchAll(/([A-Z]:|мережева папка) вільно ([\d\s.,]+ГБ) із ([\d\s.,]+ГБ), потрібно ([\d\s.,]+ГБ)/g)];
  if (low.length > 0) {
    return {
      text: `Замало місця на диску ${low.map(([, drive, free, total]) => `${drive} вільно ${free} із ${total}`).join('; ')}`,
      meaning: `BRAVO потрібно щонайменше ${low.map(([, drive, , , need]) => (low.length > 1 ? `${drive} ${need}` : need)).join(', ')}.${unchecked.length > 0 ? ` Не перевірено: ${unchecked.join(', ')}.` : ''}`,
      action: 'Звільніть місце, але не видаляйте копії.',
    };
  }
  return {
    text: `Замало місця на диску${named.length > 0 ? ` ${named.join(', ')}` : ''}`,
    meaning: named.length > 0 ? 'Для роботи BRAVO місця може не вистачити. Скільки бракує, сервер не передав.' : 'Для роботи BRAVO місця може не вистачити, або диск недоступний. Який диск, сервер не передав.',
    action: 'Перевірте диски сервера. Якщо місця мало, звільніть його, але не видаляйте копії.',
  };
}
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
    { title: 'Копія в хмарі', text: 'Збій копії в хмарі', meaning: 'Свіжа копія могла не потрапити за межі сервера.', action: CHECK_SFTP },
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
  ['Обробка trace і логів', { title: 'Журнали програми', text: 'Журнали програми не оброблено', action: NOT_URGENT, warns: true }],
  ['Trace: добовий архів і SFTP', { title: 'Архів журналів', text: 'Архів журналів не створено або не передано', action: NOT_URGENT, warns: true }],
  ['Повторна зупинка служб перед архівацією', { title: 'Повторна зупинка BRAVO', text: 'Хтось запустив BRAVO під час обслуговування, її зупинено знову', action: 'Не запускайте служб, доки триває обслуговування.', warns: true }],
  ['Архівація після maintenance', { title: 'Копія після обслуговування', text: 'Копію після обслуговування не створено', action: 'Перевірте останню копію.' }],
  ['Автоматичне вимкнення сервера', { title: 'Вимкнення сервера', text: 'Сервер не вимкнувся', action: 'Вимкніть вручну, якщо треба.' }],
  // Перевірка стану
  // Служби вже може бути відновлено після обриву роботи BRAVO.
  ['Керовані служби', { title: 'Служби BRAVO', text: 'Проблема зі службами BRAVO', action: 'Відкрийте вкладку „Служби BRAVO“. Якщо всі працюють, з’ясуйте, чому обірвалася робота BRAVO.' }],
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
  const title = 'Інтервали вільних ID';
  // «перевищено поріг 80%: 2»: на окремих серверах поріг інший.
  const limit = /поріг\D*([\d.,]+)\s*%/i.exec(details)?.[1] ?? '80';
  // Решта випадків: файла з діапазонами немає або його не прочитати.
  return /перевищено поріг/i.test(details)
    ? { title, text: `Вільні ID закінчуються: заповнено більше ${limit}%`, action: `Цього тижня: ${askAdmin}`, warns: true }
    : {
        title,
        text: 'Інтервали вільних ID не перевірено',
        meaning: 'BRAVO не дала файла для перевірки.',
        action: `Якщо повториться завтра: ${askAdmin}`,
        warns: true,
      };
}

// «Файл.md: 1,64 ГБ; …; ще файлів: 2; межа: 1,50 ГБ». До 5.3.0 включно
// пояснення немає. Довга назва скорочується: повна є в подробицях.
export const FILE_SIZE_TITLE = 'Розмір файлів бази';
const FILE_NAME_LIMIT = 60;
const shortName = (name: string): string => (name.length > FILE_NAME_LIMIT ? `${name.slice(0, FILE_NAME_LIMIT - 4)}….md` : name);
function fileSizeStep(details: string): Step {
  const parts = details.split('; ');
  const limit = /^межа: (.+)$/.exec(parts.at(-1) ?? '')?.[1];
  const files = parts.flatMap((part) => {
    const [, path, size] = /^(.+\.md): (.+)$/i.exec(part) ?? [];
    return path && size ? [{ name: shortName(path.split('\\').at(-1)!), size }] : [];
  });
  const rest = Number(/^ще файлів: (\d+)$/.exec(parts.at(-2) ?? '')?.[1] ?? 0);
  const count = files.length + rest;
  const base = { title: FILE_SIZE_TITLE, warns: true } as const;
  if (files.length === 0) {
    return {
      ...base,
      text: 'Файл бази завеликий',
      meaning: 'Файл бази більший за дозволену межу. Який саме і наскільки, Монітор не знає.',
      action: 'Сьогодні знайдіть назву й розмір у журналі обслуговування на сервері та передайте адміністраторові BRAVO. Файл не видаляйте.',
    };
  }
  const list = files.map(({ name, size }) => `${name} — ${size}`).join(', ');
  return {
    ...base,
    text: count === 1 ? `Файл бази завеликий: ${list}` : `Завеликі файли бази: ${list}${rest > 0 ? ` і ще ${rest}` : ''}`,
    meaning: limit ? `Дозволена межа — ${limit}.` : 'Розмір більший за дозволену межу.',
    action: 'Сьогодні передайте назву й розмір адміністраторові BRAVO. Файл не видаляйте.',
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

type StageFacts = Pick<StageView, 'name' | 'status' | 'details'>;

// Пояснення без змісту для людини: лишається тільки в подробицях.
const TECHNICAL_NOTE = /у журнал|LOG|^проблем: \d+/;

// BAZA не «копіюється», а «синхронізується»: успіх не має читатися як успіх
// нічної копії.
const bazaPart = (part: string): string => (part === 'WWW' ? 'BAZA WWW' : 'BAZA');

// Ремонт бази обірвано посеред зміни файлів: доки базу не перевірять, BRAVO
// нового ремонту не починає, а служби лишає зупиненими.
export const INTERRUPTED = /обірвано|не підтверджено/;
// Терміново, хоч би яким дрібним Toolkit назвав сам прогін.
export const isInterruptedRepair = ({ tech }: { tech?: string }): boolean => /реставрацію обірвано/.test(tech ?? '');

function repairStep(details: string): Step {
  const title = 'Ремонт бази';
  return INTERRUPTED.test(details)
    ? {
        title,
        text: 'Попередній ремонт бази обірвався',
        meaning: 'Чи справна база, не підтверджено. Нового ремонту BRAVO не починає.',
        action: `Терміново! Ремонту повторно не запускайте, служб самі не запускайте, копій не видаляйте. ${ASK_ADMIN}`,
        warns: true,
      }
    : { title, text: 'Ремонт бази не завершено', action: `Терміново! Повторно не запускайте. ${ASK_ADMIN}` };
}

// Прибирання обслуговування перевіряє й архіви бази, зроблені перед ремонтом:
// сам крок цього не каже, лише код завершення.
const cleanupStep = (exitCode: unknown): Step =>
  exitCode === 41
    ? {
        title: 'Прибирання старих даних',
        text: 'Архів бази, зроблений перед ремонтом, не пройшов перевірку',
        meaning: 'Повернути базу з нього може не вийти.',
        action: `Старих копій не видаляйте. ${ASK_ADMIN}`,
      }
    : { title: 'Прибирання старих даних', text: 'Старі дані не прибрано', ...CLEANUP };

const servicesStep = (exitCode: unknown): Step => ({
  title: 'Запуск BRAVO',
  text: 'BRAVO могла не запуститися',
  ...(exitCode === 43
    ? { meaning: 'Базу після ремонту не підтверджено: служби могли лишити зупиненими навмисно.', action: `Терміново! Служб самі не запускайте. ${ASK_ADMIN}` }
    : { action: CHECK_SERVICES }),
  warns: true,
});

// Причини, які назвав 7-Zip: місце на диску тут ні до чого.
const COPY_FAILURES = new Map<string, string>([
  ['CloudPlaceholdersInSource', 'Частина файлів лежить лише в хмарі, тому BRAVO їх не копіює.'],
  ['CloudFilesProviderUnavailable', 'Частина файлів лежить лише в хмарі, тому BRAVO їх не копіює.'],
  ['SourcePathTooLong', 'Шлях до одного з файлів задовгий, тому BRAVO його не копіює.'],
  ['SourceFileLocked', 'Один із файлів зайнятий іншою програмою, тому BRAVO його не копіює.'],
  ['SourceAccessDenied', 'BRAVO не має доступу до одного з файлів.'],
]);

function copyStep(component: string, details: string, exitCode: unknown, warned: boolean): Step {
  const what = component === 'MODEL' ? 'бази (MODEL)' : component;
  const title = `Резервна копія ${what}`;
  if (warned) {
    // Єдине попередження цього кроку в Toolkit 5.3.
    return { title, text: `Резервна копія ${what}: незвичний розмір`, meaning: 'Копію створено, але її розмір помітно відрізняється від попередніх.', action: `Перевірте, чи дані на місці. ${ASK_ADMIN}`, warns: true };
  }
  const failure = COPY_FAILURES.get(/^\w+/.exec(details)?.[0] ?? '');
  if (failure) {
    return { title, text: `Резервну копію ${what} не створено`, meaning: failure, action: ASK_ADMIN };
  }
  // 41 і 42 — лише коли сам файл копії створено.
  if (exitCode === 41 || exitCode === 42) {
    return { ...EXIT_CODES.get(exitCode)!, title, text: `Резервна копія ${what} не пройшла перевірку`, meaning: 'Покладатися на неї не можна.' };
  }
  return {
    title,
    text: `Резервну копію ${what} не створено`,
    meaning: 'Цієї частини в новій копії немає.',
    action: `Перевірте місце на диску. Якщо його досить: ${askAdmin}`,
  };
}

// Передача BAZA на SFTP. details — «СТАТУС: пояснення» від BRAVO.BazaSync. У
// циклі буває кілька бід, а статус один, тож змінені файли шукаємо й у
// поясненні: зупинка через них — захист копії, а не збій зв'язку.
export const FILES_DIFFER_WORDS = ['MUTATION_VIOLATION', 'REMOTE_CONFLICT', 'AUDIT_DRIFT', 'змінено вже підтверджені файли', 'розбіжністю Full Audit', 'конфлікти з файлами'];
export const FILES_DIFFER = new RegExp(FILES_DIFFER_WORDS.join('|'));
const BAD_NAMES = /INCOMPATIBLE_NAME|несумісн\S+ (?:з SFTP )?імен/;

function bazaTransferStep(part: string, details: string): Step {
  const what = bazaPart(part);
  const title = `Синхронізація ${what} з хмарою`;
  if (FILES_DIFFER.test(details)) {
    return {
      title,
      text: `Синхронізацію ${what} з хмарою зупинено: файли відрізняються від уже переданих`,
      meaning: 'BRAVO береже передану копію від перезапису. Файли могли змінити навмисно, пошкодити або зашифрувати.',
      action: `Терміново: нічого не видаляйте й не перезаписуйте. ${ASK_ADMIN}`,
      warns: true,
    };
  }
  if (BAD_NAMES.test(details)) {
    return { title, text: 'Назва файла не підходить для хмари', meaning: `Такі файли ${what} у хмару не потрапляють.`, action: ASK_ADMIN, warns: true };
  }
  if (details.includes('буде передано наступним запуском')) {
    return { title, text: `Найновіші файли ${what} буде передано наступного разу`, action: 'Нічого не робіть.', warns: true };
  }
  if (/STATE_INVALID|STATE_NOT_INITIALIZED|RECONCILIATION_REQUIRED/.test(details)) {
    return { title, text: `Синхронізацію ${what} з хмарою не підтверджено`, meaning: 'BRAVO не може довести, що в хмару передано все.', action: `Нічого не видаляйте. ${ASK_ADMIN}` };
  }
  const text = `Не синхронізовано ${what} з хмарою`;
  const meaning = 'Нові файли могли не потрапити за межі сервера.';
  if (/^INCOMPLETE\b|не вдалося відкрити SFTP-сесію/.test(details)) {
    return { title, text, meaning, action: CHECK_SFTP };
  }
  // Перевірка стану причини не називає: «проблем: N».
  if (details === '' || TECHNICAL_NOTE.test(details)) {
    return {
      title,
      text: `Проблема із синхронізацією ${what} з хмарою`,
      meaning: 'Причини не названо: це може бути і зв’язок, і змінені файли.',
      action: `Нічого не видаляйте й не перезаписуйте. ${CHECK_SFTP}`,
    };
  }
  return { title, text, meaning, action: ASK_ADMIN };
}

// null — крок, якого ця версія не знає.
function stepOf({ name, status, details }: StageFacts, exitCode: unknown): Step | null {
  const known = STEPS.get(name);
  if (known) {
    return known;
  }
  switch (name) {
    case 'Середовище й цілісність інструментів':
      return environmentStep(details ?? '');
    case 'Перевірка вільного місця':
      return { title: DISK_TITLE, ...diskWords(details ?? ''), warns: true };
    case 'Контроль діапазонів ID':
      return rangeStep(details ?? '');
    case 'Перевірка розмірів .md':
      return fileSizeStep(details ?? '');
    case 'Попередження поза кроками':
      return otherWarnings(details ?? '');
    case 'Реставрація моделі':
      return repairStep(details ?? '');
    case 'Очистка старих даних/логів':
      return cleanupStep(exitCode);
    case 'Відновлення стану служб':
      return servicesStep(exitCode);
  }
  const archived = /^Архівація (\S+)$/.exec(name)?.[1];
  if (archived) {
    return copyStep(archived, details ?? '', exitCode, status === 'warning');
  }
  const local = /^Локальна синхронізація BAZA_(APP|WWW)$|^BAZA_(APP|WWW) \(локальна копія\)$/.exec(name);
  if (local) {
    const what = bazaPart(local[1] ?? local[2]);
    return {
      title: `Синхронізація ${what} на сервері`,
      text: `${what} на сервері синхронізовано не повністю`,
      meaning: 'Нових файлів може не бути в копії на сервері.',
      action: `Перевірте диск і чи файли на місці. Якщо так: ${askAdmin}`,
      warns: true,
    };
  }
  const sent = /^SFTP: BAZA_(APP|WWW)(?:\/BAZA_WWW)?$/.exec(name);
  if (sent) {
    return bazaTransferStep(sent[1], details ?? '');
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

// Для людини SFTP — це хмара. Так само читаються тексти, збережені раніше
// (причини ночей), і пояснення Toolkit, які видно поза подробицями.
const CLOUD_TERMS: [RegExp, string][] = [
  [/(переда(?:но|ти|чу|ча|чі)) на SFTP/g, '$1 в хмару'],
  [/на SFTP/g, 'в хмарі'],
  [/(для|до) SFTP/g, '$1 хмари'],
  [/SFTP не прийняв(?!\S)/g, 'хмара не прийняла'],
  [/^SFTP вимкнено/, 'Хмару вимкнено'],
  [/SFTP вимкнено/g, 'хмару вимкнено'],
  [/SFTP-(з[’']єднан[а-яіїєґ]*|сесі[а-яіїєґ]*)/gi, '$1 з хмарою'],
  [/SFTP-([а-яіїєґ'’]+)/gi, '$1 хмари'],
  [/((?:з[’']єднан|зв[’']яз|несумісн)[а-яіїєґ]*) (?:з|із|зі) SFTP/gi, '$1 з хмарою'],
  [/(?<![а-яіїєґ'’])(з|із|зі|від|без|після|біля|щодо) SFTP/gi, '$1 хмари'],
  [/(?<![а-яіїєґ'’])(через|про) SFTP/gi, '$1 хмару'],
  [/(?<![а-яіїєґ'’])(у|в|при) SFTP/gi, '$1 хмарі'],
  [/^SFTP/, 'Хмара'],
  [/SFTP/g, 'хмара'],
];
export function cloudTerms(text: string): string {
  const replaced = CLOUD_TERMS.reduce((result, [pattern, term]) => result.replace(pattern, term), text);
  return text.startsWith('SFTP') ? replaced.charAt(0).toUpperCase() + replaced.slice(1) : replaced;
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

// Крок, про який людина має знати: збій, зауваження або пропуск через обрив.
const isBad = ({ status, details }: StageFacts): boolean => status === 'error' || status === 'warning' || isBlocked({ status, details });
export const isBlocked = ({ status, details }: Pick<StageFacts, 'status' | 'details'>): boolean => status === 'skipped' && INTERRUPTED.test(details ?? '');

function stageWords(stage: StageFacts, exitCode: unknown): Words {
  const { name, status, details } = stage;
  const step = stepOf(stage, exitCode);
  if (isBlocked(stage) && !step?.warns) {
    return { text: `${step?.title ?? `Крок „${humanTerms(name)}“`}: не виконано`, meaning: `Причина: ${cloudTerms(humanTerms(details!))}.`, action: ASK_ADMIN };
  }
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

// Назва кроку стоїть поруч: у поясненні її не повторюємо.
const withoutTitle = (cause: string, title: string): string =>
  lowerFirst(cause.startsWith(title) ? cause.slice(title.length).replace(/^[:\s]+/, '') : cause);

export const viewStages = (details: Record<string, unknown>): StageView[] | null =>
  rawStages(details)?.map((stage) => {
    const step = stepOf(stage, details.exitCode);
    const view: StageView = {
      ...stage,
      name: humanTerms(stage.name),
      details: stage.details && humanTerms(stage.details),
      title: step?.title ?? humanTerms(stage.name),
    };
    if (isBad(stage)) {
      const { text: cause, meaning, action } = stageWords(stage, details.exitCode);
      // Причина з назвою файлу чи диска: сама назва кроку її не показує.
      const note = step?.warns ? withoutTitle(cause, step.title) : '';
      return { ...view, ...(note && { note }), meaning, action };
    }
    return view.details && !TECHNICAL_NOTE.test(view.details) ? { ...view, note: cloudTerms(view.details) } : view;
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

export const stageCause = (stage: StageView, exitCode: unknown): ProblemCause => ({
  code: causeCode(stage.name) || 'stage',
  ...stageWords(stage, exitCode),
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
      : { code: 'last', text: cloudTerms(humanMessage(message)), action: ASK_ADMIN };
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
    text: `Не перевірено: ${lowerFirst(stepOf(skipped, code)?.title ?? humanTerms(skipped.name))}`,
    ...(skipped.details && { meaning: `Причина: ${cloudTerms(humanTerms(skipped.details))}.` }),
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
          ? stageWords({ name: `Архівація ${component}`, status: 'error', details: reasonCode }, details.exitCode)
          : { text: 'Частину копії не створено', action: ASK_ADMIN }),
        tech: component ? `${component}: ${why}` : why,
      });
    }
  }
  if (Array.isArray(details.problems)) {
    for (const problem of details.problems.slice(0, MAX_ITEMS).map(text).filter(Boolean)) {
      add({ code: 'problems', ...diskWords(problem), tech: problem });
    }
  }
  if (isRecord(details.components)) {
    for (const [name, component] of Object.entries(details.components).slice(0, MAX_ITEMS)) {
      if (isRecord(component) && component.success === false) {
        const status = text(component.status);
        const why = [status, text(component.error)].filter(Boolean).join(': ');
        add({
          code: causeCode(name, status),
          ...stageWords({ name: `SFTP: ${name}`, status: 'error', details: why || 'без причини' }, details.exitCode),
          tech: `${name}: ${why || 'помилка'}`,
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
      add(stageCause(stage, details.exitCode));
    }
  }
  const blocked = stages.filter(isBlocked).map((stage) => stageCause(stage, details.exitCode));
  if (blocked.length > 0 && found.length === 0) {
    // Ключ лишається за кодом завершення: інакше взяте в роботу стало б новим.
    return [{ ...blocked[0], code: generalCause(loose).code }, ...blocked.slice(1)];
  }
  // Обрив терміновіший за решту зауважень.
  found.unshift(...blocked);
  return found.length > 0 ? found : [generalCause(loose)];
}

export const describeProblems = (payload: unknown): string[] => [...new Set(problemCauses(payload).map((cause) => cause.text))];

// Те саме словами Toolkit: шляхи, коди, назви кроків зі збоєм або зауваженням.
export function techLines(payload: unknown): string[] {
  const stages = rawStages(toLoosePayload(payload).details) ?? [];
  const lines = [
    ...problemCauses(payload).map(({ tech }) => tech ?? ''),
    ...stages.filter(isBad).map(stageTech),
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
  return sent ? 'BAZA синхронізовано з хмарою' : 'Синхронізацію BAZA виконано';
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
      return copy ?? cloudTerms(humanMessage(loose.message));
  }
}

// Стовпці екрана «Стан серверів», у порядку показу.
export const STATUS_COLUMNS: { key: StatusColumn; title: string; hint: string }[] = [
  { key: 'backup', title: 'Резервна копія', hint: 'чи є на сервері свіжа перевірена копія' },
  { key: 'sftp', title: 'Хмара', hint: 'чи передано копію поза сервер' },
  { key: 'smb', title: 'Мережева папка', hint: 'чи передано копію в мережеву папку' },
  { key: 'baza', title: 'Синхронізація BAZA', hint: 'чи синхронізовано файли BAZA на сервері й у хмарі' },
  { key: 'services', title: STEPS.get('Керовані служби')!.title, hint: 'чи працюють служби, які не вимкнено навмисно' },
  { key: 'disk', title: DISK_TITLE, hint: 'чи досить його для копій і роботи BRAVO' },
  { key: 'repair', title: 'Ремонт бази', hint: 'чи відремонтовано базу за останні 7 днів' },
  { key: 'fileSize', title: FILE_SIZE_TITLE, hint: 'чи не перевищують вони дозволеної межі' },
  { key: 'ids', title: 'Вільні ID', hint: 'перевірка інтервалів вільних ID, проблема, якщо заповнено більше 80%' },
  { key: 'logs', title: 'Журнали', hint: 'чи оброблено й збережено журнали програми' },
  { key: 'connection', title: 'Зв’язок', hint: 'чи озивається сервер' },
];

const CHECK_TASKS = `Перевірте, чи працює сервер і чи запускаються на ньому завдання BRAVO. Якщо так: ${askAdmin}`;
export const STATUS_WORDS = {
  ok: { text: 'Гаразд' },
  online: { text: 'Сервер на зв’язку' },
  offHours: { text: 'Вимкнено: сервер робочого часу', meaning: 'Це не збій: сервер вимикають на ніч і вихідні.' },
  off: { text: 'Вимкнено на цьому сервері' },
  servicesOff: { text: 'Усі служби вимкнено навмисно' },
  noData: { text: 'Немає даних', meaning: 'У збережених подіях немає жодного результату: етап ще не виконувався або вимкнений.' },
  // Дату додає fleetStatus.ts.
  stale: { text: 'Прострочено: свіжого результату немає', meaning: 'Останній результат був добрий, але вже застарів.', action: CHECK_TASKS },
  staleBaza: {
    text: 'Прострочено: свіжого результату немає',
    meaning: 'Останній результат був добрий, але вже застарів. Якщо синхронізацію BAZA вимкнули навмисно, це не збій.',
    action: CHECK_TASKS,
  },
  staleRepair: { text: 'Не виконано за 7 днів', meaning: 'Базу мають ремонтувати щотижня.', action: `Перегляньте журнал обслуговування на сервері. Якщо причини не видно: ${askAdmin}` },
} satisfies Record<string, Words>;

// Ремонт, який мав відбутися, але не почався. Решта пропусків («не
// заплановано», «вимкнено», уже виконано іншим запуском) — не проблема.
const REPAIR_NOT_NEEDED = /^не заплановано|^вимкнено|уже виконано|вже виконано|квота спожита|не потребує реставрації/;
const REPAIR_DELAYS: [RegExp, string][] = [
  [/^вікно закрилося/, 'Час, відведений на ремонт, скінчився раніше, ніж ремонт почався.'],
  [/^службу BRAVO не було зупинено/, 'BRAVO не зупинилася, а без цього ремонт не починається.'],
  [/ліміт поспіль-невдалих спроб/, 'Кілька ремонтів поспіль не вдалися, тож сама BRAVO нового не починає.'],
  [/state пошкоджено/, 'BRAVO не може прочитати запис про попередні ремонти, тож нового не починає.'],
];
export function delayedRepair(stage: StageView): ProblemCause | null {
  const why = stage.details ?? '';
  if (stage.status !== 'skipped' || isBlocked(stage) || REPAIR_NOT_NEEDED.test(why)) {
    return null;
  }
  return {
    code: stage.name,
    text: 'Запланований ремонт бази не відбувся',
    meaning: REPAIR_DELAYS.find(([pattern]) => pattern.test(why))?.[1] ?? 'Чому саме, видно в подробицях.',
    action: `Перегляньте журнал обслуговування на сервері. Якщо ремонт не відбудеться й наступного разу: ${askAdmin}`,
    tech: stageTech(stage),
  };
}

export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100;
  const units = n % 10;
  const word = tens > 10 && tens < 20 ? many : units === 1 ? one : units > 1 && units < 5 ? few : many;
  return `${n} ${word}`;
}

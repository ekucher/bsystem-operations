import { describe, expect, it } from 'vitest';
import { cloudTerms, describeProblems, eventTitle, humanMessage, humanTerms, problemCauses, viewStages } from './eventText.js';

const stage = (name: string, status: string, details: string | null = null) => ({ name, status, details, durationMs: 1000 });
const failure = (name: string, details: string | null = null, status = 'ERROR') =>
  problemCauses({ message: 'm', details: { stages: [stage(name, status, details)] } })[0];

// Кроки BRAVO-Toolkit 5.3: Archive, Maintenance, Health.
const KNOWN_STEPS = [
  'Перевірка вільного місця', 'Перевірка середовища', 'Перевірка складу джерел', 'Перевірка шляхів', 'Архівація MODEL', 'Архівація BLOG',
  'Локальна синхронізація BAZA_APP', 'Локальна синхронізація BAZA_WWW', 'SFTP: резервні копії', 'SFTP: BAZA_APP', 'SFTP: BAZA_WWW', 'SFTP: BAZA_APP/BAZA_WWW',
  'SMB', 'Копіювання архівів на NAS/SMB', 'Очищення старих журналів', 'Очищення старих backup generation', 'Перевірка резервних копій', 'Post-backup health', 'Notification',
  'Створення необхідних директорій', 'Міграція старих журналів', 'Зупинка служб', 'Реставрація моделі', 'Перевірка розмірів .md', 'Обробка trace і логів',
  'Trace: добовий архів і SFTP', 'Відновлення стану служб', 'Контроль діапазонів ID', 'Очистка старих даних/логів', 'Архівація після maintenance', 'Автоматичне вимкнення сервера',
  'Попередження поза кроками', 'Середовище й цілісність інструментів', 'Керовані служби', 'Локальні резервні копії', 'Відновлюваність (restore drill)',
  'BAZA_APP (локальна копія)', 'BAZA_WWW (локальна копія)', 'NAS/SMB', 'Сповіщення',
];

describe('словник кроків', () => {
  it.each(KNOWN_STEPS)('%s: зрозуміла назва, причина й порада без назви Toolkit', (name) => {
    for (const status of ['ERROR', 'WARN']) {
      const [view] = viewStages({ stages: [stage(name, status)] })!;
      const cause = failure(name, null, status);
      expect(view.title).not.toBe(name);
      expect(view.action).toBeTruthy();
      expect(view.action).not.toMatch(/: [А-ЯІЇЄҐ][а-яіїєґ]/);
      expect([view.title, view.action, view.meaning, cause.text, cause.meaning].join(' ')).not.toContain('SFTP');
      expect(cause.text).not.toMatch(/Toolkit|Крок „|trace|maintenance|backup|restore|\.md/i);
      expect(cause.code).toBe(name);
      expect(cause.tech).toContain(name);
    }
  });

  it('розмір файлів бази', () => {
    expect(failure('Перевірка розмірів .md', null, 'FAIL')).toEqual({
      code: 'Перевірка розмірів .md',
      text: 'Файл бази завеликий',
      meaning: 'Файл бази більший за дозволену межу. Який саме і наскільки, Монітор не знає.',
      action: 'Сьогодні знайдіть назву й розмір у журналі обслуговування на сервері та передайте адміністраторові BRAVO. Файл не видаляйте.',
      tech: 'крок «Перевірка розмірів .md», збій',
    });
  });

  it('пояснення залежить від подробиць', () => {
    expect(failure('Контроль діапазонів ID', 'перевищено поріг 90%: 2').text).toBe('Вільні ID закінчуються: заповнено більше 90%');
    expect(failure('Контроль діапазонів ID', "Файл контролю діапазонів ID не з'явився протягом 30 сек.").text).toBe('Інтервали вільних ID не перевірено');
    expect(failure('Попередження поза кроками', 'попереджень: 4 (див. журнал)').text).toBe('Є попередження (4)');
    expect(failure('Середовище й цілісність інструментів', 'порушено цілісність інструментів')).toMatchObject({ text: 'Змінено програми архівації або передачі', meaning: 'Можлива підміна.' });
    expect(failure('Середовище й цілісність інструментів', 'підтримка ОС: LegacyBestEffort', 'WARNING').text).toBe('Windows застаріла для BRAVO');
  });

  it('попередження не названо збоєм: частина копії є', () => {
    const cause = failure('Архівація MODEL', null, 'WARNING');
    expect(cause.text).toBe('Резервна копія бази (MODEL): незвичний розмір');
    expect(cause.meaning).not.toContain('немає');
  });

  it('служби: проблема, а не «не працює»', () => {
    expect(failure('Керовані служби')).toMatchObject({ text: 'Проблема зі службами BRAVO', action: 'Відкрийте вкладку „Служби BRAVO“. Якщо всі працюють, з’ясуйте, чому обірвалася робота BRAVO.' });
  });

  it('код завершення уточнює крок, ключ лишається за кроком', () => {
    const [copy, hash, disk, cleanup, services] = (
      [['Архівація BLOG', 41], ['Архівація BLOG', 42], ['Архівація BLOG', 40], ['Очистка старих даних/логів', 41], ['Відновлення стану служб', 43]] as const
    ).map(([name, exitCode]) => {
      const [cause] = problemCauses({ message: 'm', details: { exitCode, stages: [stage(name, 'ERROR')] } });
      expect(cause.code).toBe(name);
      return cause;
    });
    for (const broken of [copy, hash]) {
      expect(broken).toMatchObject({ text: 'Резервна копія BLOG не пройшла перевірку', meaning: 'Покладатися на неї не можна.', action: expect.stringContaining('Старих копій не видаляйте') });
    }
    expect(disk).toMatchObject({ text: 'Резервну копію BLOG не створено', action: expect.stringContaining('місце на диску') });
    expect(cleanup).toMatchObject({ text: 'Архів бази, зроблений перед ремонтом, не пройшов перевірку', action: expect.not.stringContaining('місце на диску') });
    expect(services.action).toContain('Служб самі не запускайте');
  });

  it.each(['SourceFileLocked', 'SourceAccessDenied', 'SourcePathTooLong', 'CloudFilesProviderUnavailable'])('%s: місце на диску ні до чого', (code) => {
    for (const details of [{ stages: [stage('Архівація MODEL', 'ERROR', code)] }, { componentReasons: [{ component: 'MODEL', reasonCode: code, reason: 'x' }] }]) {
      expect(problemCauses({ message: 'm', details: { exitCode: 40, ...details } })[0]).toMatchObject({ meaning: expect.stringMatching(/файл/), action: expect.not.stringContaining('місце') });
    }
  });

  it('невідомий крок і невідомий код кажуть, що вони невідомі', () => {
    expect(failure('Новий крок 7')).toMatchObject({ text: 'Крок „Новий крок 7“: збій', meaning: 'Монітор не знає цього кроку.', action: expect.stringContaining('адміністраторові BRAVO') });
    expect(problemCauses({ message: 'm', details: { exitCode: 99 } })).toEqual([
      { code: 'код 99', text: 'Невідомий результат', action: expect.stringContaining('адміністраторові BRAVO'), tech: 'код завершення 99' },
    ]);
    for (const name of ['constructor', '__proto__', 'toString']) {
      expect(viewStages({ stages: [stage(name, 'OK')] })![0].title).toBe(name);
    }
  });

  it('код 43 в обслуговуванні — це ремонт бази', () => {
    expect(describeProblems({ message: 'm', component: 'Maintenance', details: { exitCode: 43 } })).toEqual(['Ремонт бази не вдався']);
    expect(describeProblems({ message: 'm', component: 'Archive', details: { exitCode: 43 } })).toEqual(['Не вдалося відновити дані']);
  });

  it('пояснення пропуску показано, службові рядки — ні', () => {
    const notes = viewStages({ stages: [
      stage('Очищення старих журналів', 'SKIPPED', 'журналів старших за retention немає'),
      stage('Перевірка резервних копій', 'OK', 'Деталі записано у журнал.'),
      stage('Очищення старих журналів', 'OK', 'перевірте LOG для деталей'),
      stage('Керовані служби', 'OK', 'проблем: 1'),
    ] })!.map(({ note }) => note);
    expect(notes).toEqual(['журналів старших за строк зберігання немає', undefined, undefined, undefined]);
  });
});

describe('передача BAZA: статуси BRAVO.BazaSync', () => {
  const STOPPED = 'Синхронізацію BAZA з хмарою зупинено: файли відрізняються від уже переданих';
  const NOT_SENT = 'Не синхронізовано BAZA з хмарою';
  const NOT_PROVEN = 'Синхронізацію BAZA з хмарою не підтверджено';
  const BAD_NAME = 'Назва файла не підходить для хмари';
  // Статус, пояснення, текст, чи до місця порада про інтернет.
  const cases: [string, string, string, boolean][] = [
    ['MUTATION_VIOLATION', 'змінено вже підтверджені файли: 2 (напр.: a.dat) — перезапис заборонено MutationPolicy', STOPPED, false],
    ['MUTATION_VIOLATION', '', STOPPED, false],
    ['REMOTE_CONFLICT', '1 кандидат(ів) конфліктують з уже наявними remote-файлами іншого розміру', STOPPED, false],
    ['AUDIT_DRIFT', "1 шлях(ів) з нерозв'язаним Full Audit drift-вердиктом", STOPPED, false],
    ['INCOMPLETE', 'змінено вже підтверджені файли: 2 (напр.: a.dat); не передано файлів: 1 (напр.: b: timeout)', STOPPED, false],
    ['INCOMPLETE', 'не передано файлів: 1 (напр.: b: timeout); також шляхи з розбіжністю Full Audit: 1', STOPPED, false],
    ['INCOMPATIBLE_NAME', '1 кандидат(ів) не передано через несумісні з SFTP імена; також конфлікти з файлами іншого розміру на SFTP: 1', STOPPED, false],
    ['INCOMPATIBLE_NAME', '1 кандидат(ів) не передано через несумісні з SFTP імена', BAD_NAME, false],
    ['INCOMPLETE', 'не передано файлів: 1 (напр.: b: timeout)', NOT_SENT, true],
    ['ERROR', 'не вдалося відкрити SFTP-сесію або виконати синхронізацію BAZA_APP: timeout', NOT_SENT, true],
    ['ERROR', 'не вдалося отримати lock синхронізації для BAZA_APP', NOT_SENT, false],
    ['STATE_INVALID', 'стан BAZA пошкоджено або несумісний', NOT_PROVEN, false],
    ['STATE_NOT_INITIALIZED', '', NOT_PROVEN, false],
    ['RECONCILIATION_REQUIRED', '', NOT_PROVEN, false],
    ['LEGACY_FAILED', '', NOT_SENT, false],
    ['НОВИЙ_СТАТУС', '', NOT_SENT, false],
    ['', '', NOT_SENT, false],
  ];

  it.each(cases)('%s: %s', (status, error, text, network) => {
    // Окреме завдання SyncBAZA і нічна копія: той самий статус у різних місцях.
    const [own] = problemCauses({ message: 'm', details: { syncBaza: true, exitCode: 50, components: { BAZA_APP: { success: false, status, error } } } });
    expect(own.text).toBe(text);
    expect(own.action!.includes('інтернет')).toBe(network);
    expect(own.action).toContain('адміністраторові BRAVO');
    expect(own.code).toBe(status ? `BAZA_APP:${status}` : 'BAZA_APP');
    if (status) {
      const night = failure('SFTP: BAZA_APP', `${status}: ${error}`);
      expect(night).toMatchObject({ code: 'SFTP: BAZA_APP', text, action: own.action });
    }
    if (text === STOPPED) {
      expect(own.action).toMatch(/^Терміново: нічого не видаляйте й не перезаписуйте\. Натисніть/);
    }
  });

  it('перевірка стану причини не називає — порада не відкидає жодної', () => {
    expect(failure('SFTP: BAZA_WWW', 'проблем: 1')).toMatchObject({
      text: 'Проблема із синхронізацією BAZA WWW з хмарою',
      meaning: 'Причини не названо: це може бути і зв’язок, і змінені файли.',
      action: expect.stringMatching(/^Нічого не видаляйте й не перезаписуйте\. Перевірте інтернет/),
    });
  });

  it('нічна копія: попередження', () => {
    expect(failure('SFTP: BAZA_APP', "сумісні об'єкти синхронізовано; несумісних імен: 2", 'WARNING').text).toBe(BAD_NAME);
    expect(failure('SFTP: BAZA_APP', "об'єкти знімка синхронізовано; нові під час синхронізації буде передано наступним запуском", 'WARNING').action).toBe('Нічого не робіть.');
  });
});

describe('обірваний ремонт бази', () => {
  // Maintenance 5.3: крок пропущено, код 10.
  const SKIPPED = stage('Реставрація моделі', 'SKIPPED', 'не розпочато: попередню реставрацію обірвано, MODEL не підтверджено (OPERATIONS.md, код 43)');
  const words = {
    text: 'Попередній ремонт бази обірвався',
    meaning: 'Чи справна база, не підтверджено. Нового ремонту BRAVO не починає.',
    action: expect.stringMatching(/^Терміново! Ремонту повторно не запускайте, служб самі не запускайте, копій не видаляйте\. Натисніть/),
  };
  const causes = (stages: object[], exitCode = 10) => problemCauses({ message: 'm', component: 'Maintenance', details: { exitCode, stages } });

  it('це причина, і вона перша', () => {
    expect(causes([SKIPPED])).toEqual([{ code: 'код 10', ...words, tech: expect.stringContaining('MODEL не підтверджено') }]);
    const withOthers = causes([SKIPPED, stage('Попередження поза кроками', 'WARN', 'попереджень: 2')]);
    expect(withOthers.map(({ text }) => text)).toEqual([words.text, 'Є попередження (2)']);
    expect(withOthers[0]).toMatchObject(words);
    expect(causes([{ ...SKIPPED, status: 'FAIL' }], 43)[0]).toMatchObject({ code: 'Реставрація моделі', ...words });
  });

  it('крок має пораду, тож на екрані розгорнутий', () => {
    expect(viewStages({ stages: [SKIPPED] })![0]).toMatchObject({ status: 'skipped', title: 'Ремонт бази', meaning: words.meaning, action: words.action });
  });

  it('звичайний пропуск причиною не є', () => {
    const planned = stage('Реставрація моделі', 'SKIPPED', 'не заплановано на цей запуск');
    expect(causes([planned])).toMatchObject([{ code: 'код 10', text: 'Виконано, є попередження' }]);
    expect(viewStages({ stages: [planned] })![0]).toMatchObject({ note: 'не заплановано на цей запуск' });
    expect(viewStages({ stages: [planned] })![0].action).toBeUndefined();
  });
});

describe('рядок події', () => {
  const copy = (status: string, extra: object = {}) => ({ message: 'm', component: 'Archive', details: { status, publishedComponentCount: 2, enabledComponentCount: 2, ...extra } });
  const health = (stages: object[], extra: object = {}) => ({ message: 'm', component: 'Health', details: { stages, exitCode: 10, ...extra } });
  const seven = Array.from({ length: 7 }, () => stage('Керовані служби', 'OK'));

  it('успіх нічної копії та копії BAZA читаються по-різному', () => {
    expect(eventTitle('backup', 'ok', copy('COMPLETE'))).toBe('Повна копія, частин 2 з 2');
    expect(eventTitle('baza', 'ok', { message: 'm', details: { syncBaza: true, components: { BAZA_APP: { success: true } } } })).toBe('BAZA синхронізовано з хмарою');
    expect(eventTitle('baza', 'ok', { message: 'm', details: { syncBaza: true } })).toBe('Синхронізацію BAZA виконано');
  });

  it('місце на диску: диск, вільно й потрібно; старі версії — що відомо', () => {
    const cause = (details: string | null) => failure('Перевірка вільного місця', details, 'FAIL');
    const one = cause('недостатньо місця: D: вільно 5,00 ГБ із 1\u00a0200,00 ГБ, потрібно 20,00 ГБ');
    expect(one).toMatchObject({ text: 'Замало місця на диску D: вільно 5,00 ГБ із 1\u00a0200,00 ГБ', meaning: 'BRAVO потрібно щонайменше 20,00 ГБ.' });
    expect(cause('мало місця: C: вільно 18,00 ГБ із 200,00 ГБ, потрібно 20,00 ГБ; D: вільно 1,00 ГБ із 50,00 ГБ, потрібно 5,00 ГБ; E: не перевірено'))
      .toMatchObject({ text: 'Замало місця на диску C: вільно 18,00 ГБ із 200,00 ГБ; D: вільно 1,00 ГБ із 50,00 ГБ', meaning: 'BRAVO потрібно щонайменше C: 20,00 ГБ, D: 5,00 ГБ. Не перевірено: E:.' });
    expect(cause('місце не перевірено: D: не перевірено').text).toBe('Місце не перевірено: D:');
    expect(cause('місце не перевірено').text).toBe('Місце не перевірено');
    // Копіювання 5.3.0 надсилає problems: недоступний диск — не нестача місця.
    const problem = (text: string) => describeProblems({ message: 'x', details: { problems: [text] } })[0];
    expect(problem('D:\\LIMS\\ARC: AccessUnavailable')).toBe('Місце не перевірено: D:');
    expect(problem('d:\\LIMS: CapacityUndetermined')).toBe('Місце не перевірено: D:');
    expect(problem('\\\\server\\share: VolumeResolutionFailed')).toBe('Місце не перевірено');
    expect(problem('D:\\LIMS: BelowFallbackFloorNoEstimate')).toBe('Замало місця на диску D:');
    // Копіювання 5.3.0: шлях і код причини; обслуговування — без подробиць.
    expect(cause('Недостатньо вільного місця або не вдалося перевірити локальні диски: D:\\LIMS\\ARC: EstimatedRequirementNotMet').text).toBe('Замало місця на диску D:');
    for (const unknown of [null, 'недостатньо місця']) expect(cause(unknown)).toMatchObject({ text: 'Замало місця на диску', meaning: expect.stringContaining('сервер не передав') });
    expect(one.code).toBe(cause(null).code);
  });

  it('завеликий файл бази названо; без пояснення від старої версії — загальний текст', () => {
    const cause = (details?: string) => failure('Перевірка розмірів .md', details, 'FAIL');
    const one = cause('DB\\KZPpat.md: 1,64 ГБ; межа: 1,50 ГБ');
    expect(one).toMatchObject({ text: 'Файл бази завеликий: KZPpat.md — 1,64 ГБ', meaning: 'Дозволена межа — 1,50 ГБ.' });
    expect(cause('A.md: 3,00 ГБ; B.md: 2,00 ГБ; C.md: 1,90 ГБ; ще файлів: 2; межа: 1,50 ГБ').text)
      .toBe('Завеликі файли бази: A.md — 3,00 ГБ, B.md — 2,00 ГБ, C.md — 1,90 ГБ і ще 2');
    // Пояснення обрізано перед межею; назва задовга для заголовка.
    expect(cause('A.md: 3,00 ГБ; B.m')).toMatchObject({ text: 'Файл бази завеликий: A.md — 3,00 ГБ', meaning: 'Розмір більший за дозволену межу.' });
    expect(cause(`${'д'.repeat(200)}.md: 3,00 ГБ; межа: 1,50 ГБ`).text).toBe(`Файл бази завеликий: ${'д'.repeat(56)}….md — 3,00 ГБ`);
    for (const unknown of [undefined, 'щось інше', 'межа: 1,50 ГБ']) expect(cause(unknown).text).toBe('Файл бази завеликий');
    // «Взяти в роботу» тримається на коді: від файлу й розміру він не залежить.
    expect(one.code).toBe(cause().code);
  });

  it('крок у картці сервера називає файл і диск', () => {
    const [file, disk, other] = viewStages({ stages: [
      stage('Перевірка розмірів .md', 'FAIL', 'DB\\A.md: 1,64 ГБ; межа: 1,50 ГБ'), stage('Перевірка вільного місця', 'FAIL', null), stage('Зупинка служб', 'FAIL')] })!;
    expect(file).toMatchObject({ title: 'Розмір файлів бази', note: 'файл бази завеликий: A.md — 1,64 ГБ', meaning: 'Дозволена межа — 1,50 ГБ.' });
    expect(disk!.note).toBe('замало місця на диску');
    const [logs] = viewStages({ stages: [stage('Обробка trace і логів', 'WARN', 'x')] })!;
    expect(logs).toMatchObject({ title: 'Журнали програми', note: 'не оброблено' });
    expect(other).not.toHaveProperty('note');
  });

  it('збої називають причину', () => {
    expect(eventTitle('maintenance', 'error', { message: 'Обслуговування завершено: ERROR', details: { stages: [stage('Перевірка розмірів .md', 'FAIL'), stage('Зупинка служб', 'FAIL')] } }))
      .toBe('Файл бази завеликий (і ще 1)');
    expect(eventTitle('backup', 'error', copy('FAILED', { exitCode: 40, stages: [stage('Архівація BLOG', 'ERROR')] }))).toBe('Копію не створено. Резервну копію BLOG не створено');
    expect(eventTitle('backup', 'error', copy('INCOMPLETE', { statusReasonCode: 'InterruptedRestore', exitCode: 43 })))
      .toBe('Копія неповна: перед нею обірвалося відновлення даних. Для відновлення візьміть іншу копію.');
    expect(eventTitle('backup', 'skipped', { message: 'm', details: { earlyTermination: true, exitCode: 20 } })).toBe('Не запускалося: ще тривала інша робота BRAVO');
  });

  it('перевірка стану', () => {
    expect(eventTitle('health', 'ok', health(seven, { logWarningCount: 3 }))).toBe('Пройдено 7 з 7. У журналі попереджень: 3');
    expect(eventTitle('health', 'ok', health(seven, { logWarningCount: 0 }))).toBe('Пройдено 7 з 7');
    const skipped = health([...seven, stage('SFTP: резервні копії', 'SKIPPED', 'відкладено: WinSCP зайнятий іншою операцією')]);
    expect(eventTitle('health', 'ok', skipped)).toBe('Пройдено 7 з 8, пропущено 1');
    expect(eventTitle('health', 'warning', skipped)).toBe('Не перевірено: копія в хмарі');
    expect(problemCauses(skipped)[0]).toMatchObject({ code: 'код 10', meaning: 'Причина: відкладено: WinSCP зайнятий іншою операцією.' });
  });
});

describe('слова Toolkit', () => {
  it.each([
    ['Health-перевірка успішна', 'Перевірка стану успішна'],
    ['Виявлено 2 проблем(и) під час Health-перевірки', 'Виявлено 2 проблем(и) під час перевірки стану'],
    ['результат Health перекривається ToolIntegrityViolation', 'результат перевірки стану перекривається ToolIntegrityViolation'],
    ['Прогін BRAVO_ARCHIV завершився без зведення generation', 'Прогін BRAVO_ARCHIV завершився без підсумку копії'],
    ['Generation 20260101_230000: COMPLETE, прогін УСПІШНО', 'Копія 20260101_230000: повна, прогін УСПІШНО'],
  ])('%s', (raw, shown) => expect(humanMessage(raw)).toBe(shown));

  it.each([
    ['Збій копії на SFTP', 'Збій копії в хмарі'],
    ['Копію не передано на SFTP', 'Копію не передано в хмару'],
    ['Назва файла не підходить для SFTP', 'Назва файла не підходить для хмари'],
    ['SFTP вимкнено', 'Хмару вимкнено'],
    ['дат: 1; передано на SFTP: 2', 'дат: 1; передано в хмару: 2'],
    ['Збій копії в хмарі', 'Збій копії в хмарі'],
    ["немає з'єднання з SFTP", "немає з'єднання з хмарою"],
    ['несумісні з SFTP імена', 'несумісні з хмарою імена'],
    ['завантажено з SFTP', 'завантажено з хмари'],
    ['копія через SFTP', 'копія через хмару'],
    ['не вдалося відкрити SFTP-сесію', 'не вдалося відкрити сесію з хмарою'],
    ["Перевірка SFTP-з'єднання", "Перевірка з'єднання з хмарою"],
    ['SFTP-каталог недоступний', 'Каталог хмари недоступний'],
  ])('SFTP для людини — хмара: %s', (raw, shown) => expect(cloudTerms(raw)).toBe(shown));

  it('SFTP у поясненні кроку — лише в подробицях', () => {
    const [view] = viewStages({ stages: [stage('Trace: добовий архів і SFTP', 'OK', 'дат: 1; передано на SFTP: 2')] })!;
    expect(view).toMatchObject({ note: 'дат: 1; передано в хмару: 2', details: 'дат: 1; передано на SFTP: 2' });
  });

  it('назви етапів', () => {
    expect(humanTerms('Очищення старих backup generation')).toBe('Очищення старих копій');
    expect(humanTerms('SFTP: резервні копії')).toBe('SFTP: резервні копії');
  });
});

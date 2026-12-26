import { describe, expect, it } from 'vitest';
import { describeProblems, eventTitle, humanMessage, humanTerms, problemCauses, viewStages } from './eventText.js';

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
    expect(failure('Контроль діапазонів ID', 'перевищено поріг 90%: 2').text).toBe('Вільні номери записів закінчуються');
    expect(failure('Контроль діапазонів ID', "Файл контролю діапазонів ID не з'явився протягом 30 сек.").text).toBe('Запас номерів записів не перевірено');
    expect(failure('Попередження поза кроками', 'попереджень: 4 (див. журнал)').text).toBe('Є попередження (4)');
    expect(failure('Середовище й цілісність інструментів', 'порушено цілісність інструментів')).toMatchObject({ text: 'Змінено програми архівації або передачі', meaning: 'Можлива підміна.' });
    expect(failure('Середовище й цілісність інструментів', 'підтримка ОС: LegacyBestEffort', 'WARNING').text).toBe('Windows застаріла для BRAVO');
  });

  it('попередження не названо збоєм: частина копії є', () => {
    const cause = failure('Архівація MODEL', null, 'WARNING');
    expect(cause.text).toBe('Резервна копія бази (MODEL): є зауваження');
    expect(cause.meaning).not.toContain('немає');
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

describe('рядок події', () => {
  const copy = (status: string, extra: object = {}) => ({ message: 'm', component: 'Archive', details: { status, publishedComponentCount: 2, enabledComponentCount: 2, ...extra } });
  const health = (stages: object[], extra: object = {}) => ({ message: 'm', component: 'Health', details: { stages, exitCode: 10, ...extra } });
  const seven = Array.from({ length: 7 }, () => stage('Керовані служби', 'OK'));

  it('успіх нічної копії та копії BAZA читаються по-різному', () => {
    expect(eventTitle('backup', 'ok', copy('COMPLETE'))).toBe('Повна копія, частин 2 з 2');
    expect(eventTitle('baza', 'ok', { message: 'm', details: { syncBaza: true, components: { BAZA_APP: { success: true } } } })).toBe('Резервну копію BAZA передано');
    expect(eventTitle('baza', 'ok', { message: 'm', details: { syncBaza: true } })).toBe('Синхронізацію BAZA виконано');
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
    expect(eventTitle('health', 'warning', skipped)).toBe('Не перевірено: копія на SFTP');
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

  it('назви етапів', () => {
    expect(humanTerms('Очищення старих backup generation')).toBe('Очищення старих копій');
    expect(humanTerms('SFTP: резервні копії')).toBe('SFTP: резервні копії');
  });
});

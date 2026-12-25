import { describe, expect, it } from 'vitest';
import { detailLabel, formatDetailValue, formatDuration, humanMessage, humanTerms } from './labels';

describe('formatDuration', () => {
  it.each([
    [0, '0 с'],
    [400, '0,4 с'],
    [1500, '1,5 с'],
    [9940, '9,9 с'],
    [9960, '10 с'],
    [41_000, '41 с'],
    [59_900, '1 хв'],
    [60_000, '1 хв'],
    [125_000, '2 хв 5 с'],
    [3_599_000, '59 хв 59 с'],
    [3_600_000, '1 год'],
    [3_840_000, '1 год 4 хв'],
  ])('%d мс → %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, '60000', undefined, null])('не тривалість (%s) → прочерк', (value) => {
    expect(formatDuration(value)).toBe('—');
  });

  it('поле деталей durationMs показується тією самою функцією', () => {
    expect(formatDetailValue('durationMs', 3_840_000)).toBe('1 год 4 хв');
    expect(formatDetailValue('durationMs', 'довго')).toBe('—');
    expect(formatDetailValue('durationMs', null)).toBe('—');
  });
});

describe('словник на екрані', () => {
  it.each([
    ['Health-перевірка успішна', 'Перевірка стану успішна'],
    ['Health-перевірку завершено успішно', 'Перевірку стану завершено успішно'],
    ['Виявлено 2 проблем(и) під час Health-перевірки', 'Виявлено 2 проблем(и) під час перевірки стану'],
    [
      'Health-перевірки без issue, але журнал має попереджень: 1 (код завершення 10)',
      'Перевірки стану без проблем, але журнал має попереджень: 1 (код завершення 10)',
    ],
    [
      'результат Health перекривається ToolIntegrityViolation',
      'результат перевірки стану перекривається ToolIntegrityViolation',
    ],
    [
      'Прогін BRAVO_ARCHIV завершився без зведення generation (код завершення 30 / InvalidConfiguration)',
      'Прогін BRAVO_ARCHIV завершився без підсумку копії (код завершення 30 / InvalidConfiguration)',
    ],
    [
      'Generation 20260101_230000: COMPLETE, прогін УСПІШНО (опубліковано 3 з 3, код завершення 0)',
      'Копія 20260101_230000: повна, прогін УСПІШНО (опубліковано 3 з 3, код завершення 0)',
    ],
  ])('%s', (raw, shown) => {
    expect(humanMessage(raw)).toBe(shown);
  });

  it('назви етапів і поле ідентифікатора', () => {
    expect(humanTerms('Очищення старих backup generation')).toBe('Очищення старих копій');
    expect(humanTerms('SFTP: резервні копії')).toBe('SFTP: резервні копії');
    expect(detailLabel('generationId')).toBe('ID копії');
  });
});

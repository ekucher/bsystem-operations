import { describe, expect, it } from 'vitest';
import { formatDetailValue, formatDuration } from './labels';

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

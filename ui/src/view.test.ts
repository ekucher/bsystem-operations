import { describe, expect, it } from 'vitest';
import { arrange, DEFAULTS, hiddenColumns, readView } from './view';

describe('налаштування вигляду', () => {
  it('порожньо — усі типові; хибне поле стає типовим, решта лишається', () => {
    expect(readView({})).toEqual(DEFAULTS);
    expect(readView({ startPage: 'wall', overviewSort: 'name', overviewStats: 'yes', statusHidden: ['disk', 5, 'disk'], statusOrder: 'x', future: 1 }))
      .toEqual({ ...DEFAULTS, overviewSort: 'name', statusHidden: ['disk'] });
    expect(readView({ statusOrder: Array.from({ length: 80 }, (_, i) => `k${i}`) }).statusOrder).toHaveLength(50);
  });

  it('новий стовпець — у кінці, зниклий не заважає; усі разом не ховаються', () => {
    const columns = [{ key: 'a' }, { key: 'b' }, { key: 'new' }];
    expect(arrange(columns, ['gone', 'b', 'a']).map((c) => c.key)).toEqual(['b', 'a', 'new']);
    expect([...hiddenColumns(columns, ['b', 'gone'])]).toEqual(['b', 'gone']);
    expect(hiddenColumns(columns, ['a', 'b', 'new']).size).toBe(0);
  });
});

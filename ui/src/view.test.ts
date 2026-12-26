import { afterEach, describe, expect, it, vi } from 'vitest';
import { arrange, clearView, DEFAULTS, hiddenColumns, readView, saveView, viewKey } from './view';

const put = (name: string, raw: string) => localStorage.setItem(viewKey(name), raw);
const raw = (name: string) => JSON.parse(localStorage.getItem(viewKey(name))!) as Record<string, unknown>;

describe('налаштування вигляду', () => {
  afterEach(() => vi.restoreAllMocks());

  it('порожньо, не JSON, null чи масив — усі типові', () => {
    expect(readView('a')).toEqual(DEFAULTS);
    for (const bad of ['{', 'null', '[1]', '7', '"status"']) {
      put('a', bad);
      expect(readView('a')).toEqual(DEFAULTS);
    }
  });

  it('хибне поле стає типовим, решта лишається', () => {
    put('a', JSON.stringify({ startPage: 'wall', overviewSort: 'name', overviewStats: 'yes', statusHidden: ['disk', 5, 'disk'], statusOrder: 'x' }));
    expect(readView('a')).toEqual({ ...DEFAULTS, overviewSort: 'name', statusHidden: ['disk'] });
    put('a', JSON.stringify({ statusOrder: Array.from({ length: 80 }, (_, i) => `k${i}`) }));
    expect(readView('a').statusOrder).toHaveLength(50);
  });

  it('пише лише зміни; невідоме поле й запис іншої вкладки лишаються', () => {
    put('a', JSON.stringify({ future: 1 }));
    saveView('a', { overviewStats: true });
    put('a', JSON.stringify({ ...raw('a'), statusSort: 'name' }));
    saveView('a', { startPage: 'status' });
    expect(raw('a')).toEqual({ future: 1, overviewStats: true, statusSort: 'name', startPage: 'status' });
  });

  it('два входи не змішуються; типові прибирають лише свій ключ', () => {
    saveView('a', { startPage: 'status' });
    saveView('b', { overviewGroups: false });
    expect(readView('a').overviewGroups).toBe(true);
    expect(readView('b').startPage).toBe('overview');
    clearView('a');
    expect(localStorage.getItem(viewKey('a'))).toBeNull();
    expect(readView('b').overviewGroups).toBe(false);
  });

  it('браузер не записав — вигляд діє, винятку немає', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(saveView('full', { statusSort: 'name' })).toBe(false);
    expect(readView('full').statusSort).toBe('name');
    spy.mockRestore();
    expect(saveView('full', { startPage: 'status' })).toBe(true);
    expect(raw('full')).toEqual({ statusSort: 'name', startPage: 'status' });
  });

  it('новий стовпець — у кінці, зниклий не заважає; усі разом не ховаються', () => {
    const columns = [{ key: 'a' }, { key: 'b' }, { key: 'new' }];
    expect(arrange(columns, ['gone', 'b', 'a']).map((c) => c.key)).toEqual(['b', 'a', 'new']);
    expect([...hiddenColumns(columns, ['b', 'gone'])]).toEqual(['b', 'gone']);
    expect(hiddenColumns(columns, ['a', 'b', 'new']).size).toBe(0);
  });
});

// Знахідки живого випробування 1.1: людина не повинна подумати, що копія є, коли її немає.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { allReasons, rerunFailed, shownReasons } from '../fleet';
import { nightAwaited, nightOf } from '../fmt';
import { eventMessage } from '../labels';
import { noneText, offText } from '../progress';
import { card, fleetNights, overview, server } from '../testData';
import type { AttentionReason, MonitorServer, NightCell, Overview, ServerCard } from '../types';
import { newestVersion } from '../version';

const NOW = '2026-12-26T07:10:00.000Z';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const crit = (key: string, text: string, at: string | null = null): AttentionReason => ({ key, level: 'critical', text, at });
const warn = (key: string, text: string, at: string | null = null): AttentionReason => ({ key, level: 'warning', text, at });
const OVERDUE = crit('backup:overdue', 'Копію прострочено: остання успішна 18.12, 23:30', '2026-12-18T21:30:00.000Z');
const UPKEEP = warn('stale:maintenance', 'Обслуговування: ще не надходило');
const keys = (list: AttentionReason[]) => list.map((a) => a.key);
const stale = (attention: AttentionReason[]): MonitorServer => server({
  id: 'a', institution_name: 'Мовчун', group: 'action', attention, copies: { ...server().copies, fresh: false, localOkAt: '2026-12-18T21:30:00.000Z' },
});
// Копія о 01:00 вдалася, повторний запуск о 03:00 тієї ж ночі впав.
const rerun = server({
  id: 'r', institution_name: 'Зоря', group: 'action', attention: [crit('backup:failed:Архівація MODEL', 'Резервна копія: немає місця', '2026-12-26T01:00:00.000Z')],
  copies: { ...server().copies, fresh: false, localOkAt: '2026-12-25T23:00:00.000Z' },
});

function install(data: Overview, own: (url: string) => Promise<Response> | undefined = () => undefined) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const answer = own(url);
    if (answer) return answer;
    if (url.includes('/admin/notifications')) return json({ notifications: [], nextBefore: null });
    if (url.endsWith('/auth/me')) return json({ username: 'admin', role: 'admin' });
    if (url === '/api/v1/admin/servers') return json(data);
    if (url.startsWith('/api/v1/admin/fleet/nights')) return json(fleetNights(data.servers.map((s) => s.id), 'OO'));
    throw new Error(`Unhandled fetch in test: ${url}`);
  }));
}
const cardOf = (s: MonitorServer, patch: Partial<ServerCard> = {}) => (url: string) => (url.endsWith(`/servers/${s.id}`) ? Promise.resolve(json(card(s, patch))) : undefined);

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) }); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('прострочена копія', () => {
  it('ховається лише за збоєм створення копії', () => {
    expect(keys(shownReasons(stale([OVERDUE, UPKEEP])))).toEqual(['backup:overdue', 'stale:maintenance']);
    expect(keys(shownReasons(stale([crit('service:X', 'Служба X: зупинена'), OVERDUE])))).toEqual(['backup:overdue', 'service:X']);
    expect(keys(shownReasons(stale([warn('backup:last', 'Попередження'), OVERDUE])))).toEqual(['backup:overdue', 'backup:last']);
    expect(keys(shownReasons(stale([OVERDUE, crit('backup:failed:x', 'причина')])))).toEqual(['backup:failed:x']);
    // Зв'язок зник годину тому, а копії немає 5 днів: видно обидві причини, копія перша.
    for (const key of ['offline', 'backup:Post-backup health']) {
      expect(keys(shownReasons(stale([crit(key, 'причина'), OVERDUE])))).toEqual(['backup:overdue', key]);
    }
    expect(keys(allReasons(stale([crit('service:X', 'x'), crit('offline', 'y'), OVERDUE])))).toEqual(['backup:overdue', 'offline', 'service:X']);
  });

  it('рядок: прострочення першим, значок копії — помилка', async () => {
    install(overview([stale([OVERDUE, UPKEEP])]), (url) => (url.includes('/fleet/nights') ? Promise.resolve(json(fleetNights(['a'], 'ON'))) : undefined));
    render(<App />);
    await screen.findByText(OVERDUE.text);
    expect(document.querySelector('.row-reasons li')).toHaveTextContent(OVERDUE.text);
    expect(document.querySelector('.run-line .run-error')).toBeInTheDocument();
    expect(document.querySelector('.run-line')).toHaveTextContent('свіжої немає');
  });

  it('картка й настінний екран називають її', async () => {
    const s = stale([crit('service:X', 'Служба X: зупинена'), OVERDUE]);
    install(overview([s]), cardOf(s));
    window.location.hash = '#/server/a';
    const page = render(<App />);
    expect(await screen.findByText(/^Свіжої копії немає 7 днів/)).toBeInTheDocument();
    expect(screen.getByText(OVERDUE.text)).toBeInTheDocument();
    page.unmount();
    window.location.hash = '#/wall';
    render(<App />);
    expect(await screen.findByText(OVERDUE.text)).toBeInTheDocument();
  });
});

describe('копія за ніч є, а пізніший запуск упав', () => {
  it('огляд пояснює розбіжність і не рахує сервер як давно без копії', async () => {
    install(overview([rerun, server({ id: 'g' })]));
    render(<App />);
    const summary = (await screen.findByRole('heading', { level: 1 })).closest('section')!;
    expect(summary).toHaveTextContent('Копія за ніч є, але останній запуск не вдався: Зоря.');
    expect(summary).not.toHaveTextContent('Найдовше без копії');
    expect(document.querySelector('.row-copy')).toHaveTextContent('Копія за ніч є, але останній запуск не вдався');
  });

  it('картка каже те саме; інша ніч — інші слова', async () => {
    const refused = { ...rerun, copies: { ...rerun.copies, sftp: { state: 'failed' as const, at: '2026-12-25T23:00:00.000Z' } } };
    install(overview([refused]), cardOf(refused, { lastAttempt: { ...card(rerun).lastBackup!, outcome: 'failed', sftp: 'failed' } }));
    window.location.hash = '#/server/r';
    render(<App />);
    expect(await screen.findByText('Копія за ніч є, але останній запуск не вдався')).toBeInTheDocument();
    expect(screen.queryByText(/цю копію не прийнято/)).not.toBeInTheDocument();
    // «Про сервер» показує поточний стан місць, а не стан останньої вдалої копії.
    fireEvent.click(screen.getByRole('tab', { name: /Про сервер/ }));
    expect(await screen.findByText(/цю копію не прийнято/)).toBeInTheDocument();
    expect(rerunFailed({ ...rerun, copies: { ...rerun.copies, localOkAt: '2026-12-25T01:00:00.000Z' } })).toBe(false);
    expect(rerunFailed({ ...rerun, attention: [...rerun.attention, OVERDUE] })).toBe(false);
  });

  it('справді прострочений сервер лишається в «Найдовше без копії»', async () => {
    const fresh = server({ id: 'n', institution_name: 'Новий', group: 'review', attention: [warn('backup:first', 'Чекаємо')], copies: { ...server().copies, fresh: false, localOkAt: null } });
    install(overview([rerun, fresh, stale([OVERDUE])]));
    render(<App />);
    expect((await screen.findByText(/Найдовше без копії/)).closest('p')).toHaveTextContent('Мовчун, 7 днів 9 год');
  });
});

describe('тексти для оператора', () => {
  it('перша копія впала — не лише «чекаємо»', () => {
    const first = warn('backup:first', 'Чекаємо першої резервної копії');
    expect(shownReasons(stale([crit('backup:failed:x', 'впала'), first])).map((a) => a.text)).toEqual(['впала', 'Жодної повної копії ще не було']);
    expect(shownReasons(stale([first]))[0].text).toBe(first.text);
  });

  it('ключ, що ще не забрано, — без слова «агент»', () => {
    const [a] = shownReasons(stale([warn('key:waiting', 'Чекаємо, поки агент забере ключ (до 27.12, 09:00)', '2026-12-27T07:00:00.000Z')]));
    expect(a.text).toBe('Сервер ще не отримав новий ключ. Він забере його сам до 27.12, 09:00, робити нічого не треба');
  });

  it('збій SFTP у подіях названо з reasons, а не кодом', () => {
    const message = 'Generation 20261225_230000: COMPLETE, прогін З ПОМИЛКАМИ (опубліковано 2 з 2, код завершення 50)';
    expect(eventMessage({ message, severity: 'ERROR', reasons: ['SFTP: резервні копії: немає з’єднання', 'друга'] }))
      .toBe('Копія 20261225_230000: повна, прогін З ПОМИЛКАМИ (опубліковано 2 з 2). SFTP: резервні копії: немає з’єднання (і ще 1)');
    expect(eventMessage({ message, severity: 'ERROR', reasons: [] })).toContain('Не вдалося передати копії на SFTP');
    expect(eventMessage({ message: 'Збій (код завершення 77)', severity: 'ERROR', reasons: [] })).toBe('Збій (код завершення 77)');
  });

  it('«не очікується» пояснено', () => {
    const data = fleetNights(['new', 'wh'], 'NN');
    data.servers[0].cells = '--';
    expect(offText(data, ['new'])).toBe('1 щойно підключено');
    expect(offText(data, ['wh'])).toBe('1 робочого часу, міг бути вимкнений');
  });
});

describe('ночі й версії', () => {
  it('до 08:00 обслуговування ще чекають, після — даних немає', () => {
    const data = fleetNights(['a'], 'O');
    vi.setSystemTime(new Date('2026-12-26T05:59:00.000Z'));
    expect(noneText(data, 'maintenance', ['a'])).toBe('1 ще немає результату');
    expect(noneText(data, 'health', ['a'])).toBe('1 ще немає результату');
    vi.setSystemTime(new Date('2026-12-26T06:00:00.000Z'));
    expect(noneText(data, 'maintenance', ['a'])).toBe('1 немає даних');
    expect(nightAwaited('2026-12-25', Date.parse('2026-12-25T21:00:00.000Z'))).toBe(true);
    expect([nightOf('2026-12-26T09:59:00.000Z'), nightOf('2026-12-26T10:00:00.000Z')]).toEqual(['2026-12-25', '2026-12-26']);
  });

  it('найновіша версія — випуск, а не кандидат, що стоїть першим', async () => {
    const versions = ['5.3.0-rc.4', '5.3.0', null, '5.2.9'].map((version) => ({ version, servers: 1, notFresh: 0 }));
    expect(newestVersion(versions)).toBe('5.3.0');
    const s = server({ id: 'a', bravo_version: '5.3.0' });
    install(overview([s], { versions }), cardOf(s));
    render(<App />);
    await screen.findByRole('link', { name: 'Лабораторія «Тест»' });
    expect(screen.queryByText(/стара версія/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Лабораторія «Тест»' }));
    window.location.hash = '#/server/a';
    await screen.findByText(/Toolkit 5\.3\.0/);
    expect(screen.queryByText(/стара версія/)).not.toBeInTheDocument();
  });

  it('невідома тривалість — «немає даних», одна ніч не на всю ширину', async () => {
    const s = server({ id: 'a' });
    const night: NightCell = { ...card(s).nights[0], durationMs: null };
    install(overview([s]), cardOf(s, { nights: [night] }));
    window.location.hash = '#/server/a';
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Тривалість копії' }));
    expect(document.querySelector('.dur title')).toHaveTextContent('немає даних');
    expect(screen.queryByText(/найбільше/)).not.toBeInTheDocument();
    const chart = document.querySelector<HTMLElement>('.nightpick')!;
    expect(parseInt(chart.style.maxWidth, 10)).toBeLessThan(60);
    expect(within(chart).getAllByText('25.12')).toHaveLength(1);
  });

  it('повторний запуск, який не прийняв SFTP, не «готово»', async () => {
    install(overview([server({ id: 'a', group: 'action', attention: [crit('offsite:sftp', 'Копія лише на сервері')] })]));
    render(<App />);
    await screen.findByText('Копія лише на сервері');
    expect(document.querySelector('.run-line')).toHaveTextContent('не прийнято');
    expect(document.querySelector('.run-line .run-warning')).toBeInTheDocument();
  });
});

describe('сторінки подій', () => {
  const event = (id: number) => ({
    id, serverId: 'a', at: new Date(Date.parse('2026-12-25T00:00:00Z') + id * 60_000).toISOString(), kind: 'backup', category: 'backup', severity: 'ERROR', message: `подія-${id}`, reasons: [], stages: null, details: {},
  });
  const seen = () => [...document.querySelectorAll('.event-message')].map((e) => Number(e.textContent!.slice(6)));

  it('перша сторінка без next — накопичене скинуто', async () => {
    let all = false;
    install(overview([server({ id: 'a' })]), (url) => {
      if (!url.includes('/admin/events')) return undefined;
      if (url.includes('before=')) return Promise.resolve(json({ events: [event(1)], next: 'N_1' }));
      return Promise.resolve(json(all ? { events: [event(3)], next: null } : { events: [event(3), event(2)], next: 'N_2' }));
    });
    window.location.hash = '#/events';
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показати ще' }));
    await screen.findByText('подія-1');
    all = true;
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await vi.waitFor(() => expect(seen()).toEqual([3]));
    expect(screen.queryByRole('button', { name: 'Показати ще' })).not.toBeInTheDocument();
  });

  it('розрив під час завантаження: стара відповідь не лишає дірки, сторінку взято знову', async () => {
    let top = 3;
    let release: (r: Response) => void = () => {};
    const asked: string[] = [];
    install(overview([server({ id: 'a' })]), (url) => {
      if (!url.includes('/admin/events')) return undefined;
      const before = url.match(/before=N_(\d+)/)?.[1];
      if (!before) return Promise.resolve(json({ events: [event(top), event(top - 1)], next: `N_${top - 1}` }));
      asked.push(before);
      if (before === '2') return new Promise((resolve) => { release = resolve; });
      return Promise.resolve(json({ events: [event(Number(before) - 1), event(Number(before) - 2)], next: `N_${Number(before) - 2}` }));
    });
    window.location.hash = '#/events';
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показати ще' }));
    top = 20;
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await vi.waitFor(() => expect(asked).toEqual(['2', '19']));
    await act(async () => { release(json({ events: [event(1), event(0)], next: null })); });
    await vi.waitFor(() => expect(seen()).toEqual([20, 19, 18, 17]));
    expect(screen.getByRole('button', { name: 'Показати ще' })).toBeEnabled();
  });
});

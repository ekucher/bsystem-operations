import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { card, fleetNights, overview, server } from '../testData';
import type { Overview } from '../types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
type Answer = (url: string) => Promise<Response> | undefined;

function install(data: Overview, own: Answer = () => undefined) {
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
const event = (id: number, message = `подія-${id}`) => ({
  id, serverId: 'a', at: new Date(Date.parse('2026-12-25T00:00:00Z') + id * 60_000).toISOString(), kind: 'backup', category: 'backup', severity: 'ERROR', message, reasons: [], stages: null, details: {},
});
const one = server({ id: 'a' });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('зауваження рев’ю P2', () => {
  it.each([['відповідь', 200], ['помилка', 502]])('запізніла %s старого відбору не потрапляє в новий', async (_, status) => {
    let release: (r: Response) => void = () => {};
    install(overview([one]), (url) => {
      if (!url.includes('/admin/events')) return undefined;
      if (url.includes('before=')) return new Promise((resolve) => { release = resolve; });
      if (url.includes('kind=health')) return Promise.resolve(json({ events: [event(500, 'стан-500')], next: 'H_500' }));
      return Promise.resolve(json({ events: [event(100)], next: 'A_100' }));
    });
    window.location.hash = '#/events';
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Показати ще' }));
    await user.selectOptions(screen.getByLabelText('Вид'), 'health');
    await screen.findByText('стан-500');
    await act(async () => { release(json({ events: [event(99, 'СТАРА')], next: 'A_99' }, status)); });
    expect(screen.queryByText('СТАРА')).not.toBeInTheDocument();
    expect(screen.queryByText('Не вдалося отримати наступні події.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Показати ще' })).toBeEnabled();
  });

  it('нова подія в опитуванні не викидає подію на межі сторінок', async () => {
    let top = 3;
    install(overview([one]), (url) => {
      if (!url.includes('/admin/events')) return undefined;
      if (url.includes('before=')) return Promise.resolve(json({ events: [event(0)], next: null }));
      return Promise.resolve(json({ events: [event(top), event(top - 1), event(top - 2)], next: `N_${top - 2}` }));
    });
    window.location.hash = '#/events';
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показати ще' }));
    await screen.findByText('подія-0');
    top = 4;
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    await screen.findByText('подія-4');
    for (const n of [0, 1, 2, 3]) expect(screen.getByText(`подія-${n}`)).toBeInTheDocument();
  });

  it('аварія: ID з суфіксом годиться в команди, незвичний не ховає копії', async () => {
    const copy = (generationId: string) => ({ generationId, dataAt: null, finishedAt: '2026-12-25T21:58:00Z', published: 3, enabled: 3, sftp: 'ok', smb: 'off' });
    const recovery = (ids: string[]): Answer => (url) => (url.endsWith('/recovery')
      ? Promise.resolve(json({ server: { id: 'a', hostname: 'H', institutionCode: '1', institutionName: null }, copies: ids.map(copy), lastFailedRun: null, baza: [], contact: null }))
      : undefined);
    install(overview([one]), recovery(['20261225_230000_1']));
    window.location.hash = '#/server/a/recovery';
    const first = render(<App />);
    expect(await screen.findByText('.\\BRAVO_RESTORE_TEST.ps1 -GenerationId "20261225_230000_1"')).toBeInTheDocument();
    first.unmount();

    install(overview([one]), recovery(['дивний "id', '20261224_230000']));
    render(<App />);
    expect(await screen.findByText('20261224_230000')).toBeInTheDocument();
    expect(screen.queryByText(/-GenerationId/)).not.toBeInTheDocument();
    expect(screen.getByText('.\\BRAVO_DATA_RESTORE.ps1 -ListGenerations')).toBeInTheDocument();
  });

  it('після невдалого запуску тієї ж ночі «готово» немає', async () => {
    install(overview([server({ id: 'a', group: 'action', copies: { ...one.copies, fresh: false }, attention: [{ key: 'backup:failed:x', level: 'critical', text: 'Остання копія не створена', at: null }] })]));
    render(<App />);
    await screen.findByText('Остання копія не створена');
    expect(document.querySelector('.run-line')).toHaveTextContent('останній запуск копії: збій');
  });

  it('незнайомий знак ночі — це немає даних, а не вчорашній успіх', async () => {
    install(overview([one]), (url) => (url.includes('/fleet/nights') ? Promise.resolve(json(fleetNights(['a'], 'OX'))) : undefined));
    render(<App />);
    await screen.findByText(/остання доба/);
    await userEvent.click(await screen.findByRole('button', { name: /^Подробиці: / }));
    expect(document.querySelector('.run-line')).toHaveTextContent('остання доба: невідомо');
    expect(document.querySelector('.matrix')!.getAttribute('aria-label')).toContain('немає даних');
  });
});

describe('зауваження рев’ю P3', () => {
  it('період вкладки «Служби» лишається в адресі', async () => {
    install(overview([one]), (url) => (url.includes('/services') ? Promise.resolve(json({ from: '2026-12-19T10:00:00Z', to: '2026-12-26T07:00:00Z', services: [], maintenance: [] }))
      : url.endsWith('/servers/a') ? Promise.resolve(json(card(one))) : undefined));
    window.location.hash = '#/server/a/services';
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: '7 діб' }));
    expect(window.location.hash).toBe('#/server/a/services?period=7');
  });

  it('зміна виду позначки не змінює обраний строк', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-26T06:00:00Z') });
    install(overview([server({ id: 'a', group: 'action', attention: [{ key: 'offline', level: 'critical', text: 'Немає зв’язку', at: null }] })]));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Взяти в роботу' }));
    fireEvent.click(screen.getByLabelText('Планові роботи'));
    expect(screen.getByLabelText('До завтра 08:00')).toBeChecked();
  });

  it('кандидат нижчий за випуск, сервер без версії видно окремо', async () => {
    const named = (id: string, version: string | null) => server({ id, institution_name: `S-${id}`, bravo_version: version });
    const data = overview([named('a', '5.3.0'), named('b', '5.3.0-rc.4'), named('c', null)]);
    data.summary.versions = ['5.3.0-rc.4', '5.3.0', null].map((version) => ({ version, servers: 1, notFresh: 0 }));
    install(data);
    window.location.hash = '#/upgrade';
    render(<App />);
    expect(await screen.findByLabelText('Оновлюємо до версії')).toHaveValue('5.3.0');
    expect(document.querySelector('.column-done')).not.toHaveTextContent('S-b');
    expect(screen.getByRole('link', { name: 'S-c' })).toBeInTheDocument();
  });

  it('порожній відбір за тегами', async () => {
    install(overview([one]));
    window.location.hash = '#/?tags=zzz';
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: /Серверів за відбором немає/ })).toBeInTheDocument();
  });

  it('невдалий вихід не показує сторінку входу', async () => {
    install(overview([one]), (url) => (url.endsWith('/auth/logout') ? Promise.reject(new TypeError('net')) : undefined));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Вийти' }));
    expect(await screen.findByText(/Вийти не вдалося/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Ім’я')).not.toBeInTheDocument();
  });

  it('ніч без даних не зветься «ще немає результату»', async () => {
    const data = fleetNights(['a'], 'ON');
    data.from = data.latest;
    data.stages.backup = { total: 1, counts: { ok: 0, warning: 0, error: 0, none: 1, off: 0 }, servers: { ok: [], warning: [], error: [], none: ['a'], off: [] } };
    install(overview([one]), (url) => (url.includes('/fleet/nights') ? Promise.resolve(json(data)) : undefined));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /^(Показати|Сховати) статистику/ }));
    expect(await screen.findByRole('button', { name: '1 немає даних' })).toBeInTheDocument();
  });

  it('натиснута давня ніч зі збоєм завантаження не показує «0»', async () => {
    const all = fleetNights(['a'], 'F'.repeat(25));
    install(overview([one]), (url) => {
      if (url.includes('from=2026-12-01')) return Promise.resolve(json({}, 502));
      if (!url.includes('/fleet/nights')) return undefined;
      const columns = url.includes('days=30') ? all.columns.slice(5) : all.columns;
      return Promise.resolve(json({ ...all, columns, servers: [{ ...all.servers[0], cells: 'F'.repeat(columns.length) }] }));
    });
    window.location.hash = '#/?period=2026-11-01..2026-12-25';
    render(<App />);
    const chart = await screen.findByRole('slider');
    fireEvent.keyDown(chart, { key: 'Home' });
    fireEvent.keyDown(chart, { key: 'Enter' });
    expect(await screen.findByText('Не вдалося отримати дані за цю добу.')).toBeInTheDocument();
    expect(screen.queryByText(/Показано 0/)).not.toBeInTheDocument();
  });

  it('обслуговування: час початку з підсумку, коли API його дає', async () => {
    const maintenance = { outcome: 'ok' as const, startedAt: '2026-12-25T23:00:00.000Z', finishedAt: '2026-12-25T23:24:00.000Z', durationMs: 1_440_000 };
    install(overview([server({ id: 'a', maintenance })]));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /^Подробиці: / }));
    expect(await screen.findByText('26.12, 01:00')).toBeInTheDocument();
  });
});

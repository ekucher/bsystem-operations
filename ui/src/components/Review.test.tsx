import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { fleetNights, overview, server } from '../testData';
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
    expect(document.querySelector('.run-line')).toHaveTextContent('останній запуск копії: з помилкою');
  });

  it('незнайомий знак ночі — це немає даних, а не вчорашній успіх', async () => {
    install(overview([one]), (url) => (url.includes('/fleet/nights') ? Promise.resolve(json(fleetNights(['a'], 'OX'))) : undefined));
    render(<App />);
    await screen.findByText(/останній запуск копії/);
    expect(document.querySelector('.run-line')).toHaveTextContent('невідомо');
    expect(document.querySelector('.matrix')!.getAttribute('aria-label')).toContain('немає даних');
  });
});

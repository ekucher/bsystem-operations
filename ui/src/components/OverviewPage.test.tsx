import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { mainProblem } from '../fleet';
import { fleetNights, overview, server } from '../testData';
import type { Overview } from '../types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const problem = server({
  id: 'b', institution_name: 'Лабораторія «Біда»', hostname: 'DEMO-SRV-02', group: 'action', since: 'new',
  attention: [{ key: 'offsite:sftp', level: 'critical', text: 'Копія лише на сервері: хмара її не прийняла', at: null }],
  tags: [{ id: 't1', name: 'Північ', color: 0 }],
});
const good = server({ id: 'a', institution_name: 'Лабораторія «Гаразд»' });

// Власні налаштування користувача.
let settings: object = {};

type Answer = (url: string, init?: RequestInit) => Promise<Response> | undefined;

function install(data: Overview, role = 'admin', override: Answer = () => undefined) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const own = override(url, init);
    if (own) return own;
    if (url.includes('/admin/notifications')) return json({ notifications: [], nextBefore: null });
    if (url.endsWith('/auth/me')) return json({ username: role, role, settings });
    if (url === '/api/v1/admin/servers') return json(data);
    if (url.startsWith('/api/v1/admin/fleet/nights')) return json(fleetNights(data.servers.map((s) => s.id), 'OF'));
    if (url.endsWith('/acknowledgement')) return json({});
    throw new Error(`Unhandled fetch in test: ${url}`);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('огляд 1.1', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('бере відповідь, групи й причини з API', async () => {
    install(overview([good, problem]));
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: /Потрібна дія на 1 із 2 серверів/ })).toBeInTheDocument();
    expect(screen.getByText(/Свіжа копія є на всіх 2 серверах\./)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Копія не потрапила в Хмару чи на інший диск 1/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Гаразд 1/ })).toBeInTheDocument();
    expect(screen.getByText('Копія лише на сервері: хмара її не прийняла')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Взяти в роботу' })).toBeEnabled();
  });

  it('збої зібрано за змістом: один рядок на сервер, немає зв’язку — перше', async () => {
    const at = '2026-12-24T10:00:00.000Z';
    const crit = (key: string, text: string) => ({ key, level: 'critical' as const, text, at });
    const bad = (id: string, attention: ReturnType<typeof crit>[]) => server({ id, institution_name: id, group: 'action', attention, copies: { ...server().copies, fresh: false } });
    install(overview([
      bad('Служба', [crit('service:BRAVO', 'Служба BRAVO: зупинена')]),
      bad('Копія', [crit('backup:failed:x', 'Копію бази не створено'), crit('health:x', 'Перевірка стану: бракує копії')]),
      bad('Мовчун', [crit('backup:overdue', 'Копію прострочено'), crit('offline', "Немає зв'язку з 24.12, 12:00")]),
      bad('База', [crit('maintenance:Перевірка розмірів .md', 'Файл бази завеликий')]),
    ]));
    const user = userEvent.setup();
    render(<App />);
    const silent = () => document.querySelector('[data-row="Мовчун"]');
    await vi.waitFor(() => expect(silent()).toBeInTheDocument());
    const sections = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.closest('section')!);
    expect(sections().map((s) => [within(s).getByRole('heading').textContent!.split(' · ')[0].trim(), within(s).getAllByRole('listitem').filter((li) => li.matches('.row')).length])).toEqual([
      ["Немає зв'язку 1· сервер не надсилає даних: чи ввімкнений він і чи є там інтернет", 1], ['Зупинено службу 1· програма в закладі може не працювати', 1], ['Проблема з резервною копією 1· свіжої повної копії немає або останній запуск не вдався', 1],
      ['Збій обслуговування 1· відкрийте сервер, там написано, що робити', 1],
    ]);
    // Прострочення мовчазного сервера — наслідок, окремим зауваженням не рахується.
    expect(within(sections()[0]).queryByText(/і ще/)).not.toBeInTheDocument();
    expect(within(sections()[2]).getByText('і ще 1 зауваження')).toBeInTheDocument();
    const tile = screen.getByRole('button', { name: /Потрібна дія/ });
    await user.click(screen.getByRole('button', { name: /Гаразд/ }));
    expect(silent()).toBeNull();
    await user.click(tile);
    expect(tile).toHaveAttribute('aria-pressed', 'true');
    expect(silent()).toBeInTheDocument();
  });

  it('термінове й ключ стоять вище за втрату зв’язку, друга серйозна причина — текстом', () => {
    const crit = (key: string, text: string, action?: string) => ({ key, level: 'critical' as const, text, at: null, ...(action && { action }) });
    const of = (...attention: ReturnType<typeof crit>[]) => {
      const { kind, reasons, more } = mainProblem(server({ group: 'action', attention }));
      return [kind, ...reasons.map(({ key }) => key), more];
    };
    const offline = crit('offline', 'x');
    expect(of(offline, crit('key:expired', 'x'))).toEqual(['key', 'key:expired', 'offline', 0]);
    expect(of(offline, crit('maintenance:last', 'x', 'Терміново! Ремонту повторно не запускайте.'))).toEqual(['urgent', 'maintenance:last', 'offline', 0]);
    expect(of(crit('offsite:sftp', 'x'), crit('maintenance:Розмір', 'x'))).toEqual(['maintenance', 'maintenance:Розмір', 'offsite:sftp', 0]);
    expect(of(crit('backup:overdue', 'x'), crit('service:BRAVO', 'x'), crit('health:x', 'x'))).toEqual(['service', 'service:BRAVO', 'backup:overdue', 1]);
    expect(of(offline, crit('backup:overdue', 'x'))).toEqual(['offline', 'offline', 0]);
    expect(of(crit('health:33', 'x', 'Терміново! Нічого не перевстановлюйте.'), crit('maintenance:last', 'x', 'Терміново! Не запускайте.'))).toEqual(['urgent', 'health:33', 'maintenance:last', 0]);
    expect(of()).toEqual(['other', 0]);
  });

  it('ім’я сервера видно, коли назви закладу мало: очікує підтвердження або серверів кілька', async () => {
    install(overview([
      server({ id: 'p', status: 'pending', group: 'review', institution_code: '1', institution_name: 'Нова', hostname: 'SRV-NEW' }),
      server({ id: 't1', institution_code: '2', institution_name: 'Двоє', hostname: 'SRV-A' }), server({ id: 't2', institution_code: '2', institution_name: 'Двоє', hostname: 'SRV-B' }),
      server({ id: 's', institution_code: '3', institution_name: 'Один', hostname: 'SRV-ONE' }),
    ]));
    render(<App />);
    expect(await screen.findByText('SRV-NEW')).toBeInTheDocument();
    expect(screen.getByText('SRV-A')).toBeInTheDocument();
    expect(screen.queryByText('SRV-ONE')).not.toBeInTheDocument();
  });

  it('спільна причина: плитка й список сходяться', async () => {
    const data = overview([problem, good]);
    data.summary.commonCauses = [{ title: 'Хмара не прийняла копію', serverIds: ['b'], groupedServerIds: ['b'], total: 2 }] as typeof data.summary.commonCauses;
    install(data);
    render(<App />);
    expect(await screen.findByText(/^Ще 1 сервер з групи «Потрібна дія» — у картці спільної причини/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Потрібна дія/ })).toHaveTextContent('1Потрібна діянових з учора 1');
    expect(document.querySelector('[data-row="b"]')).toBeNull();
  });

  it('viewer бачить, але кнопок зміни не має', async () => {
    install(overview([problem, server({ id: 'p', status: 'pending', group: 'review', institution_name: 'Нова' })]), 'viewer');
    render(<App />);
    await screen.findByRole('link', { name: 'Лабораторія «Біда»' });
    expect(screen.queryByRole('button', { name: /Взяти в роботу|Підтвердити|Так і має бути/ })).not.toBeInTheDocument();
  });

  it('«Взяти в роботу» надсилає ключі, які людина бачила', async () => {
    const fetch = install(overview([problem]));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Взяти в роботу' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Взяти в роботу' }));
    const call = fetch.mock.calls.find(([url]) => String(url).endsWith('/b/acknowledgement'))!;
    expect(call[1]!.method).toBe('PUT');
    expect(JSON.parse(String(call[1]!.body))).toMatchObject({ kind: 'work', problemKeys: ['offsite:sftp'] });
  });

  it('період і теги зберігаються в адресі, період іде в запит', async () => {
    const fetch = install(overview([good, problem]));
    const user = userEvent.setup();
    render(<App />);
    expect(screen.queryByRole('group', { name: 'Період' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /^(Показати|Сховати) статистику/ }));
    await user.click(await screen.findByRole('button', { name: '7 діб' }));
    expect(window.location.hash).toBe('#/?period=7');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/v1/admin/fleet/nights?days=7', expect.anything()));
    await user.click(screen.getByRole('button', { name: 'Відібрати за тегом Північ' }));
    expect(window.location.hash).toBe('#/?period=7&tags=t1');
    expect(screen.queryByRole('link', { name: 'Лабораторія «Гаразд»' })).not.toBeInTheDocument();
  });

  it('невдале опитування лишає дані, каже про їх вік і вимикає дії', async () => {
    vi.useFakeTimers();
    let down = false;
    install(overview([problem]), 'admin', (url) => (down && url.includes('/admin/') ? Promise.resolve(json({}, 502)) : undefined));
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    down = true;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByRole('alert')).toHaveTextContent(/Дані на \d\d:\d\d\..*Монітор не відповідає/);
    expect(screen.getByRole('button', { name: 'Взяти в роботу' })).toBeDisabled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/станом на/);
  });

  it('запит без відповіді обривається через 20 с', async () => {
    vi.useFakeTimers();
    install(overview([]), 'admin', (url, init) =>
      url.includes('/admin/') ? new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))) : undefined);
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByRole('alert')).toHaveTextContent('Даних ще не отримано.');
    expect(screen.queryByText(/Свіжа копія/)).not.toBeInTheDocument();
  });

  it('закрита справа: про це сказано, і взяти в роботу можна знову', async () => {
    const closed = {
      kind: 'work' as const, by: 'olena', at: '2026-12-24T10:00:00.000Z', until: '2026-12-30T10:00:00.000Z', note: null, problemKeys: ['backup:Архівація MODEL'],
      active: false, closedAt: '2026-12-25T10:00:00.000Z', inactiveReason: 'resolved' as const, newProblemKeys: ['backup:Архівація MODEL'],
    };
    const again = server({
      group: 'action', acknowledgement: closed,
      attention: [
        { key: 'backup:Архівація MODEL', level: 'critical', text: 'Резервна копія: MODEL', at: null },
        { key: 'backup:Архівація BLOG', level: 'critical', text: 'Резервна копія: BLOG', at: null },
        { key: 'зовсім:нова', level: 'warning', text: 'Незнайома причина', at: null },
      ],
    });
    install(overview([again]));
    render(<App />);
    expect(await screen.findByText('Проблема повернулася')).toBeInTheDocument();
    expect(screen.queryByText(/проблема минула/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Взяти в роботу' })).toBeEnabled();
    expect(screen.queryByText(/В роботі/)).not.toBeInTheDocument();
    expect(screen.getByText('Резервна копія: MODEL')).toBeInTheDocument();
  });

  it('порожня ніч минулого періоду — «без результату», а не готово', async () => {
    const none = fleetNights([good.id], 'ON');
    none.from = '2026-12-24';
    none.stages.backup = { total: 1, counts: { ok: 0, warning: 0, error: 0, none: 1, off: 0 }, servers: { ok: [], warning: [], error: [], none: [good.id], off: [] } };
    install(overview([good]), 'admin', (url) => (url.includes('/fleet/nights') ? Promise.resolve(json(none)) : undefined));
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: /^(Показати|Сховати) статистику/ }));
    expect(await screen.findByRole('button', { name: '1 без результату' })).toBeInTheDocument();
  });

  it('без копії й без даних ніщо не виглядає як успіх', async () => {
    const empty = server({
      group: 'review', attention: [{ key: 'first-signal', level: 'warning', text: 'Сервер підтверджено, чекаємо від нього першого сигналу', at: null }],
      copies: { localOkAt: null, fresh: false, sftp: { state: 'unknown', at: null }, smb: { state: 'unknown', at: null }, localOnly: false, parts: null },
    });
    install(overview([empty]), 'admin', (url) => (url.includes('/fleet/nights') ? Promise.resolve(json(fleetNights([empty.id], 'N'))) : undefined));
    render(<App />);
    await screen.findByText('Сервер підтверджено, чекаємо від нього першого сигналу');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Свіжа копія є на 0 із 1 сервера');
    expect(screen.getByText('остання доба: невідомо.')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /^Подробиці: / }));
    expect(screen.getByText('обслуговування: невідомо.')).toBeInTheDocument();
  });
});

describe('огляд за налаштуваннями', () => {
  afterEach(() => { vi.unstubAllGlobals(); settings = {}; });
  const view = (patch: object) => { settings = patch; };
  const rowIds = () => [...document.querySelectorAll('[data-row]')].map((row) => row.getAttribute('data-row'));

  it('порядок із налаштувань лишається після «Скинути умови»; статистика відкрита одразу', async () => {
    view({ overviewSort: 'code', overviewStats: true });
    install(overview([server({ id: 'x', institution_code: '2', institution_name: 'А' }), server({ id: 'y', institution_code: '1', institution_name: 'Я' })]));
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('link', { name: 'Я' });
    expect(rowIds()).toEqual(['y', 'x']);
    expect(screen.getByRole('button', { name: 'Сховати статистику' })).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'Фільтри' }));
    const sort = screen.getByRole('combobox', { name: 'Сортування' });
    expect(sort).toHaveValue('code');
    await user.selectOptions(sort, 'name');
    expect(rowIds()).toEqual(['x', 'y']);
    await user.click(screen.getByRole('button', { name: /Переглянути/ }));
    await user.click(screen.getByRole('button', { name: 'Скинути умови' }));
    expect(sort).toHaveValue('code');
    expect(rowIds()).toEqual(['y', 'x']);
  });

  it('без поділу за видом — один список, жоден сервер не зникає', async () => {
    view({ overviewGroups: false });
    const bad = (id: string, key: string) => server({ id, institution_name: id, group: 'action', attention: [{ key, level: 'critical', text: id, at: null }] });
    install(overview([bad('s1', 'offline'), bad('s2', 'service:BRAVO'), bad('s3', 'offsite:sftp')]));
    render(<App />);
    expect(await screen.findByRole('heading', { level: 2, name: /^Потрібна дія 3· щось не працює/ })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
    expect(rowIds().sort()).toEqual(['s1', 's2', 's3']);
  });

  it('«Гаразд»: завжди згорнуті', async () => {
    view({ overviewOk: 'collapsed' });
    install(overview([good]));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Показати 1 сервер' }));
    expect(rowIds()).toEqual(['a']);
  });

  it('«Гаразд»: завжди відкриті, навіть понад 12; типово — згорнуті', async () => {
    const many = overview(Array.from({ length: 13 }, (_, i) => server({ id: `s${i}`, institution_code: String(i) })));
    install(many);
    const { unmount } = render(<App />);
    expect(await screen.findByRole('button', { name: 'Показати 13 серверів' })).toBeInTheDocument();
    unmount();
    view({ overviewOk: 'open' });
    render(<App />);
    await vi.waitFor(() => expect(rowIds()).toHaveLength(13));
    expect(screen.queryByRole('button', { name: /^Показати 13/ })).not.toBeInTheDocument();
  });
});

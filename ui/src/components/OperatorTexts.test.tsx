// Оператор має розуміти екран без знання кодів, кроків і завдань Toolkit.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { healthLine } from '../fleet';
import { card, fleetNights, overview, server } from '../testData';
import type { MonitorEvent, MonitorServer } from '../types';
import { groupEvents } from './EventList';
import { Stages, stageSummary } from './StageList';

const NOW = '2026-12-26T14:40:00.000Z';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const PASSED = 'Пройдено 7 з 7';
const event = (id: number, patch: Partial<MonitorEvent> = {}): MonitorEvent => ({
  id, serverId: 'a', at: new Date(Date.parse(NOW) - (100 - id) * 3_600_000).toISOString(), kind: 'health', category: 'health', severity: 'SUCCESS',
  title: PASSED, outcome: 'ok', message: 'Health-перевірка успішна', reasons: [], stages: null, details: {}, ...patch,
});
const FAILED = event(99, {
  kind: 'maintenance', category: 'maintenance', severity: 'ERROR', outcome: 'error', title: 'Файл бази завеликий', message: 'Обслуговування завершено: помилка',
  reasons: ['Файл бази завеликий'], tech: ['крок «Перевірка розмірів .md», збій'], details: { exitCode: 60 },
  stages: [
    { name: 'Зупинка служб', title: 'Зупинка BRAVO', status: 'ok', details: null, durationMs: 1000 },
    { name: 'Перевірка розмірів .md', title: 'Розмір файлів бази', status: 'error', details: null, durationMs: 1000, meaning: 'Файл більший за межу.', action: 'Файл не видаляйте.' },
  ],
});
let events: MonitorEvent[];

function open(hash: string, s: MonitorServer) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/auth/me')) return json({ username: 'admin', role: 'admin' });
    if (url.includes('/fleet/nights')) return json(fleetNights([s.id]));
    if (url.includes('/admin/notifications')) return json({ notifications: [], nextBefore: null });
    if (url.includes('/history')) return json({ entries: [], pastCase: null });
    if (url.includes('/events')) return json({ events, next: null });
    if (url.includes('/runs')) {
      const run = (eventId: number, task: string, finishedAt: string, text: string) => ({ eventId, task, startedAt: finishedAt, finishedAt, durationMs: 60_000, result: 'ok', text });
      return json({ from: '2026-12-25T10:00:00.000Z', to: NOW, plan: null, lastHeartbeatAt: null, runs: [
        run(3, 'HEALTH', '2026-12-26T14:30:00.000Z', PASSED), run(2, 'SyncBAZA', '2026-12-26T09:00:00.000Z', 'Резервну копію BAZA передано'), run(1, 'ARCHIV', '2026-12-25T21:00:00.000Z', 'Повна копія, частин 2 з 2'),
      ] });
    }
    if (url.endsWith('/admin/servers')) return json(overview([s]));
    return json(card(s));
  }));
  window.location.hash = hash;
  render(<App />);
}

beforeEach(() => {
  events = [];
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('однакові події', () => {
  const ids = (list: MonitorEvent[]) => groupEvents(list).map((g) => g.map((e) => e.id));

  it('поспіль — разом, і через межу сторінки', () => {
    const [first, second] = [[event(9), event(8)], [event(7), event(6)]];
    expect(ids(first)).toEqual([[9, 8]]);
    expect(ids([...first, ...second])).toEqual([[9, 8, 7, 6]]);
  });

  it('інший результат того самого виду розриває, інший вид чи сервер — ні', () => {
    expect(ids([event(9), event(8, { title: 'Служба BRAVO не працює', outcome: 'error' }), event(7)])).toEqual([[9], [8], [7]]);
    expect(ids([event(9), event(8, { kind: 'maintenance' }), event(7, { serverId: 'b' }), event(6)])).toEqual([[9, 6], [8], [7]]);
  });

  it('копії завжди окремо', () => {
    const copy = { kind: 'backup', title: 'Повна копія, частин 2 з 2' } as const;
    expect(ids([event(9, copy), event(8, copy)])).toEqual([[9], [8]]);
  });

  it('у рядку — скільки разів і коли, всередині — кожна', async () => {
    events = [FAILED, event(98), event(97), event(96)];
    open('#/server/a/history', server({ id: 'a' }));
    const row = (await screen.findByText(/3 рази/)).closest('li')!;
    expect(row).toHaveTextContent('Пройдено 7 з 7 · 3 рази, 26.12, 12:40 – 26.12, 14:40');
    expect(row.querySelectorAll('.event-runs > li')).toHaveLength(3);
  });
});

describe('відбір «з проблемами»', () => {
  // Успіхів між збоями тут не видно, тож «2 рази поспіль» було б неправдою.
  it.each([['#/events', null], ['#/server/a/history', 'З проблемами']])('%s: збої окремо', async (hash, filter) => {
    const broken = { title: 'Проблема зі службами BRAVO', outcome: 'error', severity: 'ERROR' } as const;
    events = [event(99, broken), event(95, broken)];
    open(hash, server({ id: 'a' }));
    if (filter) {
      expect(await screen.findByText(/· 2 рази/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: filter }));
    }
    expect(await screen.findAllByText('Проблема зі службами BRAVO')).toHaveLength(2);
    expect(screen.queryByText(/2 рази/)).not.toBeInTheDocument();
  });
});

describe('тексти для оператора', () => {
  it('подія: причина в рядку, порада всередині, коди лише для техпідтримки', async () => {
    events = [FAILED];
    open('#/server/a/history', server({ id: 'a' }));
    const row = (await screen.findByText('Файл бази завеликий')).closest('li')!;
    expect(row.querySelector('summary')).not.toHaveTextContent('помилка');
    expect(within(row).getAllByText(/файл не видаляйте/i)[0]).toHaveTextContent('Що робити: файл не видаляйте.');
    const tech = row.querySelector<HTMLDetailsElement>('details.tech')!;
    expect(tech.open).toBe(false);
    expect(tech).toHaveTextContent('Обслуговування завершено: помилка');
    expect(tech).toHaveTextContent('Код завершення: 60');
    tech.remove();
    expect(row).not.toHaveTextContent(/\.md|60|Зупинка служб/);
  });

  it('банер: причина, зміст, порада; назва кроку — в подробицях', async () => {
    open('#/server/a', server({
      id: 'a', group: 'review',
      attention: [{ key: 'maintenance:Перевірка розмірів .md', level: 'warning', text: 'Обслуговування: файл бази завеликий', meaning: 'Файл більший за межу.', action: 'Файл не видаляйте.', tech: 'крок «Перевірка розмірів .md», увага', at: null }],
    }));
    const banner = (await screen.findByText('Свіжа копія є. Перегляньте зауваження')).closest('.status')!;
    expect(banner).toHaveTextContent('Обслуговування: файл бази завеликийФайл більший за межу.Що робити: файл не видаляйте.');
    expect(banner.querySelector('details.tech')).toHaveTextContent('.md');
    expect(screen.getByRole('tab', { name: /^Стан.*є зауваження$/ }).querySelector('.tab-mark')).toHaveClass('warning');
  });

  it('причина без пояснень порожніх рядків не лишає', async () => {
    open('#/server/a', server({ id: 'a', group: 'review', attention: [{ key: 'x', level: 'warning', text: 'Нове зауваження', at: null }] }));
    const banner = (await screen.findByText('Нове зауваження')).closest('.status')!;
    expect(banner.querySelector('.advice, details')).toBeNull();
  });

  it('«Гаразд»: записи в журналі пояснено й названо звичними, лише якщо це так', async () => {
    const lastHealth = { at: '2026-12-26T14:30:00.000Z', outcome: 'ok' as const, passed: 7, total: 7, logWarnings: 3, usualLogWarnings: 3 };
    const line = 'Перевірка стану 26.12, 16:30: пройдено 7 з 7. У журналі сервера 3 попередження, як зазвичай; їхнього змісту Монітор не отримує. Терміново робити нічого не треба.';
    open('#/server/a', server({ id: 'a', lastHealth }));
    expect(await screen.findByText(line)).toBeInTheDocument();
    expect(healthLine({ ...lastHealth, logWarnings: 2 })).toContain('Терміново робити нічого не треба');
    // Більше, ніж зазвичай, або порівняти ні з чим: заспокоювати нема підстав.
    expect(healthLine({ ...lastHealth, logWarnings: 4 })).toMatch(/4 попередження \(зазвичай 3\); їхнього змісту Монітор не отримує\.$/);
    expect(healthLine({ ...lastHealth, usualLogWarnings: null })).toMatch(/3 попередження; їхнього змісту Монітор не отримує\.$/);
    expect(healthLine({ ...lastHealth, logWarnings: 0 })).toBe('Перевірка стану 26.12, 16:30: пройдено 7 з 7.');
  });

  it('розклад: зрозумілі назви, вибрано найновіший запуск, шкала до поточного часу', async () => {
    open('#/server/a/schedule', server({ id: 'a' }));
    expect(await screen.findByText(/^Перевірка стану, 26\.12, 16:30, успішно, 1 хв: Пройдено 7 з 7$/)).toBeInTheDocument();
    const [copy, baza] = ['Резервна копія, 25.12', 'Резервна копія BAZA, 26.12'].map((name) => screen.getByRole('button', { name: new RegExp(`^${name}`) }));
    expect(parseFloat(baza.style.left)).toBeGreaterThan(parseFloat(copy.style.left));
    const health = screen.getByRole('button', { name: /^Перевірка стану, 26\.12/ });
    expect(parseFloat(health.style.left)).toBeLessThan(99.5);
    expect(document.querySelector('.tl-axis')).toHaveTextContent('16:40');
    fireEvent.click(baza);
    expect(screen.getByText(/Резервну копію BAZA передано$/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/BRAVO_|SyncBAZA|екземпляр/);
  });

  it('пропуск через обрив розгорнуто, звичайний — ні', () => {
    const skipped = (patch: object) => ({ name: 'x', status: 'skipped' as const, details: null, durationMs: null, ...patch });
    const { container } = render(<Stages stages={[skipped({ title: 'Ремонт бази', action: 'Копій не видаляйте.' }), skipped({ title: 'Копія в мережевій папці' })]} />);
    const shown = container.querySelector(':scope > .stages')!;
    expect(shown).toHaveTextContent('Ремонт бази');
    expect(shown).toHaveTextContent('Що робити: копій не видаляйте.');
    expect(shown).not.toHaveTextContent('Копія в мережевій папці');
  });

  it('підсумок кроків — без нулів', () => {
    const stage = (status: 'ok' | 'skipped' | 'error') => ({ name: 'x', status, details: null, durationMs: null });
    expect(stageSummary([stage('ok'), stage('skipped'), stage('ok')])).toBe('2 готово, 1 пропущено');
    expect(stageSummary([stage('ok'), stage('error')])).toBe('1 збій, 1 готово');
  });
});

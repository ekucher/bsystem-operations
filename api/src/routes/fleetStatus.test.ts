import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FleetStatusView, ServerStatusRow, StatusColumn, StatusState } from '../monitorViews.js';
import type { Severity } from '../schemas.js';
import { addApprovedServer, buildTestApp, createTestUser } from '../testUtils.js';

// 14.01.2026, 09:00 за Києвом.
const NOW = '2026-01-14T07:00:00.000Z';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

type Stage = [name: string, status?: string, details?: string | null];
const REPAIR = 'Реставрація моделі';
const NOT_PLANNED: Stage = [REPAIR, 'SKIPPED', 'не заплановано на цей запуск'];
const stagesOf = (stages: Stage[]) => stages.map(([name, status = 'OK', details = null]) => ({ name, status, details, durationMs: 1000 }));

const COPY: Stage[] = [['Перевірка вільного місця'], ['Архівація MODEL'], ['Локальна синхронізація BAZA_APP'], ['SFTP: резервні копії'], ['SFTP: BAZA_APP'], ['Копіювання архівів на NAS/SMB']];
const UPKEEP: Stage[] = [['Перевірка вільного місця'], ['Зупинка служб'], [REPAIR], ['Перевірка розмірів .md'], ['Обробка trace і логів'], ['Trace: добовий архів і SFTP'], ['Відновлення стану служб'], ['Контроль діапазонів ID']];
const replace = (stages: Stage[], ...own: Stage[]): Stage[] => stages.map((stage) => own.find(([name]) => name === stage[0]) ?? stage);
const without = (stages: Stage[], text: string): Stage[] => stages.filter(([name]) => !name.includes(text));
const RUNNING = [{ name: 'BRAVO', status: 'running', startMode: 'Automatic' }, { name: 'exchangAPI', status: 'stopped', startMode: 'Disabled' }];

async function setup() {
  const ctx = buildTestApp({ sessionTtlHours: 1000 });
  await createTestUser(ctx.repository, 'viewer', 'test-password', 'viewer');
  const cookie = (await request(ctx.app).post('/api/v1/auth/login').send({ username: 'viewer', password: 'test-password' })).headers['set-cookie'][0];
  const get = async (url: string) => (await request(ctx.app).get(`/api/v1/admin${url}`).set('Cookie', cookie)).body;
  const add = (hostname = 'SRV-01', profile = 'always-on', approvedAt = '2025-10-01T10:00:00.000Z') => {
    const { id } = addApprovedServer(ctx.repository, hostname, approvedAt);
    ctx.repository.closeKeyIssuance(id, ctx.repository.getServer(id)!.api_key_hash!);
    ctx.repository.touchLastSeen(id, NOW, { bravoVersion: '5.3.0', serverProfile: profile });
    return id;
  };
  const event = (serverId: string, category: string, severity: Severity, at: string, details: object, services?: unknown[]) =>
    ctx.repository.insertEvent({
      serverId, category, severity, now: NOW, occurredAt: at,
      payload: { message: 'подія', component: category === 'backup' ? 'Archive' : category === 'health' ? 'Health' : 'Maintenance', details, services } as never,
    });
  const run = (category: string) => (serverId: string, at: string, stages: Stage[], extra: object = {}, services?: unknown[]) => {
    const has = (...wanted: string[]) => stages.some(([, status = 'OK']) => wanted.includes(status));
    const severity: Severity = has('ERROR', 'FAIL') ? 'ERROR' : has('WARN', 'WARNING') ? 'WARNING' : 'SUCCESS';
    event(serverId, category, severity, at, { exitCode: severity === 'SUCCESS' ? 0 : severity === 'WARNING' ? 10 : 60, stages: stagesOf(stages), ...extra }, services);
  };
  const upkeep = run('maintenance');
  const health = (serverId: string, at: string, stages: Stage[] = [['Керовані служби']], services: unknown[] = RUNNING, extra: object = {}) => run('health')(serverId, at, stages, extra, services);
  const copy = (serverId: string, at: string, stages: Stage[] = COPY, extra: object = {}) =>
    run('backup')(serverId, at, stages, { status: 'COMPLETE', publishedComponentCount: 1, enabledComponentCount: 1, ...(stages.some(([, status]) => status === 'ERROR') && { exitCode: 50 }), ...extra });
  const sync = (serverId: string, at: string, severity: Severity, details: object) => event(serverId, 'backup', severity, at, { syncBaza: true, ...details });
  const healthy = (serverId: string) => {
    copy(serverId, '2026-01-13T22:00:00.000Z');
    upkeep(serverId, '2026-01-13T23:30:00.000Z', UPKEEP);
    health(serverId, '2026-01-14T06:00:00.000Z');
  };
  const status = async () => (await get('/fleet/status')) as FleetStatusView;
  const row = async (id: string): Promise<ServerStatusRow> => (await status()).servers.find(({ serverId }) => serverId === id)!;
  return { ...ctx, get, add, event, upkeep, health, copy, sync, healthy, status, row };
}

const states = ({ cells }: ServerStatusRow): Record<string, StatusState> => Object.fromEntries(Object.entries(cells).map(([key, { state }]) => [key, state]));
const ALL: StatusColumn[] = ['backup', 'sftp', 'smb', 'baza', 'services', 'disk', 'repair', 'fileSize', 'ids', 'logs', 'connection'];
const all = (state: StatusState, own: Partial<Record<StatusColumn, StatusState>> = {}) => ({ ...Object.fromEntries(ALL.map((key) => [key, state])), ...own });

describe('стан серверів', () => {
  it('лише за сесією; viewer досить; стовпці по порядку; відкликаних немає', async () => {
    const { app, add, healthy, repository, status } = await setup();
    const [good, revoked] = [add(), add('OLD')];
    healthy(good);
    repository.revokeServer(revoked, NOW);
    expect((await request(app).get('/api/v1/admin/fleet/status')).status).toBe(401);
    const { columns, servers } = await status();
    expect(columns.map(({ key }) => key)).toEqual(ALL);
    expect(columns.map(({ title }) => title)).toEqual([
      'Резервна копія', 'Хмара', 'Мережева папка', 'Синхронізація BAZA', 'Служби BRAVO', 'Місце на диску', 'Ремонт бази', 'Розмір файлів бази', 'Вільні ID', 'Журнали', 'Зв’язок',
    ]);
    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({ serverId: good, state: 'ok', lastSeenAt: NOW, other: null, cells: { backup: { text: 'Гаразд', at: '2026-01-13T22:00:00.000Z' } } });
    expect(states(servers[0])).toEqual(all('ok'));
  });

  it('сервер без подій — сірий, а не «гаразд»; прострочена перша копія — збій; непідтверджений чекає', async () => {
    const { add, row, repository } = await setup();
    const id = add('NEW', 'always-on', '2026-01-14T05:00:00.000Z');
    expect(states(await row(id))).toEqual(all('none', { connection: 'ok' }));
    expect(await row(id)).toMatchObject({ state: 'none', cells: { backup: { text: 'Чекаємо першої резервної копії' }, repair: { text: 'Немає даних' } } });
    expect(await row(add('LATE'))).toMatchObject({ state: 'error', cells: { backup: { state: 'error', text: 'Копію прострочено: жодної успішної ще не було' } } });
    repository.upsertPendingServer({ id: 'p', institutionCode: '00000000', productType: 'LIMS', hostname: 'PENDING', claim: 'c', now: NOW });
    expect(states(await row('p'))).toEqual(all('none', { connection: 'warning' }));
  });

  it('застарілий зелений зеленим не лишається: копія червона, решта оранжеві', async () => {
    const { add, copy, upkeep, health, row, db } = await setup();
    const id = add();
    copy(id, '2026-01-10T22:00:00.000Z');
    upkeep(id, '2026-01-10T23:30:00.000Z', UPKEEP);
    health(id, '2026-01-11T06:00:00.000Z');
    // Ремонт — раз на тиждень, тож чотири доби ще свіжі.
    expect(states(await row(id))).toEqual(all('warning', { backup: 'error', repair: 'ok', connection: 'ok' }));
    expect((await row(id)).cells).toMatchObject({
      sftp: { text: 'Прострочено: свіжого результату немає, востаннє 11.01, 00:00', at: '2026-01-10T22:00:00.000Z', action: expect.any(String) },
      baza: { meaning: expect.stringContaining('навмисно') },
    });
    // Без зв'язку решта старіє за тими самими правилами.
    db.prepare("UPDATE servers SET last_seen_at = '2026-01-11T06:00:00.000Z', last_heartbeat_at = NULL").run();
    expect(states(await row(id))).toEqual(all('warning', { backup: 'error', repair: 'ok', connection: 'error' }));
  });

  it('сервер робочого часу: вихідні — не прострочення; вимкнений — сірий зв’язок', async () => {
    const { add, copy, upkeep, health, row, db } = await setup();
    const id = add('OFFICE', 'working-hours');
    copy(id, '2026-01-11T14:00:00.000Z');
    upkeep(id, '2026-01-11T14:30:00.000Z', UPKEEP);
    health(id, '2026-01-11T15:00:00.000Z');
    db.prepare("UPDATE servers SET last_seen_at = '2026-01-11T15:00:00.000Z', last_heartbeat_at = NULL").run();
    expect(await row(id)).toMatchObject({ state: 'ok', cells: { connection: { state: 'none', text: 'Вимкнено: сервер робочого часу' } } });
    expect(states(await row(id))).toEqual(all('ok', { connection: 'none' }));
  });

  it('щойно поновлений зв’язок старої копії не освіжає', async () => {
    const { add, copy, row } = await setup();
    const id = add();
    copy(id, '2026-01-12T22:00:00.000Z');
    expect((await row(id)).cells).toMatchObject({ backup: { state: 'error' }, sftp: { state: 'warning' }, smb: { state: 'warning' }, connection: { state: 'ok' } });
  });
});

describe('стан серверів: ремонт бази', () => {
  it('SKIPPED результатом не є: діє попередній ремонт, а не «не заплановано»', async () => {
    const { add, upkeep, row } = await setup();
    const id = add();
    upkeep(id, '2026-01-11T23:30:00.000Z', UPKEEP);
    for (const day of ['12', '13']) {
      upkeep(id, `2026-01-${day}T23:30:00.000Z`, replace(UPKEEP, NOT_PLANNED));
    }
    expect((await row(id)).cells.repair).toMatchObject({ state: 'ok', at: '2026-01-11T23:30:00.000Z' });
  });

  it('невдалий ремонт не зеленіє від наступних пропусків', async () => {
    const { add, upkeep, row } = await setup();
    const id = add();
    upkeep(id, '2026-01-12T23:30:00.000Z', replace(UPKEEP, [REPAIR, 'FAIL', 'mdrepair завершився з кодом 2']));
    upkeep(id, '2026-01-13T23:30:00.000Z', replace(UPKEEP, NOT_PLANNED));
    expect((await row(id)).cells.repair).toMatchObject({ state: 'error', text: 'Ремонт бази не завершено', at: '2026-01-12T23:30:00.000Z', action: expect.stringContaining('Терміново') });
  });

  it('обрив ремонту знімає лише новіша вдала «Зупинка служб»', async () => {
    const { add, upkeep, row } = await setup();
    const id = add();
    const broken = 'не розпочато: попередню реставрацію обірвано, MODEL не підтверджено (OPERATIONS.md, код 43)';
    upkeep(id, '2026-01-10T23:30:00.000Z', UPKEEP);
    upkeep(id, '2026-01-11T23:30:00.000Z', replace(UPKEEP, [REPAIR, 'SKIPPED', broken]));
    const cell = async () => (await row(id)).cells.repair;
    const interrupted = { state: 'error', text: 'Попередній ремонт бази обірвався', at: '2026-01-11T23:30:00.000Z' };
    expect(await cell()).toMatchObject(interrupted);
    upkeep(id, '2026-01-12T23:30:00.000Z', replace(UPKEEP, NOT_PLANNED, ['Зупинка служб', 'SKIPPED', '']));
    expect(await cell()).toMatchObject(interrupted);
    upkeep(id, '2026-01-13T23:30:00.000Z', replace(UPKEEP, NOT_PLANNED));
    expect(await cell()).toMatchObject({ state: 'ok', at: '2026-01-10T23:30:00.000Z' });
  });

  it('пропущений запланований ремонт не затуляє попереднього збою', async () => {
    const { add, upkeep, row } = await setup();
    const id = add();
    upkeep(id, '2026-01-12T23:30:00.000Z', replace(UPKEEP, [REPAIR, 'FAIL', 'mdrepair завершився з кодом 2']));
    upkeep(id, '2026-01-13T23:30:00.000Z', replace(UPKEEP, [REPAIR, 'SKIPPED', 'вікно закрилося під час очікування lock/підготовки']));
    expect((await row(id)).cells.repair).toMatchObject({ state: 'error', text: 'Ремонт бази не завершено', at: '2026-01-12T23:30:00.000Z' });
  });

  it.each([
    ['вікно закрилося під час очікування lock/підготовки', 'warning'],
    ['скасовано після lock: ліміт поспіль-невдалих спроб', 'warning'],
    ['службу BRAVO не було зупинено', 'warning'],
    ['скасовано після lock: слот уже виконано іншим прогоном', 'ok'],
    ['скасовано після lock: тижнева квота спожита примусовою', 'ok'],
    ['цього тижня вже виконано примусову', 'ok'],
    ['не заплановано на цей запуск', 'ok'],
    ['вимкнено', 'none'],
  ])('ремонту не було: %s', async (why, state) => {
    const { add, upkeep, row } = await setup();
    const id = add();
    upkeep(id, '2026-01-11T23:30:00.000Z', UPKEEP);
    upkeep(id, '2026-01-12T23:30:00.000Z', replace(UPKEEP, [REPAIR, 'SKIPPED', why]));
    upkeep(id, '2026-01-13T23:30:00.000Z', replace(UPKEEP, why === 'вимкнено' ? [REPAIR, 'SKIPPED', why] : NOT_PLANNED));
    expect((await row(id)).cells.repair).toMatchObject({ state, ...(state === 'warning' && { text: 'Запланований ремонт бази не відбувся', meaning: expect.any(String), action: expect.any(String), at: '2026-01-12T23:30:00.000Z' }) });
  });

  it('лише SKIPPED — сірий; обрив — за словником', async () => {
    const { add, upkeep, row } = await setup();
    const [never, broken] = [add('NEVER'), add('BROKEN')];
    for (const day of ['11', '12', '13']) {
      upkeep(never, `2026-01-${day}T23:30:00.000Z`, replace(UPKEEP, NOT_PLANNED));
    }
    expect((await row(never)).cells).toMatchObject({ repair: { state: 'none', at: null }, fileSize: { state: 'ok' } });
    upkeep(broken, '2026-01-10T23:30:00.000Z', UPKEEP);
    upkeep(broken, '2026-01-13T23:30:00.000Z', replace(UPKEEP, [REPAIR, 'SKIPPED', 'попередній ремонт обірвано'], ['Контроль діапазонів ID', 'WARN', 'перевищено поріг 90%: 1']));
    expect((await row(broken)).cells.repair).toMatchObject({ state: 'warning', text: 'Попередній ремонт бази обірвався' });
  });

  it.each([
    // Той самий день UTC, різні доби за Києвом: 07.01, 00:30 і 06.01, 23:30.
    ['7 днів', '2026-01-06T22:30:00.000Z', 'ok', 'Гаразд'],
    ['8 днів', '2026-01-06T21:30:00.000Z', 'warning', 'Не виконано за 7 днів, востаннє 06.01, 23:30'],
  ])('%s від останнього успішного', async (_name, at, state, text) => {
    const { add, upkeep, row } = await setup();
    const id = add();
    upkeep(id, at, UPKEEP);
    upkeep(id, '2026-01-13T23:30:00.000Z', replace(UPKEEP, NOT_PLANNED));
    expect((await row(id)).cells.repair).toMatchObject({ state, text, at });
  });
});

describe('стан серверів: копія, хмара, папка, BAZA', () => {
  it('успіх BAZA не зеленить копії, успіх копії — BAZA', async () => {
    const { add, copy, sync, row } = await setup();
    const [failedCopy, failedBaza] = [add('A'), add('B')];
    copy(failedCopy, '2026-01-13T22:00:00.000Z', [['Перевірка вільного місця'], ['Архівація MODEL', 'ERROR', 'SourceFileLocked']], { status: 'FAILED', exitCode: 40 });
    sync(failedCopy, '2026-01-14T02:00:00.000Z', 'SUCCESS', { exitCode: 0, components: { BAZA_APP: { status: 'OK', success: true, error: '' } } });
    expect((await row(failedCopy)).cells).toMatchObject({ backup: { state: 'error', text: 'Копію не створено. Резервну копію бази (MODEL) не створено' }, sftp: { state: 'none' }, baza: { state: 'ok' } });

    copy(failedBaza, '2026-01-13T22:00:00.000Z');
    sync(failedBaza, '2026-01-14T02:00:00.000Z', 'ERROR', { exitCode: 50, components: { BAZA_APP: { status: 'MUTATION_VIOLATION', success: false, error: 'змінено вже підтверджені файли: 3' } } });
    expect((await row(failedBaza)).cells).toMatchObject({
      backup: { state: 'ok' }, sftp: { state: 'ok' },
      baza: { state: 'error', text: 'Синхронізацію BAZA з хмарою зупинено: файли відрізняються від уже переданих', action: expect.stringContaining('нічого не видаляйте') },
    });
  });

  it('збій BAZA в нічному прогоні стану копії в хмарі не змінює', async () => {
    const { add, copy, row } = await setup();
    const id = add();
    copy(id, '2026-01-13T22:00:00.000Z', replace(COPY, ['SFTP: BAZA_APP', 'ERROR', 'INCOMPLETE: 2']));
    expect((await row(id)).cells).toMatchObject({ backup: { state: 'ok' }, sftp: { state: 'ok' }, baza: { state: 'error' } });
  });

  it('синхронізація без роботи BAZA не зеленить', async () => {
    const { add, sync, row } = await setup();
    const [off, busy] = [add('OFF'), add('BUSY')];
    sync(off, '2026-01-14T02:00:00.000Z', 'SUCCESS', { exitCode: 0, earlyTermination: true });
    expect((await row(off)).cells.baza).toMatchObject({ state: 'none', text: 'Вимкнено на цьому сервері' });
    // Частину весь час синхронізує інший процес: останній успіх — чотири доби тому.
    sync(busy, '2026-01-10T02:00:00.000Z', 'SUCCESS', { exitCode: 0, components: { BAZA_APP: { status: 'OK', success: true } } });
    sync(busy, '2026-01-14T02:00:00.000Z', 'SUCCESS', { exitCode: 0, runOutcome: 'ПРОПУЩЕНО (інший процес синхронізує компонент)', components: { BAZA_APP: { status: 'SKIPPED_CONCURRENT', success: false } } });
    expect((await row(busy)).cells.baza).toMatchObject({ state: 'warning', at: '2026-01-10T02:00:00.000Z' });
  });

  it('вимкнені папка й BAZA — сірі; збій хмари — її слова; невдалий пізніший запуск хмари не зеленить', async () => {
    const { add, copy, event, row } = await setup();
    const [local, refused, early] = [add('LOCAL'), add('REFUSED'), add('EARLY')];
    copy(local, '2026-01-13T22:00:00.000Z', without(without(COPY, 'BAZA'), 'NAS'));
    expect((await row(local)).cells).toMatchObject({ backup: { state: 'ok' }, sftp: { state: 'ok' }, smb: { state: 'none', text: 'Вимкнено на цьому сервері' }, baza: { state: 'none' } });
    copy(refused, '2026-01-12T22:00:00.000Z');
    copy(refused, '2026-01-13T22:00:00.000Z', replace(COPY, ['SFTP: резервні копії', 'ERROR', 'немає з’єднання']));
    expect((await row(refused)).cells).toMatchObject({ backup: { state: 'ok' }, sftp: { state: 'error', text: 'Хмара не прийняла копію, у мережевій папці вона є' }, smb: { state: 'ok' } });
    // Наступний запуск до хмари не дійшов: останній результат хмари — досі збій.
    event(refused, 'backup', 'ERROR', '2026-01-14T01:00:00.000Z', { earlyTermination: true, exitCode: 31 });
    expect((await row(refused)).cells).toMatchObject({ backup: { state: 'error', text: 'Немає збереженого пароля' }, sftp: { state: 'error', text: 'Збій копії в хмарі' } });
    copy(early, '2026-01-13T22:00:00.000Z');
    event(early, 'backup', 'ERROR', '2026-01-14T01:00:00.000Z', { earlyTermination: true, exitCode: 40, problems: ['D: вільно 1 ГБ'] });
    expect((await row(early)).cells).toMatchObject({ backup: { state: 'error' }, disk: { state: 'error', text: 'Замало місця на диску' }, sftp: { state: 'ok' } });
  });

  it('передана частина неповної копії свіжою не є', async () => {
    const { add, copy, row } = await setup();
    const id = add();
    copy(id, '2026-01-11T22:00:00.000Z');
    copy(id, '2026-01-13T22:00:00.000Z', replace(COPY, ['Архівація MODEL', 'ERROR']), { status: 'INCOMPLETE', exitCode: 40 });
    expect((await row(id)).cells).toMatchObject({ backup: { state: 'error' }, sftp: { state: 'warning', at: '2026-01-11T22:00:00.000Z' } });
  });
});

describe('стан серверів: перевірка стану пам’ятає збій', () => {
  const BUSY = 'відкладено: WinSCP зайнятий іншою операцією';
  const checks = (status: string, details: string | null = null): Stage[] => [['Керовані служби'], ['SFTP: резервні копії', status, details], ['SFTP: BAZA_APP', status, details], ['NAS/SMB'], ['Сповіщення', 'SKIPPED', 'NotRequired']];

  it('пропущена перевірка хмари збою не скасовує; справжня — скасовує', async () => {
    const { add, copy, health, row } = await setup();
    const id = add();
    copy(id, '2026-01-13T22:00:00.000Z');
    health(id, '2026-01-14T02:00:00.000Z', checks('ERROR', 'проблем: 1'));
    health(id, '2026-01-14T06:30:00.000Z', checks('SKIPPED', BUSY));
    expect((await row(id)).cells).toMatchObject({
      sftp: { state: 'error', text: 'Збій копії в хмарі', at: '2026-01-14T02:00:00.000Z' }, baza: { state: 'error', at: '2026-01-14T02:00:00.000Z' }, smb: { state: 'ok' },
    });
    health(id, '2026-01-14T06:40:00.000Z', checks('OK'));
    expect((await row(id)).cells).toMatchObject({ sftp: { state: 'ok' }, baza: { state: 'ok' } });
  });

  it('пізніша копія та синхронізація збій закривають', async () => {
    const { add, health, copy, sync, row } = await setup();
    const id = add();
    copy(id, '2026-01-13T22:00:00.000Z');
    health(id, '2026-01-14T01:00:00.000Z', checks('ERROR', 'проблем: 1'));
    health(id, '2026-01-14T06:30:00.000Z', checks('SKIPPED', BUSY));
    sync(id, '2026-01-14T02:00:00.000Z', 'SUCCESS', { exitCode: 0, components: { BAZA_APP: { status: 'COMPLETE', success: true } } });
    expect((await row(id)).cells).toMatchObject({ sftp: { state: 'error' }, baza: { state: 'ok' } });
    copy(id, '2026-01-14T03:00:00.000Z');
    expect((await row(id)).cells).toMatchObject({ sftp: { state: 'ok' }, baza: { state: 'ok' } });
  });
});

describe('BAZA в хмарі: збій закриває пізніша повна передача тієї самої частини', () => {
  const sent = (status: string, part = 'BAZA_APP') => ({ exitCode: 0, components: { [part]: { status, success: status !== 'SKIPPED_CONCURRENT' } } });
  const nightly = (details: string) => replace(COPY, ['SFTP: BAZA_APP', 'ERROR', details]);

  async function seen(details: string) {
    const ctx = await setup();
    const id = ctx.add();
    ctx.healthy(id);
    ctx.copy(id, '2026-01-13T22:30:00.000Z', nightly(details));
    const look = async () => {
      const card = (await ctx.get('/servers')).servers.find((server: { id: string }) => server.id === id);
      return { keys: card.attention.map(({ key }: { key: string }) => key), group: card.group, baza: (await ctx.row(id)).cells.baza.state };
    };
    return { ...ctx, id, look };
  }
  const RED = { keys: ['backup:SFTP: BAZA_APP'], group: 'action', baza: 'error' };
  const GREEN = { keys: [], group: 'ok', baza: 'ok' };

  it('звичайний збій', async () => {
    const { id, sync, look } = await seen('INCOMPLETE: не передано файлів: 2');
    expect(await look()).toEqual(RED);
    // Давніша передача, інша частина й зайнятий компонент нічого не доводять.
    sync(id, '2026-01-13T21:00:00.000Z', 'SUCCESS', sent('COMPLETE'));
    sync(id, '2026-01-14T01:00:00.000Z', 'SUCCESS', sent('COMPLETE', 'BAZA_WWW'));
    sync(id, '2026-01-14T02:00:00.000Z', 'SUCCESS', sent('SKIPPED_CONCURRENT'));
    expect(await look()).toEqual(RED);
    sync(id, '2026-01-14T03:00:00.000Z', 'SUCCESS', sent('COMPLETE'));
    expect(await look()).toEqual(GREEN);
  });

  it('зупинку захисту знімає лише COMPLETE тієї ж частини', async () => {
    const { id, sync, copy, look, row } = await seen('MUTATION_VIOLATION: змінено вже підтверджені файли: 3');
    sync(id, '2026-01-14T01:00:00.000Z', 'SUCCESS', sent('COMPLETE', 'BAZA_WWW'));
    sync(id, '2026-01-14T02:00:00.000Z', 'SUCCESS', sent('MUTATION_AUTO_ARCHIVED'));
    sync(id, '2026-01-14T02:30:00.000Z', 'SUCCESS', sent('LEGACY_OK'));
    expect(await look()).toEqual(RED);
    // Передачу вимкнули: картка бачить лише останню ніч, а таблиця пам’ятає.
    copy(id, '2026-01-14T03:00:00.000Z', without(COPY, 'BAZA'));
    sync(id, '2026-01-14T04:00:00.000Z', 'SUCCESS', { exitCode: 0, earlyTermination: true });
    expect((await row(id)).cells.baza).toMatchObject({ state: 'error', text: expect.stringContaining('зупинено'), at: '2026-01-13T22:30:00.000Z' });
    sync(id, '2026-01-14T05:00:00.000Z', 'SUCCESS', sent('COMPLETE'));
    expect(await look()).toEqual(GREEN);
  });

  it('збій синхронізації закриває нічна передача; решта проблем прогону лишається', async () => {
    const { add, healthy, copy, sync, get, row } = await setup();
    const [id, other] = [add('A'), add('B')];
    for (const one of [id, other]) {
      healthy(one);
    }
    sync(id, '2026-01-13T20:00:00.000Z', 'ERROR', { exitCode: 50, components: { BAZA_APP: { status: 'INCOMPLETE', success: false, error: 'не передано файлів: 1' } } });
    copy(other, '2026-01-13T22:30:00.000Z', replace(nightly('INCOMPLETE: 2'), ['Перевірка вільного місця', 'WARNING']));
    sync(other, '2026-01-14T03:00:00.000Z', 'SUCCESS', sent('COMPLETE'));
    const { servers } = await get('/servers');
    const attention = (wanted: string) => servers.find((server: { id: string }) => server.id === wanted).attention;
    expect(attention(id)).toEqual([]);
    expect(await row(id)).toMatchObject({ state: 'ok' });
    expect(attention(other)).toMatchObject([{ key: 'backup:last', level: 'warning', text: 'Резервна копія: замало місця на диску' }]);
    expect((await row(other)).cells).toMatchObject({ baza: { state: 'ok' }, disk: { state: 'warning' } });
  });
});

describe('стан серверів: решта стовпців', () => {
  it('спокійна перевірка стану не жовтить нічого', async () => {
    const { add, healthy, event, row } = await setup();
    const id = add();
    healthy(id);
    const quiet = (at: string, logWarningCount: number) =>
      event(id, 'health', 'WARNING', at, { exitCode: 10, warnCount: 0, errorCount: 0, logWarningCount, toolIntegrityShouldBlock: false, stages: stagesOf([['Керовані служби']]) }, RUNNING);
    quiet('2026-01-14T06:10:00.000Z', 1);
    quiet('2026-01-14T06:20:00.000Z', 3);
    quiet('2026-01-14T06:30:00.000Z', 3);
    expect(await row(id)).toMatchObject({ state: 'ok', other: null });
  });

  it('журнали — гірший із двох; вимкнений крок — сірий; номери й розмір — свої слова', async () => {
    const { add, upkeep, row } = await setup();
    const [bad, off] = [add('BAD'), add('OFF')];
    upkeep(bad, '2026-01-13T23:30:00.000Z', replace(UPKEEP, ['Trace: добовий архів і SFTP', 'WARN', 'пароль архівів недоступний'], ['Контроль діапазонів ID', 'WARN', 'перевищено поріг 90%: 1'], ['Перевірка розмірів .md', 'FAIL']));
    expect((await row(bad)).cells).toMatchObject({
      logs: { state: 'warning', text: 'Архів журналів не створено або не передано' }, ids: { state: 'warning', text: 'Вільні ID закінчуються: заповнено більше 90%' },
      fileSize: { state: 'error', text: 'Файл бази завеликий' }, disk: { state: 'ok' },
    });
    upkeep(off, '2026-01-12T23:30:00.000Z', UPKEEP);
    upkeep(off, '2026-01-13T23:30:00.000Z', replace(UPKEEP, ['Перевірка розмірів .md', 'SKIPPED', 'вимкнено'], ['Обробка trace і логів', 'SKIPPED', 'вимкнено'], ['Trace: добовий архів і SFTP', 'SKIPPED', 'вимкнено']));
    expect((await row(off)).cells).toMatchObject({ fileSize: { state: 'none' }, logs: { state: 'none', text: 'Вимкнено на цьому сервері' }, ids: { state: 'ok' } });
  });

  it('служби: зупинена — збій, навмисно вимкнені — ні, давній знімок — прострочено', async () => {
    const { add, health, row } = await setup();
    const [stopped, disabled, old] = [add('STOPPED'), add('DISABLED'), add('OLD')];
    health(stopped, '2026-01-14T06:00:00.000Z', [['Керовані служби', 'ERROR']], [{ name: 'BRAVO', status: 'stopped', startMode: 'Automatic' }, { name: 'exchangAPI', status: 'stopped', startMode: 'Automatic' }]);
    expect((await row(stopped)).cells.services).toMatchObject({ state: 'error', text: 'Служба BRAVO: зупинена (і ще 1)' });
    health(disabled, '2026-01-14T06:00:00.000Z', [['Керовані служби']], [{ name: 'BRAVO', status: 'stopped', startMode: 'Disabled' }]);
    expect((await row(disabled)).cells.services).toMatchObject({ state: 'none', text: 'Усі служби вимкнено навмисно' });
    health(old, '2026-01-12T06:00:00.000Z');
    expect((await row(old)).cells.services).toMatchObject({ state: 'warning', text: expect.stringContaining('Прострочено') });
  });

  it('проблему без свого стовпця видно біля назви', async () => {
    const { add, healthy, health, row } = await setup();
    const id = add();
    healthy(id);
    health(id, '2026-01-14T06:30:00.000Z', [['Керовані служби'], ['Сповіщення', 'ERROR', 'NotSent']]);
    expect(await row(id)).toMatchObject({ state: 'error', other: { state: 'error', text: 'Збій надсилання повідомлення' } });
    expect(states(await row(id))).toEqual(all('ok'));
  });

  // Кожен відомий крок зі збоєм: картка критична, отже в таблиці є червоне.
  it.each([
    ...COPY.map(([name]) => ['backup', name]), ['backup', 'Перевірка середовища'], ['backup', 'Очищення старих backup generation'], ['backup', 'Post-backup health'], ['backup', 'Новий крок'],
    ...UPKEEP.map(([name]) => ['maintenance', name]), ['maintenance', 'Очистка старих даних/логів'], ['maintenance', 'Новий крок'],
    ...['Керовані служби', 'Локальні резервні копії', 'BAZA_APP (локальна копія)', 'SFTP: резервні копії', 'NAS/SMB', 'SFTP: BAZA_APP', 'Відновлюваність (restore drill)', 'Новий крок'].map((name) => ['health', name]),
  ])('не суперечить картці: %s, %s', async (stream, name) => {
    const ctx = await setup();
    const id = ctx.add();
    ctx.healthy(id);
    const broken = (stages: Stage[]): Stage[] => (stages.some(([one]) => one === name) ? replace(stages, [name, 'ERROR']) : [...stages, [name, 'ERROR']]);
    const at = '2026-01-14T06:40:00.000Z';
    if (stream === 'backup') ctx.copy(id, at, broken(COPY));
    else if (stream === 'maintenance') ctx.upkeep(id, at, broken(UPKEEP));
    else ctx.health(id, at, broken([['Керовані служби']]));
    const [card] = (await ctx.get('/servers')).servers;
    expect(card.group).toBe('action');
    const found = await ctx.row(id);
    expect(found.state).toBe('error');
    expect(found.other === null).toBe(name !== 'Новий крок' || stream === 'backup');
  });

  // Група «дія» чи «перегляд» в огляді — рядок не «Гаразд». Виняток —
  // ріст записів у журналі: про етапи він не свідчить.
  it('чого не надходило або давно немає — рядок не «Гаразд»', async () => {
    const { add, healthy, copy, upkeep, health, get, row, status } = await setup();
    const [noUpkeep, noHealth, allOff] = [add('NO-UPKEEP'), add('NO-HEALTH'), add('ALL-OFF')];
    copy(noUpkeep, '2026-01-13T22:00:00.000Z');
    health(noUpkeep, '2026-01-14T06:00:00.000Z');
    copy(noHealth, '2026-01-13T22:00:00.000Z');
    upkeep(noHealth, '2026-01-13T23:30:00.000Z', UPKEEP);
    copy(allOff, '2026-01-13T22:00:00.000Z');
    health(allOff, '2026-01-14T06:00:00.000Z');
    upkeep(allOff, '2026-01-05T06:00:00.000Z', UPKEEP.map(([name]) => [name, 'SKIPPED', 'вимкнено']));
    healthy(add('GOOD'));
    expect(await row(noUpkeep)).toMatchObject({ state: 'warning', other: { state: 'warning', text: 'Обслуговування: ще не надходило' } });
    expect(await row(noHealth)).toMatchObject({ state: 'warning', other: { text: 'Перевірка стану: ще не надходило' } });
    expect(await row(allOff)).toMatchObject({ state: 'warning', other: { text: 'Обслуговування: немає свіжих даних з 05.01, 08:00' }, cells: { logs: { state: 'none' } } });
    const groups = new Map((await get('/servers')).servers.map((server: { id: string; group: string }) => [server.id, server.group]));
    for (const { serverId, state } of (await status()).servers) {
      expect(state === 'ok').toBe(groups.get(serverId) === 'ok');
    }
  });

  it('події шукаються за індексом', async () => {
    const { add, upkeep, db, status } = await setup();
    upkeep(add(), '2026-01-13T23:30:00.000Z', replace(UPKEEP, NOT_PLANNED));
    const prepare = vi.spyOn(db, 'prepare');
    await status();
    const sql = prepare.mock.calls.map(([text]) => text).find((text) => text.includes('OFFSET 1'))!;
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('s', 'maintenance') as { detail: string }[];
    expect(plan.map(({ detail }) => detail)).toEqual([expect.stringContaining('SEARCH events USING INDEX idx_events_server_stream_time (server_id=? AND stream=?)')]);
  });
});

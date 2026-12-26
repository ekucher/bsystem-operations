import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Severity } from '../schemas.js';
import { addApprovedServer, buildTestApp, createTestUser } from '../testUtils.js';
import { QUIET_HEALTH_SQL } from '../nightSummary.js';

// 14.01.2026, 09:00 за Києвом: остання ніч — 13→14.
const NOW = '2026-01-14T07:00:00.000Z';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const stage = (name: string, status: string, details: string | null = null) => ({ name, status, details, durationMs: 1000 });
const LOCAL = [stage('Перевірка середовища', 'OK'), stage('Архівація MODEL', 'OK')];
const SFTP_OK = stage('SFTP: резервні копії', 'OK');
const SFTP_BAD = stage('SFTP: резервні копії', 'ERROR', 'немає з’єднання');

async function setup() {
  const ctx = buildTestApp({ sessionTtlHours: 1000 });
  await createTestUser(ctx.repository, 'admin', 'test-password');
  await createTestUser(ctx.repository, 'viewer', 'test-password', 'viewer');
  const login = async (username: string): Promise<string> =>
    (await request(ctx.app).post('/api/v1/auth/login').send({ username, password: 'test-password' })).headers['set-cookie'][0];
  const [admin, viewer] = [await login('admin'), await login('viewer')];
  const get = (url: string, cookie = viewer) => request(ctx.app).get(`/api/v1/admin${url}`).set('Cookie', cookie);
  const send = (method: 'post' | 'put' | 'delete', url: string, body?: object, cookie = admin) =>
    request(ctx.app)[method](`/api/v1/admin${url}`).set('Cookie', cookie).set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send(body);
  const add = (hostname = 'SRV-01', code = '00000000') => {
    const { id } = addApprovedServer(ctx.repository, hostname, '2025-12-01T10:00:00.000Z');
    ctx.db.prepare('UPDATE servers SET institution_code = ? WHERE id = ?').run(code, id);
    ctx.repository.closeKeyIssuance(id, ctx.repository.getServer(id)!.api_key_hash!);
    ctx.repository.touchLastSeen(id, NOW, { bravoVersion: '5.3.0' });
    return id;
  };
  const event = (serverId: string, category: string, severity: Severity, at: string, details: object = {}, services?: unknown[]) =>
    ctx.repository.insertEvent({
      serverId, category, severity, now: new Date().toISOString(), occurredAt: at,
      payload: { message: 'подія', component: category === 'backup' ? 'Archive' : 'X', details, services } as never,
    });
  // Прогін: ніч за київським часом початку, наприклад «20260113_230000».
  const backup = (serverId: string, generationId: string, at: string, stages: object[], extra: object = {}) => {
    const bad = stages.some((s) => (s as { status: string }).status === 'ERROR');
    event(serverId, 'backup', bad ? 'ERROR' : 'SUCCESS', at, {
      generationId, status: 'COMPLETE', exitCode: bad ? 50 : 0, publishedComponentCount: 3, enabledComponentCount: 3, durationMs: 3_600_000, stages, ...extra,
    });
  };
  const healthy = (serverId: string) => {
    event(serverId, 'health', 'SUCCESS', '2026-01-14T06:00:00.000Z');
    event(serverId, 'maintenance', 'SUCCESS', '2026-01-13T23:30:00.000Z', { durationMs: 1_800_000, stages: [stage('Зупинка служб', 'OK')] });
  };
  const overview = async () => (await get('/servers')).body;
  return { ...ctx, admin, viewer, get, send, add, event, backup, healthy, overview };
}

const FAILED = { status: 'FAILED', exitCode: 41 };

describe('огляд', () => {
  it('порожній парк', async () => {
    const { overview, get } = await setup();
    expect(await overview()).toMatchObject({ servers: [], tags: [], summary: { total: 0, fresh: 0, commonCauses: [], silent: null, lastSignalAt: null } });
    expect((await get('/fleet/nights')).body).toMatchObject({ servers: [], columns: [{ total: 0 }] });
    expect((await get('/events')).body).toEqual({ events: [], next: null });
  });

  it('збій SFTP: копія свіжа, але потрібна дія; паспорта немає', async () => {
    const { add, backup, healthy, overview } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260112_230000', '2026-01-12T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_BAD]);
    const { servers: [server], summary } = await overview();
    expect(server).toMatchObject({
      group: 'action', since: 'new', passport: null, failedNightsInRow: 0,
      copies: {
        fresh: true, localOkAt: '2026-01-13T22:00:00.000Z', localOnly: false,
        sftp: { state: 'failed', at: '2026-01-12T22:00:00.000Z' }, smb: { state: 'off', at: null }, parts: { published: 3, enabled: 3 },
      },
    });
    expect(server.attention.map((r: { key: string }) => r.key)).toEqual(['offsite:sftp']);
    expect(summary).toMatchObject({ total: 1, fresh: 1, groups: { action: 1 }, since: { new: 1, ongoing: 0, resolved: 0 } });
    expect(JSON.stringify(server)).not.toMatch(/hash/);
  });

  it('неповна копія, передана на SFTP, не оновлює дати останньої переданої копії', async () => {
    const { add, backup, healthy, overview } = await setup();
    const id = add();
    healthy(id);
    const SMB_OK = stage('Копіювання архівів на NAS/SMB', 'OK');
    backup(id, '20260112_230000', '2026-01-12T22:00:00.000Z', [...LOCAL, SFTP_OK, SMB_OK]);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, stage('Архівація BLOG', 'ERROR', 'файл зайнято'), SFTP_OK, SMB_OK],
      { status: 'INCOMPLETE', exitCode: 40, publishedComponentCount: 2 });
    const { servers: [server] } = await overview();
    expect(server.copies).toMatchObject({
      localOkAt: '2026-01-12T22:00:00.000Z', fresh: false,
      sftp: { at: '2026-01-12T22:00:00.000Z' }, smb: { at: '2026-01-12T22:00:00.000Z' },
    });
  });

  it('30+ годин збоїв SFTP не роблять копію простроченою; поле 1.0 лишається яким було', async () => {
    const { add, backup, healthy, overview } = await setup();
    const id = add();
    healthy(id);
    for (const day of ['11', '12', '13']) {
      backup(id, `202601${day}_230000`, `2026-01-${day}T22:00:00.000Z`, [...LOCAL, SFTP_BAD]);
    }
    const { servers: [server] } = await overview();
    expect(server.backupOverdue).toBe(true);
    expect(server.copies.fresh).toBe(true);
    expect(server.attention.map((r: { key: string }) => r.key)).toEqual(['offsite:sftp']);
    expect(server.since).toBe('ongoing');
  });

  it('копіювання поза сервер вимкнено — спокійна позначка в «Гаразд»', async () => {
    const { add, backup, healthy, overview, get } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260112_230000', '2026-01-12T22:00:00.000Z', LOCAL);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', LOCAL);
    const { servers: [server] } = await overview();
    expect(server).toMatchObject({ group: 'ok', attention: [], since: null, copies: { localOnly: true, fresh: true } });
    const { stages, servers } = (await get('/fleet/nights')).body;
    expect(servers[0].results).toEqual({ backup: 'ok', offsite: null, maintenance: 'ok', health: 'ok' });
    expect(stages.offsite.total).toBe(0);
  });

  it('збої поспіль рахуються без нічних пропусків; відновлення — «відновилися»', async () => {
    const { add, event, healthy, overview, backup } = await setup();
    const [bad, back] = [add('BAD'), add('BACK')];
    for (const id of [bad, back]) {
      healthy(id);
      event(id, 'backup', 'ERROR', '2026-01-11T21:05:00.000Z', { ...FAILED, generationId: '20260111_230000' });
      event(id, 'backup', 'ERROR', '2026-01-12T21:05:00.000Z', { ...FAILED, generationId: '20260112_230000' });
    }
    event(bad, 'backup', 'ERROR', '2026-01-13T21:05:00.000Z', { ...FAILED, generationId: '20260113_230000' });
    backup(back, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    const { servers, summary } = await overview();
    const find = (id: string) => servers.find((s: { id: string }) => s.id === id);
    expect(find(bad)).toMatchObject({ failedNightsInRow: 3, since: 'ongoing', copies: { fresh: false } });
    expect(find(bad).attention.map((r: { text: string }) => r.text)).toContain('3 ночі поспіль без копії: копія не пройшла перевірку');
    expect(find(back)).toMatchObject({ failedNightsInRow: 0, since: 'resolved', group: 'ok' });
    expect(summary.since).toEqual({ new: 0, ongoing: 1, resolved: 1 });
  });

  it('спільна причина: від трьох серверів, інша аварія лишається окремо', async () => {
    const { add, backup, healthy, overview, event } = await setup();
    const ids = ['A', 'B', 'C', 'D'].map((name) => add(name));
    ids.forEach((id, i) => {
      healthy(id);
      backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, i < 2 ? SFTP_BAD : SFTP_OK]);
    });
    expect((await overview()).summary.commonCauses).toEqual([]);
    backup(ids[2], '20260114_020000', '2026-01-14T01:00:00.000Z', [...LOCAL, SFTP_BAD]);
    event(ids[0], 'maintenance', 'ERROR', '2026-01-14T02:00:00.000Z', { stages: [stage('Реставрація моделі', 'FAIL')] });
    event(ids[1], 'health', 'CRITICAL', '2026-01-14T06:30:00.000Z', { stages: [stage('SFTP: резервні копії', 'ERROR')] });
    const [cause] = (await overview()).summary.commonCauses;
    expect(cause).toMatchObject({ key: 'offsite:sftp', total: 4 });
    expect(new Set(cause.serverIds)).toEqual(new Set(ids.slice(0, 3)));
    expect(new Set(cause.groupedServerIds)).toEqual(new Set([ids[1], ids[2]]));
  });

  it('мовчать майже всі', async () => {
    const { add, db, overview } = await setup();
    ['A', 'B', 'C'].forEach((name) => add(name));
    db.exec("UPDATE servers SET last_seen_at = '2026-01-14T03:00:00.000Z', approved_at = '2025-12-01T10:00:00.000Z'");
    expect((await overview()).summary.silent).toEqual({ silent: 3, total: 3 });
  });

  it('менше частин копії: попередження, підтвердження, нове зменшення', async () => {
    const { add, backup, healthy, overview, send } = await setup();
    const id = add();
    expect((await send('post', `/servers/${id}/parts-accepted`)).status).toBe(409);
    healthy(id);
    const parts = (n: number) => ({ publishedComponentCount: n, enabledComponentCount: n });
    backup(id, '20260110_230000', '2026-01-10T22:00:00.000Z', LOCAL, parts(3));
    backup(id, '20260111_230000', '2026-01-11T22:00:00.000Z', LOCAL, parts(2));
    backup(id, '20260112_230000', '2026-01-12T22:00:00.000Z', LOCAL, parts(2));
    const texts = async () => (await overview()).servers[0].attention.map((r: { text: string }) => r.text);
    expect(await texts()).toContain('З 11.01 копіюється 2 частини, було 3');
    expect((await send('post', `/servers/${id}/parts-accepted`)).status).toBe(200);
    expect((await texts()).join()).not.toContain('копіюється');
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', LOCAL, parts(1));
    expect(await texts()).toContain('З 13.01 копіюється 1 частина, було 2');
  });
});

describe('нове проти стану добу тому', () => {
  it('інша критична проблема — нове; місця — за останнім прогоном', async () => {
    const { add, backup, event, healthy, overview } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260112_230000', '2026-01-12T22:00:00.000Z', [...LOCAL, SFTP_BAD]);
    backup(id, '20260113_230000', '2026-01-13T21:40:00.000Z', [...LOCAL, SFTP_OK]);
    backup(id, '20260114_010000', '2026-01-13T23:40:00.000Z', [...LOCAL, SFTP_BAD]);
    const row = async () => (await overview()).servers[0];
    expect(await row()).toMatchObject({ since: 'ongoing', copies: { sftp: { state: 'failed', at: '2026-01-13T21:40:00.000Z' } } });
    event(id, 'maintenance', 'ERROR', '2026-01-14T01:00:00.000Z', { exitCode: 60 });
    expect((await row()).since).toBe('new');
  });
});

describe('незрозумілі події й пропущені запуски', () => {
  it('не стирають попереднього збою', async () => {
    const { add, backup, event, healthy, overview, get } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260113_120500', '2026-01-13T11:00:00.000Z', [...LOCAL, SFTP_OK]);
    event(id, 'backup', 'ERROR', '2026-01-13T21:05:00.000Z', { ...FAILED, generationId: '20260113_230000' });
    event(id, 'maintenance', 'ERROR', '2026-01-14T00:00:00.000Z', { exitCode: 60, stages: [stage('Реставрація моделі', 'FAIL')] });
    const keys = async () => (await overview()).servers[0].attention.map((r: { key: string }) => r.key);
    const before = await keys();
    expect(before).toEqual(['backup:failed:код 41', 'maintenance:Реставрація моделі']);
    event(id, 'backup', 'SUCCESS', '2026-01-13T21:35:00.000Z', { status: 'НОВИЙ', exitCode: 0 });
    event(id, 'maintenance', 'WARNING', '2026-01-14T00:10:00.000Z', { earlyTermination: true, exitCode: 20 });
    expect(await keys()).toEqual([...before, 'backup:unrecognized']);
    expect((await overview()).servers[0].copies.fresh).toBe(false);
    expect((await get(`/servers/${id}`)).body).toMatchObject({ lastAttempt: { outcome: 'failed' }, lastMaintenance: { outcome: 'error' }, nights: expect.arrayContaining([expect.objectContaining({ night: '2026-01-13', maintenance: 'error' })]) });
  });

  it('сервер, підключений учора без копій, видно', async () => {
    const { overview, repository } = await setup();
    const { id } = addApprovedServer(repository, 'NEW', '2026-01-13T08:00:00.000Z');
    repository.closeKeyIssuance(id, repository.getServer(id)!.api_key_hash!);
    repository.touchLastSeen(id, NOW);
    const first = async () => (await overview()).servers[0].attention.find((r: { key: string }) => r.key === 'backup:first').level;
    expect(await first()).toBe('warning');
    vi.setSystemTime('2026-01-14T15:00:00.000Z');
    repository.touchLastSeen(id, '2026-01-14T15:00:00.000Z');
    expect(await first()).toBe('critical');
  });
});

describe('ночі', () => {
  it('прогони о 20:00 і 21:30 належать своїй ночі, попередня не порожня', async () => {
    const { add, backup, get } = await setup();
    const [early, late] = [add('EARLY'), add('LATE')];
    for (const day of ['12', '13']) {
      backup(early, `202601${day}_200000`, `2026-01-${day}T19:00:00.000Z`, LOCAL);
      backup(late, `202601${day}_213000`, `2026-01-${day}T19:50:00.000Z`, LOCAL);
    }
    const cells = async () => {
      const { body } = await get('/fleet/nights?days=2');
      return [body.latest, ...body.servers.map((s: { cells: string }) => s.cells)];
    };
    expect(await cells()).toEqual(['2026-01-13', 'OO', 'OO']);
    // Увечері 14-го: новий прогін уже є, огляд ще показує попередню ніч — і вона повна.
    vi.setSystemTime('2026-01-14T19:55:00.000Z');
    backup(early, '20260114_200000', '2026-01-14T19:00:00.000Z', LOCAL);
    backup(late, '20260114_213000', '2026-01-14T19:50:00.000Z', LOCAL);
    expect(await cells()).toEqual(['2026-01-13', 'OO', 'OO']);
    vi.setSystemTime('2026-01-14T20:05:00.000Z');
    expect(await cells()).toEqual(['2026-01-14', 'OO', 'OO']);
  });

  it('чотири смуги, переліки, стани ночі; до підключення й робочий час — сіре', async () => {
    const { add, backup, event, get, db } = await setup();
    const [ok, bad, silent, office, fresh] = ['OK', 'BAD', 'SILENT', 'OFFICE', 'NEW'].map((name) => add(name));
    db.prepare("UPDATE servers SET server_profile = 'working-hours' WHERE id = ?").run(office);
    db.prepare("UPDATE servers SET approved_at = '2026-01-13T10:30:00.000Z' WHERE id = ?").run(fresh);
    backup(office, '20260110_230000', '2026-01-10T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    backup(ok, '20260112_230000', '2026-01-12T22:00:00.000Z', [...LOCAL, SFTP_BAD]);
    backup(ok, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    event(bad, 'backup', 'ERROR', '2026-01-12T21:05:00.000Z', { status: 'INCOMPLETE', exitCode: 40, generationId: '20260112_230000' });
    event(bad, 'backup', 'WARNING', '2026-01-13T21:05:00.000Z', { earlyTermination: true, exitCode: 20 });
    event(ok, 'maintenance', 'ERROR', '2026-01-12T23:30:00.000Z');
    event(ok, 'maintenance', 'SUCCESS', '2026-01-13T23:30:00.000Z');
    const { body } = await get('/fleet/nights?from=2026-01-12&to=2026-01-13');
    const row = (id: string) => body.servers.find((s: { serverId: string }) => s.serverId === id);
    expect([ok, bad, silent, office, fresh].map((id) => row(id).cells)).toEqual(['LO', 'PN', 'NN', 'NN', '-N']);
    expect(row(ok).results).toEqual({ backup: 'ok', offsite: 'error', maintenance: 'error', health: 'none' });
    // Прогін, пропущений через зайняте блокування, копії не дав.
    expect((await get(`/servers/${bad}/nights`)).body.nights[0]).toMatchObject({ state: 'nodata', attempts: 0, reason: 'Не запускалося: ще тривала інша робота BRAVO' });
    expect(row(office).results.backup).toBe('off');
    expect(body.stages.backup).toMatchObject({ total: 4, counts: { ok: 1, warning: 0, error: 1, none: 2, off: 1 }, servers: { ok: [ok], error: [bad], off: [office] } });
    expect(body.columns.map((c: { total: number }) => c.total)).toEqual([4, 5]);
    expect(body.columns[1].counts).toEqual({ full: 1, local: 0, partial: 0, failed: 0, nodata: 4, wait: 0 });
    // До 08:00 результату останньої ночі ще чекають.
    vi.setSystemTime('2026-01-14T05:00:00.000Z');
    expect((await get('/fleet/nights')).body.servers.map((s: { cells: string }) => s.cells).sort()).toEqual(['.', '.', '.', '.', 'O']);
  });

  it('причину, збережену до «Хмари», показано новими словами', async () => {
    const { add, backup, db, get } = await setup();
    const id = add();
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_BAD]);
    db.prepare("UPDATE backup_nights SET reason = 'Збій копії на SFTP'").run();
    expect((await get(`/servers/${id}/nights?days=1`)).body.nights[0].reason).toBe('Збій копії в хмарі');
  });

  it('порожні ночі періоду не ховаються за однією повною', async () => {
    const { add, backup, event, get, db } = await setup();
    const id = add();
    const results = async (query: string) => (await get(`/fleet/nights?${query}`)).body.servers[0].results;
    backup(id, '20260107_230000', '2026-01-07T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    event(id, 'maintenance', 'SUCCESS', '2026-01-08T00:30:00.000Z');
    event(id, 'health', 'WARNING', '2026-01-08T00:30:00.000Z');
    const { body } = await get('/fleet/nights?days=7');
    expect(body.servers[0]).toMatchObject({ cells: 'ONNNNNN', results: { backup: 'none', offsite: 'none', maintenance: 'none', health: 'none' } });
    expect(body.stages.backup).toMatchObject({ total: 1, counts: { ok: 0, none: 1 } });
    expect(await results('from=2026-01-07&to=2026-01-07')).toEqual({ backup: 'ok', offsite: 'ok', maintenance: 'ok', health: 'warning' });
    // Ночі, якої ще чекають, успіх не заперечує.
    vi.setSystemTime('2026-01-08T20:30:00.000Z');
    expect((await results('days=2')).backup).toBe('ok');
    vi.setSystemTime(NOW);
    db.exec("UPDATE servers SET server_profile = 'working-hours'");
    const silent = { backup: 'none', offsite: 'none', maintenance: 'none', health: 'none' };
    // Три порожні ночі до кінця періоду для нього ще звичайні, чотири — уже тиша, навіть якщо вибрано одну ніч.
    expect(await results('from=2026-01-05&to=2026-01-10')).toEqual({ backup: 'ok', offsite: 'ok', maintenance: 'ok', health: 'warning' });
    expect((await results('from=2026-01-10&to=2026-01-10')).backup).toBe('off');
    expect(await results('from=2026-01-11&to=2026-01-11')).toEqual(silent);
    expect(await results('days=7')).toEqual(silent);
    expect(await results('days=1')).toEqual(silent);
    // До 08:00 тиша минулих ночей теж видна, доки нової копії немає.
    vi.setSystemTime('2026-01-14T05:00:00.000Z');
    expect((await results('days=1')).backup).toBe('none');
    backup(id, '20260113_170000', '2026-01-13T15:30:00.000Z', [...LOCAL, SFTP_OK]);
    expect((await results('days=1')).backup).toBe('ok');
    db.exec("DELETE FROM backup_nights WHERE night = '2026-01-13'");
    vi.setSystemTime('2026-01-15T07:00:00.000Z');
    expect(await results('days=8')).toEqual(silent);
    // Успіх посередині двох коротких пауз тиші не робить; довга пауза перед ним — робить.
    backup(id, '20260111_230000', '2026-01-11T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    expect((await results('days=8')).backup).toBe('ok');
    expect((await results('days=30')).backup).toBe('none');
    vi.setSystemTime(NOW);
    db.exec('DELETE FROM backup_nights');
    expect((await results('days=30')).backup).toBe('none');
  });

  it('брак копії важить більше за попередження, збій — більше за брак', async () => {
    const { add, backup, event, get } = await setup();
    const warned = add();
    const failed = add('FAILED');
    backup(warned, '20260107_230000', '2026-01-07T22:00:00.000Z', [...LOCAL, stage('SFTP: резервні копії', 'WARN')]);
    event(failed, 'backup', 'ERROR', '2026-01-07T22:00:00.000Z', { ...FAILED, generationId: '20260107_230000' });
    const { body } = await get('/fleet/nights?days=7');
    const row = (id: string, from = body) => from.servers.find((server: { serverId: string }) => server.serverId === id);
    expect(row(warned)).toMatchObject({ cells: 'WNNNNNN', results: { backup: 'none', offsite: 'none' } });
    expect(row(failed)).toMatchObject({ cells: 'FNNNNNN', results: { backup: 'error', offsite: 'error' } });
    expect(body.stages.backup.counts).toEqual({ ok: 0, warning: 0, error: 1, none: 1, off: 0 });
    const weeks = (await get('/fleet/nights?days=100')).body;
    expect([row(warned, weeks).cells.slice(-2), row(failed, weeks).cells.slice(-2)]).toEqual(['NN', 'FN']);
    expect((await get('/fleet/nights?from=2026-01-07&to=2026-01-07')).body.stages.backup.counts).toMatchObject({ warning: 1, error: 1 });
  });

  it('понад 90 ночей — тижні від понеділка; період обмежено', async () => {
    const { add, backup, get } = await setup();
    const id = add();
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', LOCAL);
    const ninety = (await get('/fleet/nights?days=90')).body;
    expect([ninety.granularity, ninety.columns.length]).toEqual(['night', 90]);
    const year = (await get('/fleet/nights?days=400')).body;
    expect(year.granularity).toBe('week');
    expect(year.columns.slice(1).every(({ from }: { from: string }) => new Date(from).getUTCDay() === 1)).toBe(true);
    expect(year.columns.at(-1)).toMatchObject({ from: '2026-01-12', to: '2026-01-13', total: 2, counts: { full: 1, nodata: 1 } });
    expect(year.servers[0].cells.at(-1)).toBe('N');
    expect(year.servers[0].cells).toHaveLength(year.columns.length);
    for (const query of ['days=401', 'days=0', 'from=2026-01-01', 'from=2026-01-05&to=2026-01-01', 'from=2026-02-30&to=2026-03-01', 'from=2024-01-01&to=2026-01-01', 'days=5&from=2026-01-01&to=2026-01-02']) {
      expect([query, (await get(`/fleet/nights?${query}`)).status]).toEqual([query, 400]);
    }
  });
});

describe('картка сервера', () => {
  it('остання успішна копія з етапами, пізніший збій, обслуговування', async () => {
    const { add, backup, event, get } = await setup();
    const id = add();
    backup(id, '20260112_230000', '2026-01-12T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    event(id, 'maintenance', 'SUCCESS', '2026-01-12T23:30:00.000Z', { durationMs: 1000, stages: [] });
    event(id, 'maintenance', 'ERROR', '2026-01-13T23:30:00.000Z', { durationMs: 1000, stages: [stage('Реставрація моделі', 'FAIL', 'код 2')] });
    event(id, 'backup', 'ERROR', '2026-01-13T21:05:00.000Z', { ...FAILED, generationId: '20260113_230000' });
    const { body } = await get(`/servers/${id}`);
    expect(body).toMatchObject({
      passport: null, latestNight: '2026-01-13', eventsNext: null,
      lastBackup: { outcome: 'ok', generationId: '20260112_230000', startedAt: '2026-01-12T21:00:00.000Z', sftp: 'ok', smb: 'off', stages: [{ status: 'ok' }, { status: 'ok' }, { name: 'SFTP: резервні копії' }] },
      lastAttempt: { outcome: 'failed', reasons: ['Копія не пройшла перевірку'] },
      lastMaintenance: { outcome: 'error', reasons: ['Ремонт бази не завершено'] },
      lastMaintenanceOk: { outcome: 'ok', finishedAt: '2026-01-12T23:30:00.000Z' },
    });
    expect(body.nights).toHaveLength(30);
    expect(body.nights.at(-1)).toMatchObject({ night: '2026-01-13', state: 'failed', maintenance: 'error', health: null });
    expect(body.events).toHaveLength(4);
  });

  it('без жодної події — порожньо, а не помилка', async () => {
    const { add, get } = await setup();
    const id = add();
    expect((await get(`/servers/${id}`)).body).toMatchObject({ lastBackup: null, lastAttempt: null, lastMaintenance: null, events: [], eventsNext: null });
    expect((await get(`/servers/${id}/services?days=7`)).body).toMatchObject({ services: [], maintenance: [] });
    expect((await get(`/servers/${id}/runs?days=7`)).body).toMatchObject({ plan: null, runs: [] });
    expect((await get(`/servers/${id}/history`)).body).toEqual({ entries: [], pastCase: null });
    expect((await get(`/servers/${id}/recovery`)).body).toMatchObject({ copies: [], lastFailedRun: null, baza: [], contact: null });
    for (const path of ['', '/events', '/nights', '/services', '/runs', '/history', '/recovery']) {
      expect((await get(`/servers/nope${path}`)).status).toBe(404);
    }
  });

  it('події посторінково: без пропусків і повторів, з відбором', async () => {
    const { add, event, get } = await setup();
    const [id, other] = [add('Північ-1', 'A/1'), add('SRV-02', '222')];
    // Однаковий час у кількох подій — межа сторінки може пройти між ними.
    for (let i = 0; i < 7; i += 1) {
      event(id, i % 2 ? 'health' : 'maintenance', i < 2 ? 'ERROR' : 'SUCCESS', '2026-01-13T10:00:00.000Z');
    }
    event(other, 'health', 'SUCCESS', '2026-01-13T11:00:00.000Z');
    const seen: number[] = [];
    let next: string | null = null;
    do {
      const { body } = await get(`/servers/${id}/events?limit=3${next ? `&before=${next}` : ''}`);
      seen.push(...body.events.map((e: { id: number }) => e.id));
      next = body.next;
    } while (next);
    expect(seen).toEqual([7, 6, 5, 4, 3, 2, 1]);
    const total = async (query: string) => (await get(`/events?${query}`)).body.events.length;
    expect(await total('')).toBe(8);
    expect(await total('result=bad')).toBe(2);
    expect(await total('kind=health')).toBe(4);
    expect(await total(`q=${encodeURIComponent('ПІВНІЧ')}`)).toBe(7);
    expect(await total('q=nothing')).toBe(0);
    expect(await total('from=2026-01-13&to=2026-01-13')).toBe(8);
    expect(await total('from=2026-01-01&to=2026-01-12')).toBe(0);
    expect((await get("/events?before=2026-01-13' OR 1=1_1")).status).toBe(400);
  });

  describe('спокійна перевірка стану', () => {
    const quiet = (logWarningCount: number) => ({
      stages: [stage('Керовані служби', 'OK'), stage('NAS/SMB', 'OK')], exitCode: 10, okCount: 2, warnCount: 0, errorCount: 0, logWarningCount, toolIntegrityShouldBlock: false,
    });
    // Кожні 4 години, остання — за годину до NOW.
    const checks = (id: string, counts: number[], send: Awaited<ReturnType<typeof setup>>['event']) =>
      counts.forEach((n, i) => send(id, 'health', 'WARNING', new Date(Date.parse(NOW) - (1 + 4 * (counts.length - 1 - i)) * 3_600_000).toISOString(), quiet(n)));

    it('сервер — «Гаразд», зі словами для картки, огляду, розкладу й подій', async () => {
      const { add, backup, healthy, event, get, overview } = await setup();
      const id = add();
      healthy(id);
      backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_OK]);
      checks(id, [3, 3, 3], event);
      const [server] = (await overview()).servers;
      expect(server).toMatchObject({ group: 'ok', attention: [], lastHealth: { outcome: 'ok', passed: 2, total: 2, logWarnings: 3, usualLogWarnings: 3 } });
      expect((await get(`/servers/${id}`)).body.nights.at(-1)).toMatchObject({ health: 'ok' });
      expect((await get(`/servers/${id}/runs?days=1`)).body.runs[0]).toMatchObject({ task: 'HEALTH', result: 'ok', text: 'Пройдено 2 з 2. У журналі попереджень: 3' });
      const { events } = (await get(`/servers/${id}/events?kind=health&limit=1`)).body;
      expect(events[0]).toMatchObject({ severity: 'WARNING', outcome: 'ok', title: 'Пройдено 2 з 2. У журналі попереджень: 3', reasons: [] });
    });

    it('записів побільшало двічі поспіль — «Переглянути»', async () => {
      const { add, backup, healthy, event, overview } = await setup();
      const id = add();
      healthy(id);
      backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_OK]);
      checks(id, [3, 3, 3, 4], event);
      expect((await overview()).servers[0]).toMatchObject({ group: 'ok', lastHealth: { logWarnings: 4, usualLogWarnings: 3 } });
      event(id, 'health', 'WARNING', '2026-01-14T06:30:00.000Z', quiet(4));
      expect((await overview()).servers[0]).toMatchObject({ group: 'review', attention: [{ key: 'health:log', level: 'warning', text: 'У журналі сервера стало більше попереджень: 4, зазвичай 3' }] });
    });

    it('відбір «з проблемами»: без спокійних, сторінки повні', async () => {
      const { add, event, get } = await setup();
      const id = add();
      for (let i = 0; i < 12; i += 1) {
        const at = new Date(Date.parse('2026-01-13T10:00:00.000Z') + i * 60_000).toISOString();
        event(id, 'health', 'WARNING', at, i % 4 === 0 ? { ...quiet(3), warnCount: 1 } : quiet(3));
      }
      for (const path of [`/servers/${id}/events`, '/events']) {
        const first = (await get(`${path}?result=bad&limit=2`)).body;
        expect(first.events.map((e: { id: number }) => e.id)).toEqual([9, 5]);
        expect((await get(`${path}?result=bad&limit=2&before=${first.next}`)).body).toMatchObject({ events: [{ id: 1 }], next: null });
      }
      expect((await get('/events')).body.events).toHaveLength(12);
    });

    it('відбір іде індексом за часом і не сортує', async () => {
      const { db } = await setup();
      for (const [index, where] of [['idx_events_time', 'server_id IN (SELECT value FROM json_each(?))'], ['idx_events_server_time', 'server_id = ?']]) {
        const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM events INDEXED BY ${index} WHERE ${where} AND severity <> 'SUCCESS' AND NOT ${QUIET_HEALTH_SQL}
          ORDER BY COALESCE(occurred_at, created_at) DESC, id DESC LIMIT 51`).all('x') as { detail: string }[]).map(({ detail }) => detail).join(' | ');
        expect(plan).toContain(index);
        expect(plan).not.toContain('TEMP B-TREE');
      }
    });
  });

  it('«Взяти в роботу» зі старої версії діє й за нових текстів', async () => {
    const { add, backup, healthy, event, send, overview } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    event(id, 'maintenance', 'ERROR', '2026-01-14T00:30:00.000Z', { exitCode: 60, stages: [stage('Перевірка розмірів .md', 'FAIL')] });
    // Ключ, який бачила людина у версії 1.1.0-dev.1.
    await send('put', `/servers/${id}/acknowledgement`, { problemKeys: ['maintenance:Перевірка розмірів .md'], until: '2026-01-15T06:00:00.000Z' });
    expect((await overview()).servers[0]).toMatchObject({
      attention: [{ key: 'maintenance:Перевірка розмірів .md', text: 'Обслуговування: файл бази завеликий', action: expect.stringContaining('Файл не видаляйте'), tech: expect.stringContaining('.md') }],
      acknowledgement: { active: true, newProblemKeys: [] },
    });
  });

  it('служби: зміни стану, вимкнена навмисно, старі дані — невідомо', async () => {
    const { add, event, get } = await setup();
    const id = add();
    const snapshot = (at: string, status: string) =>
      event(id, 'health', 'SUCCESS', at, {}, [{ name: 'BRAVO', status, startMode: 'Automatic' }, { name: 'BravoWeb', status: 'stopped', startMode: 'Disabled' }]);
    snapshot('2026-01-10T10:00:00.000Z', 'running');
    snapshot('2026-01-13T20:00:00.000Z', 'running');
    snapshot('2026-01-14T00:00:00.000Z', 'stopped');
    event(id, 'maintenance', 'SUCCESS', '2026-01-13T23:30:00.000Z', { durationMs: 1_800_000, stages: [stage('Зупинка служб', 'OK')] });
    const { body } = await get(`/servers/${id}/services?from=2026-01-10&to=2026-01-13`);
    expect(body.to).toBe(NOW);
    expect(body.maintenance).toEqual([{ from: '2026-01-13T23:00:00.000Z', to: '2026-01-13T23:30:00.000Z' }]);
    expect(body.services[0]).toMatchObject({
      name: 'BRAVO', state: 'stopped', since: '2026-01-14T00:00:00.000Z', knownFrom: '2026-01-10T10:00:00.000Z',
      spans: [
        { from: '2026-01-10T10:00:00.000Z', to: '2026-01-11T12:00:00.000Z', state: 'running' },
        { from: '2026-01-11T12:00:00.000Z', to: '2026-01-13T20:00:00.000Z', state: 'unknown' },
        { from: '2026-01-13T20:00:00.000Z', to: '2026-01-14T00:00:00.000Z', state: 'running' },
        { from: '2026-01-14T00:00:00.000Z', to: NOW, state: 'stopped' },
      ],
    });
    expect(body.services[1]).toMatchObject({ state: 'disabled', since: null });
    vi.setSystemTime('2026-01-16T07:00:00.000Z');
    expect((await get(`/servers/${id}/services?days=7`)).body.services[0].state).toBe('unknown');
  });

  it('запуски завдань: проміжне сповіщення не є запуском', async () => {
    const { add, backup, event, healthy, get } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', LOCAL);
    event(id, 'backup', 'CRITICAL', '2026-01-13T22:10:00.000Z', { problems: ['диск D: 3 ГБ'] });
    event(id, 'backup', 'WARNING', '2026-01-13T22:20:00.000Z', { earlyTermination: true, exitCode: 20 });
    event(id, 'backup', 'ERROR', '2026-01-14T02:00:00.000Z', { syncBaza: true, exitCode: 50 });
    const { runs } = (await get(`/servers/${id}/runs`)).body;
    expect(runs.map((r: { task: string; result: string }) => `${r.task} ${r.result}`)).toEqual(['HEALTH ok', 'SyncBAZA error', 'MAINTENANCE ok', 'ARCHIV skipped', 'ARCHIV ok']);
    expect(runs.at(-1)).toMatchObject({ startedAt: '2026-01-13T21:00:00.000Z', durationMs: 3_600_000 });
  });

  it('аварія: чотири останні повні копії, BAZA окремо, ночі замість видалених подій', async () => {
    const { add, backup, event, get, repository } = await setup();
    const id = add();
    for (const day of ['08', '09', '10', '11', '12']) {
      backup(id, `202601${day}_230000`, `2026-01-${day}T22:00:00.000Z`, [...LOCAL, stage('Локальна синхронізація BAZA_APP', 'OK'), SFTP_OK, stage('SFTP: BAZA_APP', 'ERROR')]);
    }
    event(id, 'backup', 'SUCCESS', '2026-01-13T10:00:00.000Z', { syncBaza: true, components: { BAZA_APP: { success: true }, BAZA_WWW: { success: false } } });
    event(id, 'backup', 'ERROR', '2026-01-13T21:05:00.000Z', { status: 'INCOMPLETE', exitCode: 40, generationId: '20260113_230000' });
    const { body } = await get(`/servers/${id}/recovery`);
    expect(body.copies.map((c: { generationId: string }) => c.generationId)).toEqual(['20260112_230000', '20260111_230000', '20260110_230000', '20260109_230000']);
    expect(body.copies[0].dataAt).toBe('2026-01-12T21:00:00.000Z');
    expect(body.lastFailedRun).toMatchObject({ outcome: 'partial' });
    expect(body.baza).toEqual([{ component: 'BAZA_APP', localAt: '2026-01-12T22:00:00.000Z', sftpAt: '2026-01-13T10:00:00.000Z' }]);
    repository.deleteEventsOlderThan('2026-02-01T00:00:00.000Z');
    const later = (await get(`/servers/${id}`)).body;
    expect(later.lastBackup).toMatchObject({ eventId: null, generationId: '20260112_230000', stages: null });
    expect((await get(`/servers/${id}/recovery`)).body.copies).toHaveLength(4);
  });

  it('«що вже робили»: початок, запис, кінець і такий самий випадок раніше', async () => {
    const { add, event, backup, send, get } = await setup();
    const id = add();
    const fail = (day: string) => event(id, 'backup', 'ERROR', `2026-01-${day}T21:05:00.000Z`, { ...FAILED, generationId: `202601${day}_230000` });
    fail('05');
    fail('06');
    vi.setSystemTime('2026-01-07T10:00:00.000Z');
    expect((await send('post', `/servers/${id}/notes`, { text: 'Замінили диск' })).body).toEqual({ at: '2026-01-07T10:00:00.000Z', kind: 'note', by: 'admin', text: 'Замінили диск' });
    vi.setSystemTime(NOW);
    backup(id, '20260107_230000', '2026-01-07T22:00:00.000Z', LOCAL);
    fail('13');
    const { body } = await get(`/servers/${id}/history`);
    expect(body.entries.map((e: { kind: string }) => e.kind)).toEqual(['problem_started', 'problem_ended', 'note', 'problem_started']);
    expect(body.pastCase).toEqual({ from: '2026-01-05', to: '2026-01-06', nights: 2, reason: 'Копія не пройшла перевірку', note: 'Замінили диск' });
    expect((await send('post', `/servers/${id}/notes`, { text: ' ' })).status).toBe(400);
  });
});

describe('взяти в роботу', () => {
  it('нова критична проблема повертає сервер; група й лічильник копій незмінні', async () => {
    const { add, backup, healthy, event, send, overview } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_BAD]);
    const until = '2026-01-20T06:00:00.000Z';
    const taken = await send('put', `/servers/${id}/acknowledgement`, { problemKeys: ['offsite:sftp'], until, note: 'чекаємо' });
    expect(taken.body).toMatchObject({ kind: 'work', by: 'admin', active: true, note: 'чекаємо', until });
    expect((await overview()).summary).toMatchObject({ inWork: 1, fresh: 1, groups: { action: 1 } });
    event(id, 'maintenance', 'ERROR', '2026-01-14T02:00:00.000Z');
    const { servers: [server], summary } = await overview();
    expect(server.acknowledgement).toMatchObject({ active: false, inactiveReason: 'new_problem', newProblemKeys: ['maintenance:last'], closedAt: null });
    expect(summary.inWork).toBe(0);
    expect((await send('delete', `/servers/${id}/acknowledgement`)).status).toBe(204);
    expect((await send('delete', `/servers/${id}/acknowledgement`)).status).toBe(204);
    expect((await overview()).servers[0].acknowledgement).toBeNull();
  });

  it('проблема зникла й повернулася — це нова справа', async () => {
    const { add, backup, healthy, send, overview, repository } = await setup();
    const id = add();
    healthy(id);
    const run = (day: number, stages: object[]) => {
      vi.setSystemTime(`2026-01-${day + 1}T07:00:00.000Z`);
      repository.touchLastSeen(id, new Date().toISOString());
      backup(id, `202601${day}_230000`, `2026-01-${day}T22:00:00.000Z`, [...LOCAL, ...stages]);
    };
    const ack = async () => (await overview()).servers[0].acknowledgement;
    run(13, [SFTP_BAD, stage('Перевірка резервних копій', 'ERROR')]);
    await send('put', `/servers/${id}/acknowledgement`, { problemKeys: ['offsite:sftp', 'backup:Перевірка резервних копій'], until: '2026-01-28T06:00:00.000Z' });
    expect(await ack()).toMatchObject({ active: true, closedAt: null });
    // Одна з двох зникла: справа триває, але повернення зниклої — нове.
    run(14, [SFTP_BAD]);
    expect(await ack()).toMatchObject({ active: true });
    run(15, [SFTP_BAD, stage('Перевірка резервних копій', 'ERROR')]);
    expect(await ack()).toMatchObject({ active: false, inactiveReason: 'new_problem', newProblemKeys: ['backup:Перевірка резервних копій'] });
    run(16, [SFTP_OK]);
    run(17, [SFTP_BAD]);
    expect(await ack()).toMatchObject({ active: false, inactiveReason: 'resolved', closedAt: '2026-01-17T07:00:00.000Z', newProblemKeys: ['offsite:sftp'] });
  });

  it('новий ключ закриває «ключ прострочено»', async () => {
    const { add, backup, healthy, send, overview, db } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    db.exec("UPDATE servers SET key_issue_until = '2026-01-14T06:00:00.000Z'");
    await send('put', `/servers/${id}/acknowledgement`, { problemKeys: ['key:expired'], until: '2026-01-27T06:00:00.000Z' });
    expect((await overview()).servers[0].acknowledgement.active).toBe(true);
    expect((await send('post', `/servers/${id}/reissue`, {})).status).toBe(200);
    db.exec("UPDATE servers SET key_issue_until = '2026-01-14T06:30:00.000Z'");
    expect((await overview()).servers[0].acknowledgement).toMatchObject({ active: false, closedAt: NOW, newProblemKeys: ['key:expired'] });
  });

  it('час і тривалість обслуговування — в огляді й ночах', async () => {
    const { add, event, get, overview } = await setup();
    const id = add();
    expect((await overview()).servers[0].maintenance).toBeNull();
    event(id, 'maintenance', 'ERROR', '2026-01-13T23:30:00.000Z', { exitCode: 60, durationMs: 1_800_000 });
    event(id, 'maintenance', 'WARNING', '2026-01-14T00:10:00.000Z', { earlyTermination: true, exitCode: 20 });
    expect((await overview()).servers[0].maintenance).toEqual({ outcome: 'error', startedAt: '2026-01-13T23:00:00.000Z', finishedAt: '2026-01-13T23:30:00.000Z', durationMs: 1_800_000 });
    expect((await get(`/servers/${id}/nights?days=1`)).body.nights[0]).toMatchObject({ maintenance: 'error', maintenanceDurationMs: 1_800_000 });
    event(id, 'maintenance', 'SUCCESS', '2026-01-14T01:00:00.000Z');
    expect((await overview()).servers[0].maintenance).toMatchObject({ outcome: 'ok', startedAt: null, durationMs: null });
    expect((await get(`/servers/${id}/runs?days=1`)).body.runs.map((run: { finishedAt: string }) => run.finishedAt)).toEqual(['2026-01-14T01:00:00.000Z', '2026-01-14T00:10:00.000Z', '2026-01-13T23:30:00.000Z']);
  });

  it('зв’язок відновився без жодної події й зник знову', async () => {
    const { add, backup, healthy, send, overview, repository, db } = await setup();
    const id = add();
    healthy(id);
    backup(id, '20260113_230000', '2026-01-13T22:00:00.000Z', [...LOCAL, SFTP_OK]);
    db.exec("UPDATE servers SET last_seen_at = '2026-01-14T01:00:00.000Z'");
    await send('put', `/servers/${id}/acknowledgement`, { problemKeys: ['offline'], until: '2026-01-15T06:00:00.000Z' });
    const ack = async () => (await overview()).servers[0].acknowledgement;
    expect((await ack()).active).toBe(true);
    repository.touchHeartbeat(id, NOW);
    vi.setSystemTime('2026-01-14T10:00:00.000Z');
    expect(await ack()).toMatchObject({ active: false, inactiveReason: 'resolved', newProblemKeys: ['offline'] });
  });

  it('межі строку, порожні ключі, непідтверджений сервер', async () => {
    const { add, send, repository } = await setup();
    const id = add();
    const put = async (body: object) => (await send('put', `/servers/${id}/acknowledgement`, body)).status;
    const days = (n: number) => new Date(Date.parse(NOW) + n * 86_400_000).toISOString();
    expect(await put({ problemKeys: ['offline'], until: days(14) })).toBe(200);
    expect(await put({ problemKeys: ['offline'], until: days(15) })).toBe(400);
    expect(await put({ problemKeys: ['offline'], until: NOW })).toBe(400);
    expect(await put({ until: days(1) })).toBe(400);
    expect(await put({ kind: 'planned', until: days(7) })).toBe(200);
    expect(await put({ kind: 'planned', until: days(8) })).toBe(400);
    repository.revokeServer(id, NOW);
    expect(await put({ problemKeys: ['offline'], until: days(1) })).toBe(409);
  });
});

describe('заклад і теги', () => {
  it('усі сервери закладу, назва, контакт; у журналі немає телефону', async () => {
    const { add, get, send, db } = await setup();
    add('LIMS', 'К/1 ю');
    add('VET', 'К/1 ю');
    add('ІНШИЙ', '2');
    const url = `/institutions/${encodeURIComponent('К/1 ю')}`;
    const contact = { name: 'Олена', phone: '+380 00 000 00 01', role: 'адміністратор' };
    expect((await send('put', url, { name: 'Лабораторія', contact })).body).toMatchObject({ name: 'Лабораторія', contact: { name: 'Олена', hours: null, updatedBy: 'admin' } });
    const { body } = await get(url);
    expect(body.servers).toHaveLength(2);
    expect(body.servers.every((s: { institution_name: string; contact: { name: string } }) => s.institution_name === 'Лабораторія' && s.contact.name === 'Олена')).toBe(true);
    expect((await get('/servers')).body.servers.filter((s: { institution_name: string | null }) => s.institution_name === null)).toHaveLength(1);
    expect(JSON.stringify(db.prepare('SELECT * FROM admin_actions').all())).not.toMatch(/Олена|380/);
    expect((await send('put', url, { contact: { name: 'Х', phone: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await send('put', url, {})).status).toBe(400);
    expect((await send('put', url, { contact: null })).body.contact).toBeNull();
    expect((await get('/institutions/нема')).status).toBe(404);
    expect((await send('put', '/institutions/99', { name: 'Х' })).status).toBe(404);
  });

  it('кириличний регістр: один тег; перейменування, об’єднання, видалення', async () => {
    const { add, get, send } = await setup();
    add('A', '1');
    add('B', '2');
    const set = async (code: string, names: string[]) => (await send('put', `/institutions/${code}/tags`, { names })).body.tags;
    const [north, ...rest] = await set('1', ['Північ', ' ПІВНІЧ ']);
    expect([north.name, rest]).toEqual(['Північ', []]);
    expect(await set('2', ['північ', 'Їжак'])).toEqual([expect.objectContaining({ name: 'Їжак' }), north]);
    const list = async () => (await get('/tags')).body.tags.map((t: { name: string; institutions: number }) => `${t.name} ${t.institutions}`).sort();
    expect(await list()).toEqual(['Їжак 1', 'Північ 2'].sort());
    const other = (await get('/tags')).body.tags.find((t: { name: string }) => t.name === 'Їжак').id;
    expect((await send('put', `/tags/${other}`, { name: 'ПІВНІЧ' })).body).toEqual({ error: 'tag_exists', tagId: north.id });
    expect((await send('put', `/tags/${north.id}`, { name: 'ПІВНІЧ', color: 5 })).body).toEqual({ id: north.id, name: 'ПІВНІЧ', color: 5 });
    expect((await get(`/events?tags=${other}`)).status).toBe(200);
    expect((await send('post', `/tags/${other}/merge`, { into: other })).status).toBe(404);
    expect((await send('post', `/tags/${other}/merge`, { into: north.id })).body.name).toBe('ПІВНІЧ');
    expect(await list()).toEqual(['ПІВНІЧ 2']);
    expect((await send('delete', `/tags/${north.id}`)).status).toBe(204);
    expect((await get('/servers')).body.servers[0].tags).toEqual([]);
    expect((await send('put', '/institutions/1/tags', { names: Array.from({ length: 11 }, (_, i) => `т${i}`) })).status).toBe(400);
  });
});

describe('доступ', () => {
  it('змінює лише admin зі свого Origin; без сесії — 401; усе є в журналі', async () => {
    const { app, add, send, viewer, admin, db } = await setup();
    const id = add('SRV', '1');
    await send('put', '/institutions/1/tags', { names: ['тег'] });
    const { id: tag } = db.prepare('SELECT id FROM tags').get() as { id: string };
    const writes = [
      ['put', `/servers/${id}/acknowledgement`, { problemKeys: ['offline'], until: '2026-01-15T07:00:00.000Z' }],
      ['delete', `/servers/${id}/acknowledgement`, undefined],
      ['post', `/servers/${id}/notes`, { text: 'запис' }],
      ['post', `/servers/${id}/parts-accepted`, undefined],
      ['put', '/institutions/1', { name: 'Назва' }],
      ['put', '/institutions/1/tags', { names: ['інший'] }],
      ['put', `/tags/${tag}`, { color: 1 }],
      ['post', `/tags/${tag}/merge`, { into: tag }],
      ['delete', `/tags/${tag}`, undefined],
    ] as const;
    const actions = () => (db.prepare('SELECT COUNT(*) AS n FROM admin_actions').get() as { n: number }).n;
    const before = actions();
    for (const [method, url, body] of writes) {
      expect([url, (await send(method, url, body, viewer)).status]).toEqual([url, 403]);
      const foreign = await request(app)[method](`/api/v1/admin${url}`).set('Cookie', admin).set('Origin', 'https://evil.example').send(body);
      expect([url, foreign.status]).toEqual([url, 403]);
      expect((await request(app)[method](`/api/v1/admin${url}`).send(body)).status).toBe(401);
    }
    expect(actions()).toBe(before);
    for (const [method, url, body] of writes) {
      const count = actions();
      const { status } = await send(method, url, body);
      expect([url, status < 300 ? actions() - count : 0]).toEqual([url, status < 300 ? 1 : 0]);
    }
    for (const url of ['/servers', '/fleet/nights', '/events', '/tags', '/institutions/1', `/servers/${id}/history`]) {
      expect((await request(app).get(`/api/v1/admin${url}`)).status).toBe(401);
    }
  });
});

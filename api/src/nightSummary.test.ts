import { readFileSync } from 'node:fs';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { healthLog, USUAL_LOG_CHECKS } from './attention.js';
import { classifyEvent } from './eventStream.js';
import { addDays, isNightAwaited, kyivWall, kyivWallToMs, latestNight, nightOf, nightStartMs } from './kyivTime.js';
import { isQuietHealth, QUIET_HEALTH_SQL, summarizeBackup } from './nightSummary.js';
import { NightStore, NightWriter } from './nightStore.js';
import type { Severity } from './schemas.js';
import { addApprovedServer, buildTestApp } from './testUtils.js';

const stage = (name: string, status: string, details: string | null = null) => ({ name, status, details, durationMs: 1000 });
const BASE = [stage('Перевірка середовища', 'OK'), stage('Архівація MODEL', 'OK'), stage('Перевірка резервних копій', 'OK')];
const summary = (details: Record<string, unknown>, severity: Severity = 'SUCCESS', at = '2026-01-13T21:58:00.000Z') => {
  const payload = { message: 'm', component: 'Archive', details };
  return summarizeBackup({ stream: classifyEvent('backup', severity, payload), severity, payload, at });
};
const complete = (stages: unknown[], extra: object = {}) => ({ generationId: '20260113_230000', status: 'COMPLETE', exitCode: 0, stages, ...extra });

describe('дата ночі', () => {
  const night = (local: string, at: string) => summary({ generationId: local, status: 'COMPLETE' }, 'SUCCESS', at)!.night;
  it('23:00, 02:00 і 09:00 — одна ніч', () => {
    expect(night('20260113_230000', '2026-01-13T22:00:00.000Z')).toBe('2026-01-13');
    expect(night('20260114_020000', '2026-01-14T01:00:00.000Z')).toBe('2026-01-13');
    expect(night('20260114_090000_1', '2026-01-14T08:00:00.000Z')).toBe('2026-01-13');
  });
  it('без generationId — час події за Києвом', () => {
    expect(summary({ earlyTermination: true, exitCode: 31 }, 'ERROR', '2026-07-14T08:59:00.000Z')!.night).toBe('2026-07-13');
    expect(summary({ earlyTermination: true, exitCode: 31 }, 'ERROR', '2026-07-14T09:01:00.000Z')!.night).toBe('2026-07-14');
  });
  it('перехід на літній і зимовий час', () => {
    // 29.03.2026 о 03:00 годинник стрибає на 04:00; 25.10.2026 о 04:00 — на 03:00.
    expect(night('20260329_023000', '2026-03-29T00:50:00.000Z')).toBe('2026-03-28');
    expect(night('20260329_040500', '2026-03-29T01:20:00.000Z')).toBe('2026-03-28');
    expect(nightOf(Date.parse('2026-03-29T08:59:00.000Z'))).toBe('2026-03-28');
    expect(nightOf(Date.parse('2026-03-29T09:00:00.000Z'))).toBe('2026-03-29');
    const wall = Date.parse('2026-10-25T03:30:00.000Z');
    const early = Date.parse('2026-10-25T00:30:00.000Z');
    expect(kyivWallToMs(wall, early)).toBe(early);
    expect(kyivWallToMs(wall, early + 3_600_000)).toBe(early + 3_600_000);
    expect(kyivWall(kyivWallToMs(Date.parse('2026-03-29T03:30:00.000Z')))).toBe(Date.parse('2026-03-29T04:30:00.000Z'));
    expect(nightStartMs('2026-03-29') - nightStartMs('2026-03-28')).toBe(23 * 3_600_000);
  });
  it('збитий годинник не створює ночі в майбутньому', () => {
    expect(night('20990101_230000', '2026-01-13T22:00:00.000Z')).toBe('2026-01-13');
    expect(night('20261399_990000', '2026-01-13T21:00:00.000Z')).toBe('2026-01-13');
  });
  it('остання доба змінюється о 22:00, результату чекають до 08:00', () => {
    expect(latestNight(new Date('2026-01-14T19:59:00.000Z'))).toBe('2026-01-13');
    expect(latestNight(new Date('2026-01-14T20:00:00.000Z'))).toBe('2026-01-14');
    expect(isNightAwaited('2026-01-13', new Date('2026-01-14T05:59:00.000Z'))).toBe(true);
    expect(isNightAwaited('2026-01-13', new Date('2026-01-14T06:00:00.000Z'))).toBe(false);
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('результат копії', () => {
  it('еталонні події Toolkit 5.3', () => {
    const event = (name: string) => {
      const { category, severity, payload } = JSON.parse(readFileSync(new URL(`./fixtures/toolkit-5.3/${name}.json`, import.meta.url), 'utf8'));
      return summarizeBackup({ stream: classifyEvent(category, severity, payload), severity, payload, at: '2026-01-02T00:30:00.000Z' });
    };
    expect(event('event-backup')).toMatchObject({ night: '2026-01-01', outcome: 'ok', startedAt: '2026-01-01T21:00:00.000Z', published: 3, enabled: 3 });
    expect(event('event-backup-early-exit')).toMatchObject({ outcome: 'failed', reason: 'Немає збереженого пароля', sftp: 'unknown' });
    expect(event('event-baza-sync')).toBeNull();
  });
  it('COMPLETE зі збоєм SFTP чи SMB — лише на сервері', () => {
    expect(summary(complete([...BASE, stage('SFTP: резервні копії', 'ERROR', 'немає з’єднання')], { exitCode: 50 }), 'ERROR'))
      .toMatchObject({ outcome: 'local_only', sftp: 'failed', smb: 'off', reason: 'Збій копії в хмарі' });
    expect(summary(complete([...BASE, stage('SFTP: резервні копії', 'OK'), stage('Копіювання архівів на NAS/SMB', 'ERROR')], { exitCode: 51 }), 'ERROR'))
      .toMatchObject({ outcome: 'local_only', sftp: 'ok', smb: 'failed' });
    expect(summary(complete([], { exitCode: 50 }), 'ERROR')).toMatchObject({ outcome: 'local_only', sftp: 'failed' });
  });
  it('збій лише BAZA на SFTP: копія поза сервером є, але з попередженням', () => {
    expect(summary(complete([...BASE, stage('SFTP: резервні копії', 'OK'), stage('SFTP: BAZA_APP', 'ERROR')], { exitCode: 50 }), 'ERROR'))
      .toMatchObject({ outcome: 'warning', sftp: 'warning' });
  });
  it('вимкнене видно лише з відомих етапів; незнайома назва й SKIPPED — невідомо', () => {
    expect(summary(complete(BASE))).toMatchObject({ outcome: 'ok', sftp: 'off', smb: 'off' });
    expect(summary(complete([...BASE, stage('Передача в хмару', 'OK')]))).toMatchObject({ sftp: 'unknown', smb: 'unknown' });
    expect(summary(complete([...BASE, stage('SFTP: резервні копії', 'SKIPPED')]))).toMatchObject({ sftp: 'unknown' });
    expect(summary(complete(BASE, { truncated: true }))).toMatchObject({ sftp: 'unknown' });
    expect(summary(complete([]))).toMatchObject({ sftp: 'unknown', smb: 'unknown' });
  });
  it('помилка без зрозумілого етапу ніколи не «повна»', () => {
    expect(summary(complete([...BASE, stage('Новий етап', 'ERROR')], { exitCode: 70 }), 'CRITICAL')).toMatchObject({ outcome: 'warning', sftp: 'unknown' });
  });
  it('неповна, не створена, пропущена, незнайома форма', () => {
    expect(summary({ status: 'INCOMPLETE', exitCode: 40 }, 'ERROR')!.outcome).toBe('partial');
    expect(summary({ status: 'FAILED', exitCode: 40 }, 'ERROR')!.outcome).toBe('failed');
    expect(summary({ earlyTermination: true, exitCode: 20 }, 'WARNING')!.outcome).toBe('skipped');
    expect(summary({ status: 'НОВИЙ' })).toBeNull();
    expect(summary({ problems: ['D: 3 ГБ'] }, 'CRITICAL')).toBeNull();
    for (const payload of [null, 5, 'x', [], { details: [] }, { details: { stages: [null, 1, { name: 5 }], status: 'COMPLETE' } }]) {
      expect(() => summarizeBackup({ stream: 'backup', severity: 'SUCCESS', payload, at: '2026-01-13T21:00:00.000Z' })).not.toThrow();
    }
  });
});

describe('добова таблиця', () => {
  const setup = () => {
    const ctx = buildTestApp();
    const { id } = addApprovedServer(ctx.repository);
    const store = new NightStore(ctx.db);
    const send = (details: Record<string, unknown>, severity: Severity, at: string, eventId?: string, now = '2026-01-20T10:00:00.000Z') =>
      ctx.repository.insertEvent({ serverId: id, category: 'backup', severity, payload: { message: 'm', component: 'Archive', details }, now, occurredAt: at, eventId });
    const nights = () => store.backupNights(id, '2026-01-01', '2026-02-01');
    return { ...ctx, id, store, send, nights };
  };
  const OK = complete(BASE);
  const FAILED = { generationId: '20260113_230000', status: 'FAILED', exitCode: 40 };

  it('без подій ночей немає; повтор eventId нічого не змінює', () => {
    const { send, nights } = setup();
    expect(nights()).toEqual([]);
    send(OK, 'SUCCESS', '2026-01-13T22:00:00.000Z', 'e1');
    send(OK, 'SUCCESS', '2026-01-13T22:00:00.000Z', 'e1');
    expect(nights()).toMatchObject([{ night: '2026-01-13', outcome: 'ok', attempts: 1, sftp: 'off' }]);
  });

  it.each([[true], [false]])('збій, потім успіх — лишається найкращий, хоч би в якому порядку надійшли (%s)', (inOrder) => {
    const { send, nights } = setup();
    const steps = [
      () => send(FAILED, 'ERROR', '2026-01-13T21:05:00.000Z'),
      () => send({ ...OK, generationId: '20260114_090000' }, 'SUCCESS', '2026-01-14T08:00:00.000Z'),
    ];
    (inOrder ? steps : steps.reverse()).forEach((step) => step());
    expect(nights()).toMatchObject([{ night: '2026-01-13', outcome: 'ok', attempts: 2, generation_id: '20260114_090000', local_ok_at: '2026-01-14T08:00:00.000Z', reason: null }]);
  });

  it('гірший повтор не стирає доброго; пропущений прогін спробою не є', () => {
    const { send, nights } = setup();
    send(OK, 'SUCCESS', '2026-01-13T22:00:00.000Z');
    send(FAILED, 'ERROR', '2026-01-14T05:00:00.000Z');
    send({ earlyTermination: true, exitCode: 20 }, 'WARNING', '2026-01-14T06:00:00.000Z');
    expect(nights()).toMatchObject([{ outcome: 'ok', attempts: 2 }]);
  });

  it('події видаляються за своїм строком, ночі лишаються; ночі — за своїм', () => {
    const { send, nights, repository, store } = setup();
    send(OK, 'SUCCESS', '2026-01-13T22:00:00.000Z');
    send({ ...OK, generationId: '20260114_230000' }, 'SUCCESS', '2026-01-14T22:00:00.000Z');
    expect(repository.deleteEventsOlderThan('2026-02-01T00:00:00.000Z')).toBe(1);
    expect(nights()).toHaveLength(2);
    expect(store.deleteOlderThan('2026-01-14')).toBe(1);
    expect(nights()).toHaveLength(1);
  });

  it('обслуговування й перевірка: останній результат ночі', () => {
    const { repository, store, id } = setup();
    const send = (category: string, severity: Severity, at: string) =>
      repository.insertEvent({ serverId: id, category, severity, payload: { message: 'm' }, now: '2026-01-20T10:00:00.000Z', occurredAt: at });
    send('health', 'SUCCESS', '2026-01-14T06:00:00.000Z');
    send('health', 'CRITICAL', '2026-01-13T22:00:00.000Z');
    send('maintenance', 'WARNING', '2026-01-13T23:30:00.000Z');
    expect(store.streamNights(id, '2026-01-01', '2026-02-01')).toEqual(expect.arrayContaining([
      { night: '2026-01-13', stream: 'health', outcome: 'ok', duration_ms: null },
      { night: '2026-01-13', stream: 'maintenance', outcome: 'warning', duration_ms: null },
    ]));
  });

  it('збій підсумку не губить ні події, ні часу копії; ніч стає невідомою, а потім перераховується', () => {
    const { send, nights, db, id, repository } = setup();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    send(OK, 'SUCCESS', '2026-01-13T22:00:00.000Z');
    db.exec("CREATE TRIGGER broken BEFORE INSERT ON backup_nights BEGIN SELECT RAISE(ABORT, 'boom'); END");
    send({ ...OK, generationId: '20260114_020000', secret: 'таємне' }, 'SUCCESS', '2026-01-14T01:00:00.000Z');
    expect(repository.listRecentEvents(id, 10)).toHaveLength(2);
    expect(repository.getServer(id)!.last_backup_ok_at).toBe('2026-01-14T01:00:00.000Z');
    expect(nights()).toEqual([]);
    expect(log.mock.calls).toEqual([[`nights: summary failed, server=${id} event=2: boom`]]);
    const writer = new NightWriter(db);
    expect(writer.recount('2026-01-14T02:00:00.000Z')).toBe(0);
    db.exec('DROP TRIGGER broken');
    expect(writer.recount('2026-01-14T02:00:00.000Z')).toBe(1);
    expect(nights()).toMatchObject([{ night: '2026-01-13', outcome: 'ok', attempts: 2, generation_id: '20260114_020000' }]);
    expect(writer.recount('2026-01-14T02:00:00.000Z')).toBe(0);
    log.mockRestore();
  });

  it('ніч, події якої вже видалено, збій підсумку не стирає', () => {
    const { send, nights, db } = setup();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    send(OK, 'SUCCESS', '2026-01-13T22:00:00.000Z');
    const before = nights();
    db.exec("CREATE TRIGGER broken BEFORE INSERT ON backup_nights BEGIN SELECT RAISE(ABORT, 'boom'); END");
    send({ ...OK, generationId: '20260113_220000' }, 'SUCCESS', '2026-01-13T21:00:00.000Z', undefined, '2026-04-20T07:00:00.000Z');
    db.exec('DROP TRIGGER broken');
    expect(nights()).toEqual(before);
    // Ніч, що постаріла в черзі, теж не чіпати.
    db.exec("INSERT INTO night_recounts (server_id, night) SELECT server_id, night FROM backup_nights");
    expect(new NightWriter(db).recount('2026-04-20T07:00:00.000Z')).toBe(0);
    expect(nights()).toEqual(before);
    expect(db.prepare('SELECT * FROM night_recounts').all()).toEqual([]);
    log.mockRestore();
  });

  it('перерахунок — частинами; те, що не вдається, черги не займає', () => {
    const { db, id } = setup();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const now = '2026-04-01T07:00:00.000Z';
    const add = db.prepare('INSERT INTO night_recounts (server_id, night) VALUES (?, ?)');
    for (let i = 0; i < 70; i += 1) {
      add.run(id, addDays('2026-01-15', i));
    }
    const left = () => (db.prepare('SELECT COUNT(*) AS n FROM night_recounts').get() as { n: number }).n;
    const writer = new NightWriter(db);
    expect([writer.recount(now), left(), writer.recount(now), left()]).toEqual([50, 20, 20, 0]);
    add.run(id, '2026-03-01');
    db.exec("CREATE TRIGGER stuck BEFORE DELETE ON night_recounts WHEN OLD.night = '2026-03-01' BEGIN SELECT RAISE(ABORT, 'boom'); END");
    expect(writer.recount(now)).toBe(0);
    log.mockClear();
    expect(writer.recount(now, { retryFailed: false })).toBe(0);
    expect(log).not.toHaveBeenCalled();
    add.run(id, '2026-02-01');
    expect(writer.recount(now, { limit: 1 })).toBe(1);
    log.mockRestore();
  });

  it('сотні тисяч елементів у переліку: подію прийнято', async () => {
    const { app, repository } = buildTestApp();
    const { apiKey, id } = addApprovedServer(repository);
    for (const details of [
      { problems: Array(300_000).fill(1) },
      { problems: Array(200_000).fill('x') },
      { stages: Array(20_000).fill({ name: 'x', status: 'ERROR' }) },
      { componentReasons: Array(40_000).fill({ reason: 'x' }) },
      { components: Object.fromEntries(Array.from({ length: 30_000 }, (_, i) => [`c${i}`, { success: false }])) },
    ]) {
      const body = { category: 'backup', severity: 'ERROR', payload: { message: 'm', component: 'Archive', details: { status: 'FAILED', exitCode: 40, ...details } } };
      expect((await request(app).post('/api/v1/events').set('X-Api-Key', apiKey).send(body)).status).toBe(202);
    }
    expect(repository.listRecentEvents(id, 10)).toHaveLength(5);
  });

  it('generationId, пізніший за подію, не створює ночі наперед', () => {
    const { send, nights } = setup();
    send({ ...OK, generationId: '20260114_230000' }, 'SUCCESS', '2026-01-13T22:00:00.000Z');
    expect(nights().map(({ night }) => night)).toEqual(['2026-01-13']);
  });

  it('події копіювання не створюють повідомлень', () => {
    const { send, db } = setup();
    send(FAILED, 'ERROR', '2026-01-13T21:05:00.000Z');
    expect(db.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 0 });
  });
});

describe('спокійна перевірка стану', () => {
  const OK = [stage('Керовані служби', 'OK'), stage('Локальні резервні копії', 'OK')];
  // Подія Toolkit 5.3.0-rc.7 без знайдених проблем і з записами в журналі.
  const QUIET = { stages: OK, exitCode: 10, okCount: 2, warnCount: 0, errorCount: 0, logWarningCount: 3, durationMs: 42_000, toolIntegrityShouldBlock: false };
  const without = (key: string) => Object.fromEntries(Object.entries(QUIET).filter(([name]) => name !== key));
  const cases: [string, boolean, Severity, unknown][] = [
    ['усе пройдено, у журналі записи', true, 'WARNING', QUIET],
    ['крок WARNING', false, 'WARNING', { ...QUIET, stages: [...OK, stage('Сповіщення', 'WARNING')] }],
    ['крок ERROR', false, 'WARNING', { ...QUIET, stages: [...OK, stage('Сповіщення', 'ERROR')] }],
    ['крок SKIPPED', false, 'WARNING', { ...QUIET, stages: [...OK, stage('SFTP: резервні копії', 'SKIPPED')] }],
    ['незнайомий стан кроку', false, 'WARNING', { ...QUIET, stages: [...OK, stage('Сповіщення', 'НОВЕ')] }],
    ['крок не об’єкт', false, 'WARNING', { ...QUIET, stages: [...OK, null, 5, 'OK'] }],
    ['кроків немає', false, 'WARNING', { ...QUIET, stages: [] }],
    ['кроки не перелік', false, 'WARNING', { ...QUIET, stages: { status: 'OK' } }],
    ...['stages', 'exitCode', 'warnCount', 'errorCount', 'logWarningCount', 'toolIntegrityShouldBlock'].map(
      (key): [string, boolean, Severity, unknown] => [`без ${key}`, false, 'WARNING', without(key)],
    ),
    ['число текстом', false, 'WARNING', { ...QUIET, logWarningCount: '3' }],
    ['дробове число', false, 'WARNING', { ...QUIET, logWarningCount: 2.5 }],
    ['записів немає', false, 'WARNING', { ...QUIET, logWarningCount: 0 }],
    ['лічильник помилок', false, 'WARNING', { ...QUIET, errorCount: 1 }],
    ['лічильник попереджень', false, 'WARNING', { ...QUIET, warnCount: 1 }],
    ['подію вкорочено', false, 'WARNING', { ...QUIET, truncated: true }],
    ['порушено цілісність інструментів', false, 'WARNING', { ...QUIET, toolIntegrityShouldBlock: true }],
    ['інший код', false, 'WARNING', { ...QUIET, exitCode: 32 }],
    ['CRITICAL', false, 'CRITICAL', QUIET],
    ['details не об’єкт', false, 'WARNING', [QUIET]],
  ];

  it.each(cases)('%s → %s; відбір у SQL каже те саме', (_name, quiet, severity, details) => {
    const { db, repository } = buildTestApp();
    const { id } = addApprovedServer(repository);
    const payload = { message: 'm', component: 'Health', details };
    expect(isQuietHealth({ stream: 'health', severity, payload })).toBe(quiet);
    expect(isQuietHealth({ stream: 'maintenance', severity, payload })).toBe(false);
    repository.insertEvent({ serverId: id, category: 'health', severity, payload: payload as never, now: '2026-01-14T06:00:00.000Z' });
    repository.insertEvent({ serverId: id, category: 'maintenance', severity, payload: payload as never, now: '2026-01-14T06:00:00.000Z' });
    expect(db.prepare(`SELECT ${QUIET_HEALTH_SQL} FROM events ORDER BY id`).pluck().all()).toEqual([quiet ? 1 : 0, 0]);
    expect(new NightStore(db).streamNights(id, '2026-01-13', '2026-01-13').find(({ stream }) => stream === 'health')!.outcome)
      .toBe(quiet ? 'ok' : severity === 'WARNING' ? 'warning' : 'error');
  });

  it('пошкоджене тіло відбору не ламає', () => {
    const { db, repository } = buildTestApp();
    const { id } = addApprovedServer(repository);
    repository.insertEvent({ serverId: id, category: 'health', severity: 'WARNING', payload: { message: 'm' }, now: '2026-01-14T06:00:00.000Z' });
    db.exec(`UPDATE events SET payload = '{"message":"обірв'`);
    expect(db.prepare(`SELECT ${QUIET_HEALTH_SQL} FROM events`).pluck().all()).toEqual([0]);
  });

  it('записів побільшало: раз — ще ні, двічі поспіль — так', () => {
    const usual = Array<number>(100).fill(3);
    expect(healthLog([3, ...usual])).toEqual({ usual: 3, growing: false });
    expect(healthLog([4, ...usual])).toEqual({ usual: 3, growing: false });
    expect(healthLog([4, 4, ...usual])).toEqual({ usual: 3, growing: true });
    expect(healthLog([3, 4, ...usual])).toEqual({ usual: 3, growing: false });
    expect(healthLog([1, 1, 0])).toEqual({ usual: 0, growing: true });
    expect(healthLog([4, 4, 5, 3])).toEqual({ usual: 3, growing: true });
    expect(healthLog([4])).toEqual({ usual: null, growing: false });
    expect(healthLog([4, 4])).toEqual({ usual: null, growing: false });
  });

  it('одна чиста перевірка серед сталих трьох не дає «побільшало»', () => {
    for (const place of [2, 50, 101]) {
      expect(healthLog(Array.from({ length: 102 }, (_, i) => (i === place ? 0 : 3)))).toEqual({ usual: 3, growing: false });
    }
  });

  it('нову сталу причину видно близько 8 діб, далі вона звична', () => {
    // По шість перевірок на добу; n — скільки з них уже з новою причиною.
    const growing = (n: number) => healthLog(Array.from({ length: USUAL_LOG_CHECKS + 2 }, (_, i) => (i < n ? 4 : 3))).growing;
    const visible = Array.from({ length: USUAL_LOG_CHECKS + 2 }, (_, i) => i + 1).filter(growing);
    expect(visible[0]).toBe(2);
    expect(visible.at(-1)! / 6).toBeGreaterThan(8);
    expect(visible.at(-1)! / 6).toBeLessThan(9);
    expect(visible).toHaveLength(visible.at(-1)! - 1);
  });
});

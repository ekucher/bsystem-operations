import { describe, expect, it } from 'vitest';
import { hashSecret } from './crypto.js';
import { computeOfflineTransitions } from './offlineMonitor.js';
import { connectionState, isBackupOverdue } from './serverStatus.js';
import { buildTestApp } from './testUtils.js';
import request from 'supertest';

// Тиждень сервера робочого часу. 2026-01-05 — понеділок; увімкнено
// 08:00–18:00, бекап робиться зранку після ввімкнення.
const ID = '11111111-1111-4111-8111-111111111111';

function scenario(profile?: 'always-on' | 'working-hours') {
  const { app, repository, config } = buildTestApp();
  repository.upsertPendingServer({
    id: ID, institutionCode: '0', productType: 'LIMS', hostname: 'SRV-01', claim: 'c', now: '2026-01-05T08:00:00.000Z',
  });
  repository.approveServer(ID, '2026-01-05T08:00:00.000Z');
  const signal = (iso: string) => repository.touchHeartbeat(ID, iso, { serverProfile: profile });
  return {
    app,
    repository,
    signal,
    workday(day: string, backupAt: string | null = '08:40') {
      for (let hour = 8; hour < 18; hour++) {
        for (const minute of ['00', '30']) {
          signal(`${day}T${String(hour).padStart(2, '0')}:${minute}:00.000Z`);
        }
      }
      if (backupAt) {
        repository.insertEvent({
          serverId: ID, category: 'backup', severity: 'SUCCESS', now: `${day}T${backupAt}:00.000Z`,
          payload: { message: 'm', component: 'Archive', details: { status: 'COMPLETE' } },
        });
      }
    },
    at(iso: string) {
      const now = new Date(`${iso}:00.000Z`);
      const server = repository.getServer(ID)!;
      return {
        connection: connectionState(server, now, config),
        overdue: isBackupOverdue(server, now, config),
        alerts: computeOfflineTransitions([server], repository.listOfflineAlerts('discord'), now, config).map((t) => t.kind),
      };
    },
  };
}

const calm = { connection: 'off-hours', overdue: false, alerts: [] };

describe('сервер робочого часу', () => {
  it('ніч — вимкнено без тривоги', () => {
    const s = scenario('working-hours');
    s.workday('2026-01-08');
    expect(s.at('2026-01-08T23:00')).toEqual(calm);
    expect(s.at('2026-01-09T07:59')).toEqual(calm);
  });

  it('вихідні — без тривоги; понеділок зранку — дві години на пропущену копію', () => {
    const s = scenario('working-hours');
    s.workday('2026-01-09');
    expect(s.at('2026-01-10T12:00')).toEqual(calm);
    expect(s.at('2026-01-12T07:59')).toEqual(calm);

    s.signal('2026-01-12T08:00:00.000Z');
    s.signal('2026-01-12T09:30:00.000Z');
    expect(s.at('2026-01-12T09:59')).toEqual({ connection: 'online', overdue: false, alerts: [] });
    s.signal('2026-01-12T10:00:00.000Z');
    expect(s.at('2026-01-12T10:00').overdue).toBe(true);
    s.workday('2026-01-12', '10:20');
    expect(s.at('2026-01-12T17:45').overdue).toBe(false);
  });

  it('довгі свята: після 80 год — звичайна тривога; копія, старша за 80 год, прострочена одразу після ввімкнення', () => {
    const s = scenario('working-hours');
    s.workday('2026-01-09');
    expect(s.at('2026-01-13T01:00')).toMatchObject({ connection: 'off-hours', alerts: [] });
    expect(s.at('2026-01-13T01:31')).toEqual({ connection: 'offline', overdue: true, alerts: ['went-offline'] });
    s.repository.markOfflineAlerted('discord', ID, '2026-01-13T01:31:00.000Z');
    s.signal('2026-01-15T08:00:00.000Z');
    expect(s.at('2026-01-15T08:05')).toEqual({ connection: 'online', overdue: true, alerts: ['recovered'] });
  });

  it('щодня ввімкнений, але бекап не робиться — тривога', () => {
    const s = scenario('working-hours');
    s.workday('2026-01-06');
    s.workday('2026-01-07', null);
    s.workday('2026-01-08', null);
    expect(s.at('2026-01-08T09:59').overdue).toBe(false);
    expect(s.at('2026-01-08T17:45').overdue).toBe(true);
  });

  it('без профілю й always-on: ніч мовчання — тривога', () => {
    for (const profile of [undefined, 'always-on'] as const) {
      const s = scenario(profile);
      s.workday('2026-01-08');
      expect(s.at('2026-01-08T23:00')).toMatchObject({ connection: 'offline', alerts: ['went-offline'] });
      expect(s.at('2026-01-09T14:41').overdue).toBe(true);
    }
  });

  it('профіль приймається з heartbeat і подій; невідомий чи відсутній не змінює відомого', async () => {
    const s = scenario();
    const key = s.repository.issueApiKey(ID, hashSecret('c'), '2026-01-05T08:01:00.000Z')!;
    const post = (path: string, body: object) => request(s.app).post(`/api/v1/${path}`).set('X-Api-Key', key).send(body);
    const profile = () => s.repository.getServer(ID)!.server_profile;
    const event = { category: 'health', severity: 'SUCCESS', payload: { message: 'm' } };

    expect((await post('heartbeat', {})).status).toBe(202);
    expect(profile()).toBeNull();
    expect((await post('events', { ...event, serverProfile: 'working-hours' })).status).toBe(202);
    expect(profile()).toBe('working-hours');
    expect((await post('events', event)).status).toBe(202);
    expect((await post('heartbeat', { serverProfile: 'щось нове' })).status).toBe(202);
    expect(profile()).toBe('working-hours');
    await post('heartbeat', { serverProfile: 'always-on' });
    expect(profile()).toBe('always-on');
  });
});

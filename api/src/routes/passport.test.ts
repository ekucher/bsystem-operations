import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { addApprovedServer, buildTestApp, createTestUser } from '../testUtils.js';
import { windowsSupportEnd } from '../windowsSupport.js';

const GB = 1024 ** 3;
// Як надсилає PowerShell: сім цифр частки секунди.
const FULL = {
  schemaVersion: 1,
  occurredAt: '2026-12-26T21:00:00.0000000Z',
  os: {
    name: 'Microsoft Windows Server 2022 Standard', version: '10.0.20348', build: '20348.2849', displayVersion: '21H2',
    edition: 'ServerStandard', server: true, architecture: '64-bit', installedAt: '2025-01-02T03:04:05.1234567Z',
  },
  lastBootAt: '2026-12-20T01:02:03.0000000Z', utcOffsetMinutes: 120, powershell: '5.1.20348.2849', domainJoined: false,
  hardware: {
    manufacturer: 'QEMU', model: 'Standard PC', virtual: true, cpu: { name: 'Test CPU', sockets: 1, cores: 4, threads: 8 },
    memoryTotalBytes: 16 * GB, memoryFreeBytes: 8 * GB,
  },
  volumes: [{ name: 'c:', fileSystem: 'NTFS', totalBytes: 100 * GB, freeBytes: 40 * GB, roles: ['system', 'data'] }],
  disks: [{ model: 'Test SSD', mediaType: 'SSD', sizeBytes: 100 * GB, health: 'healthy', predictFailure: false }],
  updates: { lastInstalledAt: '2026-12-10T00:00:00.0000000Z', pendingReboot: true },
  events30d: { unexpectedShutdowns: 0, blueScreens: 0, diskErrors: 2 },
  ipv4: ['192.168.1.10'],
};

async function setup() {
  const ctx = buildTestApp();
  const server = addApprovedServer(ctx.repository);
  await createTestUser(ctx.repository, 'viewer', 'test-password', 'viewer');
  const agent = request.agent(ctx.app);
  await agent.post('/api/v1/auth/login').send({ username: 'viewer', password: 'test-password' });
  const send = (body: object, key = server.apiKey, app = ctx.app) => request(app).post('/api/v1/passport').set('X-Api-Key', key).send(body);
  const read = async () => (await agent.get(`/api/v1/admin/servers/${server.id}`)).body.passport;
  return { ...ctx, server, agent, send, read };
}

describe('паспорт сервера', () => {
  it('до першого — null; зберігається лише останній; видно тільки в картці', async () => {
    const { send, read, agent } = await setup();
    expect(await read()).toBeNull();
    expect((await send(FULL)).status).toBe(202);
    expect(await read()).toMatchObject({
      os: { name: FULL.os.name, installedAt: '2025-01-02T03:04:05.123Z' }, windowsSupportEnd: '2031-10-14', lastBootAt: '2026-12-20T01:02:03.000Z',
      volumes: [{ name: 'C:', roles: ['system', 'data'] }], events30d: { diskErrors: 2 }, ipv4: ['192.168.1.10'],
    });
    const overview = await agent.get('/api/v1/admin/servers');
    expect(overview.text).not.toContain('192.168.1.10');
    expect((await send({ schemaVersion: 2, future: 1 })).status).toBe(202);
    const last = await read();
    expect(Object.keys(last).sort()).toEqual(['receivedAt', 'windowsSupportEnd']);
    expect(last.windowsSupportEnd).toBeNull();
  });

  it('хибне й заборонене відкидається поодинці, решта лишається', async () => {
    const { send, read } = await setup();
    const res = await send({
      ...FULL,
      lastBootAt: 'учора', powershell: 5, hostname: 'x', serialNumber: 'SECRET', os: { ...FULL.os, name: 'Windows\u0000\n  Server', installedAt: 7, productKey: 'SECRET' },
      volumes: [FULL.volumes[0], { name: '\\\\nas\\share', totalBytes: 1, freeBytes: 0 }, { name: 'D:', totalBytes: 1, freeBytes: 2 }, 'x', { name: 'E:', totalBytes: 2, freeBytes: 1, roles: ['чужа', 'copies'] }],
      disks: [{ model: 'A', health: 'добре', serial: 'SECRET' }],
      ipv4: ['192.168.1.10', '8.8.8.8', '169.254.1.1', '127.0.0.1', '10.1', '172.31.0.1', '172.32.0.1'],
    });
    expect(res.status).toBe(202);
    const passport = await read();
    expect(passport).not.toHaveProperty('lastBootAt');
    expect(passport).not.toHaveProperty('powershell');
    expect(passport.os.name).toBe('Windows Server');
    expect(passport.volumes.map((v: { name: string; roles: string[] }) => [v.name, v.roles])).toEqual([['C:', ['system', 'data']], ['E:', ['copies']]]);
    expect(passport.disks).toEqual([{ model: 'A' }]);
    expect(passport.ipv4).toEqual(['192.168.1.10', '172.31.0.1']);
    expect(JSON.stringify(passport)).not.toContain('SECRET');
  });

  it('без ключа чи з чужим — 401, не об’єкт — 400; порт закладів приймає до 16 КБ', async () => {
    const { app, ingest, send, read, server } = await setup();
    expect((await request(app).post('/api/v1/passport').send(FULL)).status).toBe(401);
    expect((await send(FULL, 'wrong')).status).toBe(401);
    expect((await send([])).status).toBe(400);
    expect(await read()).toBeNull();
    expect((await send({ ...FULL, pad: 'x'.repeat(17_000) }, server.apiKey, ingest)).status).toBe(413);
    expect((await send(FULL, server.apiKey, ingest)).status).toBe(202);
    expect(await read()).not.toBeNull();
  });
});

describe('кінець підтримки Windows', () => {
  it.each([
    [{ build: '9600.1', server: true }, '2023-10-10'],
    [{ build: '26100.1', server: true }, '2034-11-14'],
    [{ build: '26100.1', server: false, edition: 'Professional' }, '2026-10-13'],
    [{ build: '26100.1', server: false, edition: 'Enterprise' }, '2027-10-12'],
    [{ build: '26100.1', server: false, edition: 'EnterpriseS' }, '2029-10-09'],
    [{ build: '26100.1', server: false, edition: 'IoTEnterpriseS' }, null],
    [{ build: '26100.1', server: false, edition: 'EnterpriseSEval' }, null],
    [{ build: '26100.1', server: false, edition: 'EnterpriseEval' }, null],
    [{ build: '26100.1', server: false, edition: 'Embedded' }, null],
    [{ build: '26100.1', server: false, edition: 'CoreSingleLanguage' }, '2026-10-13'],
    [{ build: '26100.1', server: false }, null],
    [{ build: '26100.1' }, null],
    [{ build: '99999.1', server: true }, null],
    [{}, null],
  ])('%j → %s', (os, expected) => expect(windowsSupportEnd(os)).toBe(expected));
});

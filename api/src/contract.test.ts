import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertTargets } from './alertChannels.js';
import { hashSecret } from './crypto.js';
import { EnrollmentCodeStore } from './enrollmentCodes.js';
import { NotificationStore } from './notificationStore.js';
import { NotificationRequest, NotificationStatus, RegisterRequest } from './schemas.js';
import { addApprovedServer, buildTestApp, createTestUser } from './testUtils.js';

// Еталони, спільні з BRAVO-Toolkit: docs/contract/v1/README.md.
const DOCS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const CONTRACT = path.join(DOCS, 'contract', 'v1');

interface Case {
  given?: string;
  request: { method: 'GET' | 'POST'; path: string; headers: Record<string, string>; body?: unknown; bodyText?: string };
  response: { status: number; body: Record<string, unknown> };
}
const load = (name: string) => JSON.parse(readFileSync(path.join(CONTRACT, `${name}.json`), 'utf-8')) as Case;
const names = (prefix: string) =>
  readdirSync(CONTRACT)
    .filter((file) => file.startsWith(prefix) && file.endsWith('.json'))
    .map((file) => file.slice(0, -5));

const TWO: AlertTargets = {
  'discord-general': { url: 'https://discord.test/hook' },
  'slack-general': { url: 'https://slack.test/hook' },
};

// Обидва порти мають відповідати однаково.
let port: 'app' | 'ingest';

function setup(alertTargets: AlertTargets = TWO) {
  const ctx = buildTestApp({ alertTargets });
  const { apiKey, id } = addApprovedServer(ctx.repository);
  const send = ({ request: req }: Case) => {
    const headers = Object.fromEntries(
      Object.entries(req.headers).map(([name, value]) => [name, value === '<ключ сервера>' ? apiKey : value]),
    );
    const call = request(ctx[port])[req.method === 'GET' ? 'get' : 'post'](req.path).set(headers);
    return req.method === 'GET'
      ? call
      : call.set('Content-Type', 'application/json; charset=utf-8').send(req.bodyText ?? JSON.stringify(req.body));
  };
  return { ...ctx, id, apiKey, send, store: new NotificationStore(ctx.db) };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  // Час у еталонах сталий, а повідомлення, старше за добу, вже не надсилається.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-25T06:30:03.000Z');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(['app', 'ingest'] as const)('контракт: повідомлення (%s)', (name) => {
  beforeEach(() => void (port = name));

  it.each(names('notification-').filter((name) => !name.startsWith('notification-state-')))('%s', async (name) => {
    const ctx = setup();
    const example = load(name);
    if (example.given) {
      expect((await ctx.send(load('notification-general'))).status).toBe(202);
    }
    const res = await ctx.send(example);
    expect([res.status, res.body]).toMatchObject([example.response.status, example.response.body]);
    const stored = ctx.store.list({ limit: 10 }).notifications.length;
    expect(stored).toBe(example.response.status === 202 ? 1 : 0);
  });

  it.each(NotificationStatus.options)('стан %s', async (status) => {
    const ctx = setup(status === 'stored' ? {} : TWO);
    await ctx.send(load('notification-general'));
    const outcomes = { pending: [], delivered: ['delivered', 'delivered'], partial: ['delivered', 'failed'], failed: ['failed', 'failed'], stored: [] };
    outcomes[status].forEach((outcome, i) =>
      ctx.db.prepare('UPDATE notification_deliveries SET status = ? WHERE id = ?').run(outcome, i + 1),
    );
    const example = load(`notification-state-${status}`);
    const res = await ctx.send(example);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(Object.keys(example.response.body).sort());
    expect(res.body).toMatchObject({ notificationId: example.response.body.notificationId, status });
  });

  it('невідоме повідомлення', async () => {
    const example = load('notification-state-unknown');
    const res = await setup().send(example);
    expect([res.status, res.body]).toEqual([404, example.response.body]);
  });
});

describe.each(['app', 'ingest'] as const)('контракт: реєстрація (%s)', (name) => {
  beforeEach(() => {
    port = name;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  // Код і ключ у прикладах вигадані: у відповіді замінюється ключ, у базі —
  // хеш коду.
  async function prepare(given: string | undefined) {
    const ctx = setup();
    const admin = await createTestUser(ctx.repository, 'admin', 'test-password');
    const { view } = new EnrollmentCodeStore(ctx.db, ctx.repository).issue({
      institutionName: 'Заклад', institutionCode: '00000000', productType: 'LIMS', serverId: null, adminUserId: admin.id, now: new Date(),
    });
    const set = (sql: string, value: string) => ctx.db.prepare(`UPDATE enrollment_codes SET ${sql} = ? WHERE id = ?`).run(value, view.id);
    set('code_hash', hashSecret((load('register').request.body as { code: string }).code));
    if (given?.startsWith('register')) {
      const { body } = await ctx.send(load('register'));
      if (given.endsWith('ключ використано')) {
        await request(ctx[port]).post('/api/v1/heartbeat').set('X-Api-Key', body.apiKey).send({});
      }
    } else if (given === 'код прострочено') {
      set('expires_at', new Date().toISOString());
    } else if (given === 'код скасовано') {
      set('revoked_at', new Date().toISOString());
    } else {
      expect([undefined, 'код чинний']).toContain(given);
    }
    return ctx;
  }

  it.each(names('register'))('%s', async (name) => {
    const example = load(name);
    const ctx = await prepare(example.given);
    const res = await ctx.send(example);
    expect(res.status).toBe(example.response.status);
    if (res.status === 200) {
      expect(res.body.apiKey).toMatch(/^bop_[0-9a-f]{64}$/);
      expect({ ...res.body, apiKey: example.response.body.apiKey }).toEqual(example.response.body);
    } else if (res.status === 401) {
      expect(res.body).toEqual({ error: 'code_rejected' });
    } else {
      expect(res.body).toMatchObject(example.response.body);
    }
  });
});

describe('openapi.yaml відповідає схемам', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc = parseYaml(readFileSync(path.join(DOCS, 'openapi.yaml'), 'utf-8')) as any;
  const fields = (name: string) => {
    const schema = doc.components.schemas[name];
    return { all: Object.keys(schema.properties).sort(), required: [...schema.required].sort() };
  };
  const required = (shape: Record<string, { safeParse: (value: unknown) => { success: boolean } }>) =>
    Object.keys(shape).filter((key) => !shape[key].safeParse(undefined).success).sort();

  it('RegisterRequest', () => {
    expect(fields('RegisterRequest')).toEqual({
      all: Object.keys(RegisterRequest.shape).sort(),
      required: required(RegisterRequest.shape),
    });
  });

  it('NotificationRequest', () => {
    const { all, required: documented } = fields('NotificationRequest');
    expect(all).toEqual(Object.keys(NotificationRequest.shape).sort());
    expect(documented).toEqual(required(NotificationRequest.shape));
    expect(doc.components.schemas.NotificationStatus.enum).toEqual(NotificationStatus.options);
  });
});

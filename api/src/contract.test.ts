import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import type { AlertTargets } from './alertChannels.js';
import { NotificationStore } from './notificationStore.js';
import { NotificationRequest, NotificationStatus } from './schemas.js';
import { addApprovedServer, buildTestApp } from './testUtils.js';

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

function setup(alertTargets: AlertTargets = TWO) {
  const ctx = buildTestApp({ alertTargets });
  const { apiKey, id } = addApprovedServer(ctx.repository);
  const send = ({ request: req }: Case) => {
    const headers = Object.fromEntries(
      Object.entries(req.headers).map(([name, value]) => [name, value === '<ключ сервера>' ? apiKey : value]),
    );
    const call = request(ctx.app)[req.method === 'GET' ? 'get' : 'post'](req.path).set(headers);
    return req.method === 'GET'
      ? call
      : call.set('Content-Type', 'application/json; charset=utf-8').send(req.bodyText ?? JSON.stringify(req.body));
  };
  return { ...ctx, id, apiKey, send, store: new NotificationStore(ctx.db) };
}

describe('контракт: повідомлення', () => {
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

describe('openapi.yaml відповідає схемам', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doc = parseYaml(readFileSync(path.join(DOCS, 'openapi.yaml'), 'utf-8')) as any;
  const fields = (name: string) => {
    const schema = doc.components.schemas[name];
    return { all: Object.keys(schema.properties).sort(), required: [...schema.required].sort() };
  };
  const required = (shape: Record<string, { safeParse: (value: unknown) => { success: boolean } }>) =>
    Object.keys(shape).filter((key) => !shape[key].safeParse(undefined).success).sort();

  it('NotificationRequest', () => {
    const { all, required: documented } = fields('NotificationRequest');
    expect(all).toEqual(Object.keys(NotificationRequest.shape).sort());
    expect(documented).toEqual(required(NotificationRequest.shape));
    expect(doc.components.schemas.NotificationStatus.enum).toEqual(NotificationStatus.options);
  });
});

import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertDeliveryError, sendAlert, type AlertChannel, type AlertTargets } from './alertChannels.js';
import { setupViber, viberToken } from './cli/viber-setup.js';
import { MIGRATIONS, runMigrations } from './migrations.js';
import { runOfflineCheck } from './offlineMonitor.js';
import { buildTestApp, createTestUser } from './testUtils.js';

const BOT_TOKEN = `1:${'x'.repeat(30)}`;
const TARGETS: Required<AlertTargets> = {
  discord: { url: 'https://discord.test/hook' },
  telegram: { botToken: BOT_TOKEN, chatId: '-1001' },
  slack: { url: 'https://slack.test/hook' },
  teams: { url: 'https://teams.test/hook' },
  viber: { authToken: 'viber-test-token-0000' },
  'discord-general': { url: 'https://discord-general.test/hook' },
  'slack-general': { url: 'https://slack-general.test/hook' },
};
// Одна відповідь для всіх: Viber читає тіло, решті досить коду.
const ok = () => viberReply({ status: 0, members: [{ id: 'a', role: 'admin' }, { id: 'boss', role: 'superadmin' }] });
const viberReply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => ok());
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const sent = (call = 0) => {
  const [url, init] = fetchMock.mock.calls[call] as [string, { body: string }];
  return { url, body: JSON.parse(init.body) };
};
const failure = (channel: AlertChannel) => sendAlert(channel, TARGETS, 'x').then(() => null, (err: unknown) => err);

describe('sendAlert', () => {
  it('Discord: згадки вимкнено', async () => {
    await sendAlert('discord', TARGETS, 'hi @everyone');
    expect(sent()).toEqual({ url: TARGETS.discord.url, body: { content: 'hi @everyone', allowed_mentions: { parse: [] } } });
  });

  it('Telegram: текст без розмітки в заданий чат', async () => {
    await sendAlert('telegram', TARGETS, 'a_b <i>');
    expect(sent()).toEqual({
      url: `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
      body: { chat_id: '-1001', text: 'a_b <i>', link_preview_options: { is_disabled: true } },
    });
  });

  it('Slack: керівні символи екрановано, <!channel> нікого не згадає', async () => {
    await sendAlert('slack', TARGETS, '<!channel> & co');
    expect(sent().body).toEqual({ text: '&lt;!channel&gt; &amp; co', mrkdwn: false });
  });

  it('Teams: Adaptive Card для Workflows, кожен рядок окремим блоком', async () => {
    await sendAlert('teams', TARGETS, 'hi\nthere');
    const [card] = sent().body.attachments;
    expect(card.contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(card.content.body).toEqual([
      { type: 'TextBlock', text: 'hi', wrap: true, weight: 'Bolder' },
      { type: 'TextBlock', text: 'there', wrap: true },
    ]);
  });

  it('Viber: пише від імені суперадміністратора каналу', async () => {
    await sendAlert('viber', TARGETS, 'hi');
    const auth_token = TARGETS.viber.authToken;
    expect([sent(0), sent(1)]).toEqual([
      { url: 'https://chatapi.viber.com/pa/get_account_info', body: { auth_token } },
      { url: 'https://chatapi.viber.com/pa/post', body: { auth_token, from: 'boss', type: 'text', text: 'hi' } },
    ]);
  });

  it.each([
    ['канал не зареєстровано', { status: 10 }, { reason: 'rejected', status: 10 }],
    ['забагато запитів', { status: 12 }, { reason: 'rate_limited', status: 12 }],
    ['немає суперадміністратора', { status: 0, members: [{ id: 'a', role: 'admin' }] }, { reason: 'no_superadmin' }],
    ['незрозуміла відповідь', 'oops', { reason: 'bad_response' }],
  ])('Viber: HTTP 200, але %s — це відмова', async (_name, body, expected) => {
    fetchMock.mockImplementation(async () => viberReply(body));
    expect(await failure('viber')).toMatchObject(expected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('viber-setup реєструє адресу й пояснює відмову', async () => {
    const token = TARGETS.viber.authToken;
    expect(await setupViber('https://site.test/v', token)).toBeNull();
    expect(sent()).toEqual({
      url: 'https://chatapi.viber.com/pa/set_webhook',
      body: { auth_token: token, url: 'https://site.test/v' },
    });
    fetchMock.mockImplementation(async () => viberReply({ status: 1 }));
    expect(await setupViber('https://site.test/v', token)).toContain('сертифікатом');
    expect(await setupViber('http://site.test/v', token)).toContain('https://');
    expect(await setupViber('https://site.test/v', undefined)).toContain('VIBER_AUTH_TOKEN');
    const config = { alertTargets: TARGETS, alertGroupWebhooks: [{ messenger: 'viber' as const, name: 'Київ', authToken: 'group-token' }] };
    expect([viberToken(config), viberToken(config, 'Київ'.normalize('NFD')), viberToken(config, 'Інша')]).toEqual([token, 'group-token', undefined]);
  });

  it('обрізає текст до межі Telegram', async () => {
    await sendAlert('telegram', TARGETS, 'a'.repeat(5000));
    expect(sent().body.text).toHaveLength(4096);
  });

  it.each([
    ['discord', { headers: { 'Retry-After': '2' } }, '{"retry_after":0.5}'],
    ['telegram', {}, '{"parameters":{"retry_after":2}}'],
  ] as const)('%s: 429 — чекає вказаний час і повторює один раз', async (channel, init, body) => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 429, ...init }));
    const pending = sendAlert(channel, TARGETS, 'x');
    await vi.advanceTimersByTimeAsync(1_900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('друга відмова 429 — помилка без нових спроб', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => new Response(null, { status: 429 }));
    const pending = failure('slack');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toMatchObject({ reason: 'rate_limited', status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('завислий запит обривається за 10 с', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const pending = failure('teams');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toMatchObject({ reason: 'timeout' });
  });

  it('помилка не містить токена, навіть якщо він був у тексті збою', async () => {
    fetchMock.mockRejectedValue(new Error(`connect failed: https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`));
    const err = (await failure('telegram')) as AlertDeliveryError;
    expect(err).toBeInstanceOf(AlertDeliveryError);
    expect(err.reason).toBe('network');
    expect(`${err.message}${err.stack}${String(err.cause)}`).not.toContain(BOT_TOKEN);
  });
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

async function setup(alertTargets: AlertTargets = TARGETS) {
  const built = buildTestApp({ alertTargets });
  const { app, repository } = built;
  const admin = await createTestUser(repository, 'admin', 'test-password', 'admin');
  await createTestUser(repository, 'viewer', 'test-password', 'viewer');
  const login = async (username: string) => {
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ username, password: 'test-password' });
    return agent;
  };
  const id = randomUUID();
  repository.upsertPendingServer({
    id, institutionCode: '00000000', productType: 'LIMS', hostname: 'SRV-01', claim: 'c', now: hoursAgo(100),
  });
  repository.approveServer(id, hoursAgo(100));
  const config = (built as unknown as { config: Parameters<typeof runOfflineCheck>[1] }).config;
  return { app, repository, admin, login, id, check: () => runOfflineCheck(repository, config, new Date()) };
}

describe('монітор із кількома каналами', () => {
  const hits = (host: string) => fetchMock.mock.calls.filter(([url]) => String(url).includes(host)).length;

  it('збій одного каналу повторюється лише в ньому', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { check, repository, id } = await setup();
    let slackUp = false;
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('slack') && !slackUp ? new Response(null, { status: 500 }) : ok(),
    );
    await check();
    slackUp = true;
    await check();
    await check();
    expect(['discord', 'telegram', 'slack', 'teams', 'viber'].map(hits)).toEqual([1, 1, 2, 1, 2]);
    expect(repository.listOfflineAlerts('slack').has(id)).toBe(true);
  });

  it('вимкнений канал мовчить і не шле запізнілого «знову онлайн»', async () => {
    const { check, repository, admin, id } = await setup({ discord: TARGETS.discord, slack: TARGETS.slack });
    await check();
    repository.setAlertChannelEnabled('slack', false, admin.id, hoursAgo(0));
    await check();
    repository.touchHeartbeat(id, new Date(Date.now() + 1_000).toISOString(), undefined);
    repository.setAlertChannelEnabled('slack', true, admin.id, hoursAgo(0));
    await check();
    expect([hits('discord'), hits('slack')]).toEqual([2, 1]);
  });
});

describe('/admin/alert-channels', () => {
  const PATH = '/api/v1/admin/alert-channels';

  it('показує стан без адрес і токенів', async () => {
    const { login } = await setup({ telegram: TARGETS.telegram });
    const res = await (await login('admin')).get(PATH);
    expect(res.status).toBe(200);
    expect(res.body.channels).toHaveLength(5);
    expect(res.body.channels[1]).toEqual({
      channel: 'telegram', configured: true, enabled: true, updatedAt: null, updatedBy: null, lastSuccessAt: null, lastFailure: null,
    });
    expect(res.body.channels[0].configured).toBe(false);
    expect(res.text).not.toContain(BOT_TOKEN);
    expect(res.text).not.toContain('-1001');
  });

  it('лише для адміністратора', async () => {
    const { app, login } = await setup();
    const viewer = await login('viewer');
    expect((await viewer.get(PATH)).status).toBe(403);
    expect((await viewer.put(`${PATH}/slack`).send({ enabled: false })).status).toBe(403);
    expect((await viewer.post(`${PATH}/slack/test`)).status).toBe(403);
    expect((await request(app).get(PATH)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('зберігає вибір і хто його змінив', async () => {
    const { login, repository } = await setup();
    const res = await (await login('admin')).put(`${PATH}/slack`).send({ enabled: false });
    expect(res.body.channels[2]).toMatchObject({ channel: 'slack', enabled: false, updatedBy: 'admin' });
    expect(repository.listAlertChannelSettings().get('slack')?.enabled).toBe(false);
  });

  it('відхиляє невідомий і неналаштований канал та хибне тіло', async () => {
    const { login } = await setup({ slack: TARGETS.slack });
    const agent = await login('admin');
    expect((await agent.put(`${PATH}/signal`).send({ enabled: true })).status).toBe(404);
    expect((await agent.put(`${PATH}/teams`).send({ enabled: true })).status).toBe(409);
    expect((await agent.post(`${PATH}/teams/test`)).status).toBe(409);
    expect((await agent.put(`${PATH}/slack`).send({ enabled: 'yes' })).status).toBe(400);
  });

  it('перевірне повідомлення: успіх і причина відмови', async () => {
    const { login } = await setup();
    const agent = await login('admin');
    expect((await agent.post(`${PATH}/telegram/test`)).body).toEqual({ delivered: true });
    fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
    const res = await agent.post(`${PATH}/telegram/test`);
    expect([res.status, res.body]).toEqual([200, { delivered: false, reason: 'rejected', status: 403 }]);
  });
});

it('міграція 16 переносить наявні мітки в канал Discord', () => {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS.filter((m) => m.version <= 15));
  db.prepare(
    `INSERT INTO servers (id, institution_code, product_type, hostname, status, created_at, offline_alerted_at)
     VALUES ('a', '0', 'LIMS', 'A', 'approved', 't', 't1'), ('b', '0', 'LIMS', 'B', 'approved', 't', NULL)`,
  ).run();
  runMigrations(db);
  expect(db.prepare('SELECT * FROM offline_alerts').all()).toEqual([{ server_id: 'a', channel: 'discord', alerted_at: 't1' }]);
});

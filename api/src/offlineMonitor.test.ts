import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALERT_CHANNELS, sendAlert, type AlertChannel } from './alertChannels.js';
import { openDb } from './db.js';
import {
  computeOfflineTransitions,
  formatOfflineMessage,
  formatRecoveryMessage,
  runOfflineCheck,
  scheduleOfflineMonitor,
} from './offlineMonitor.js';
import { OperationsRepository, type ServerRow } from './repository.js';

const SERVER_ID = '44444444-4444-4444-8444-444444444444';

const CONFIG = {
  heartbeatExpectedIntervalMinutes: 60,
  heartbeatMissedThreshold: 2,
  backupOverdueHours: 30,
  workingHoursOfflineHours: 80,
  workingHoursBackupOverdueHours: 80,
};

function isoMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function makeServer(overrides: Partial<ServerRow> = {}): ServerRow {
  return {
    id: SERVER_ID,
    institution_code: '01234567',
    product_type: 'LIMS',
    hostname: 'HOUSE-LIMS-01',
    status: 'approved',
    api_key_hash: 'hash',
    bravo_version: null,
    created_at: isoMinutesAgo(1000),
    approved_at: isoMinutesAgo(1000),
    last_seen_at: null,
    last_heartbeat_at: null,
    last_backup_ok_at: null,
    key_issue_until: null,
    server_profile: null,
    online_since: null,
    enrollment_claim_hash: null,
    ...overrides,
  };
}

describe('computeOfflineTransitions', () => {
  it('flags a never-alerted offline server as went-offline', () => {
    const server = makeServer({ last_heartbeat_at: isoMinutesAgo(1000) });
    const transitions = computeOfflineTransitions([server], new Map(), new Date(), CONFIG);
    expect(transitions).toEqual([{ server, kind: 'went-offline' }]);
  });

  it('does not re-flag an already-alerted offline server', () => {
    const server = makeServer({ last_heartbeat_at: isoMinutesAgo(1000) });
    expect(computeOfflineTransitions([server], new Map([[SERVER_ID, isoMinutesAgo(10)]]), new Date(), CONFIG)).toEqual([]);
  });

  it('flags a recovered server (online again, still marked alerted)', () => {
    const server = makeServer({ last_seen_at: isoMinutesAgo(1) });
    const transitions = computeOfflineTransitions([server], new Map([[SERVER_ID, isoMinutesAgo(10)]]), new Date(), CONFIG);
    expect(transitions).toEqual([{ server, kind: 'recovered' }]);
  });

  it('ignores an online server with no prior alert', () => {
    const server = makeServer({ last_heartbeat_at: isoMinutesAgo(1) });
    expect(computeOfflineTransitions([server], new Map(), new Date(), CONFIG)).toEqual([]);
  });

  it('ignores a pending (never approved) server even without any heartbeat', () => {
    const server = makeServer({ status: 'pending', api_key_hash: null, last_heartbeat_at: null });
    expect(computeOfflineTransitions([server], new Map(), new Date(), CONFIG)).toEqual([]);
  });
});

describe('тексти сповіщень', () => {
  // Відправлені рядки з тіла запиту — те, що побачить читач.
  async function delivered(channel: AlertChannel, message: string): Promise<string> {
    const fetchMock = vi.fn(async (_url: string, _init: { body: string }) =>
      new Response(JSON.stringify({ status: 0, members: [{ id: 'a', role: 'superadmin' }] }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const url = 'https://hook.test/x';
    await sendAlert(channel, { discord: { url }, telegram: { botToken: 't', chatId: '1' }, slack: { url }, teams: { url }, viber: { authToken: 'v' } }, message);
    const body = JSON.parse(fetchMock.mock.calls.at(-1)![1].body);
    vi.unstubAllGlobals();
    return body.content ?? body.text ?? body.attachments[0].content.body.map((block: { text: string }) => block.text).join('\n');
  }

  const winter = makeServer({
    hostname: 'SRV-01',
    last_seen_at: '2026-12-23T12:05:00.000Z',
    last_backup_ok_at: '2026-12-22T21:00:00.000Z',
    online_since: '2026-12-23T15:20:30.000Z',
  });
  const now = new Date('2026-12-23T14:15:00.000Z');
  const mark = '2026-12-23T12:50:00.000Z';

  it.each(ALERT_CHANNELS)('%s: обидві події', async (channel) => {
    const bold = (line: string) => (channel === 'discord' ? `**${line}**` : line);
    expect(await delivered(channel, formatOfflineMessage(winter, channel, now))).toBe(
      [
        bold("⚠️ SRV-01 (01234567): сервер не на зв'язку"),
        'Останній сигнал: 23.12.2026 14:05 (2 год. 10 хв. тому)',
        'Остання справна копія: 22.12.2026 23:00',
        'Потрібна дія: перевірити, чи ввімкнений сервер і чи є на ньому інтернет.',
      ].join('\n'),
    );
    expect(await delivered(channel, formatRecoveryMessage(winter, channel, mark))).toBe(
      [
        bold("✅ SRV-01 (01234567): сервер знову на зв'язку"),
        "Сигнал відновлено: 23.12.2026 17:20. Не було зв'язку понад 2 год. 30 хв.",
      ].join('\n'),
    );
  });

  it.each([
    ['discord', '**⚠️ a\\_b\\*\\[x\\] \\# y @\u200Beveryone \\<!channel\\> (0\\_1):'],
    ['teams', '⚠️ a\\_b\\*\\[x\\] \\# y @\u200Beveryone \\<!channel\\> (0\\_1):'],
    ['telegram', '⚠️ a_b*[x] # y @\u200Beveryone <!channel> (0_1):'],
    ['slack', '⚠️ a_b*[x] # y @\u200Beveryone &lt;!channel&gt; (0_1):'],
    ['viber', '⚠️ a_b*[x] # y @\u200Beveryone <!channel> (0_1):'],
  ] as const)('%s: шкідлива назва лишається текстом у першому рядку', async (channel, start) => {
    const server = makeServer({ hostname: 'a_b*[x]\n# y @everyone <!channel>', institution_code: '0_1' });
    for (const message of [formatOfflineMessage(server, channel, now), formatRecoveryMessage(server, channel, mark)]) {
      const first = (await delivered(channel, message)).split('\n')[0];
      expect(first.replace('✅', '⚠️').startsWith(start)).toBe(true);
    }
  });

  it('улітку — київський літній час, незалежно від пояса машини', () => {
    const server = makeServer({
      last_seen_at: '2026-07-31T21:30:00.000Z',
      last_backup_ok_at: '2026-03-29T01:00:00.000Z',
      online_since: '2026-08-02T00:00:00.000Z',
    });
    const offline = formatOfflineMessage(server, 'telegram', new Date('2026-08-01T22:30:00.000Z'));
    expect(offline).toContain('Останній сигнал: 01.08.2026 00:30 (1 дн. 1 год. тому)');
    expect(offline).toContain('Остання справна копія: 29.03.2026 04:00');
    expect(formatRecoveryMessage(server, 'telegram', '2026-08-01T22:00:00.000Z')).toContain(
      "02.08.2026 03:00. Не було зв'язку понад 2 год.",
    );
  });

  it('порожні поля: нічого невідомого не стверджується', () => {
    const server = makeServer();
    expect(formatOfflineMessage(server, 'telegram', now)).toBe(
      [
        "⚠️ HOUSE-LIMS-01 (01234567): сервер не на зв'язку",
        'Останній сигнал: ще не було',
        'Потрібна дія: перевірити, чи ввімкнений сервер і чи є на ньому інтернет.',
      ].join('\n'),
    );
    expect(formatRecoveryMessage(server, 'telegram', mark)).toBe("✅ HOUSE-LIMS-01 (01234567): сервер знову на зв'язку");
  });

  it('останній сигнал береться з heartbeat, коли last_seen_at порожній', () => {
    const server = makeServer({ last_heartbeat_at: '2026-12-23T14:14:30.000Z' });
    // Менше хвилини — без «тому».
    expect(formatOfflineMessage(server, 'telegram', now)).toContain('Останній сигнал: 23.12.2026 16:14\n');
  });

  it('відновлення: без online_since — last_seen_at; тривалість ≤0 і старий online_since не називаються', () => {
    const at = (overrides: Partial<ServerRow>) =>
      formatRecoveryMessage(makeServer(overrides), 'telegram', mark).split('\n')[1];
    expect(at({ last_seen_at: '2026-12-23T13:35:00.000Z' })).toBe(
      "Сигнал відновлено: 23.12.2026 15:35. Не було зв'язку понад 45 хв.",
    );
    expect(at({ online_since: '2026-12-23T12:50:30.000Z' })).toBe('Сигнал відновлено: 23.12.2026 14:50.');
    expect(at({ online_since: mark })).toBeUndefined();
    expect(at({ online_since: '2026-12-01T00:00:00.000Z', last_seen_at: '2026-12-23T13:35:00.000Z' })).toBeUndefined();
  });

  it('найдовші назви вкладаються в межу Discord разом із першим рядком', async () => {
    const server = makeServer({ hostname: '*'.repeat(255), institution_code: '_'.repeat(255) });
    const message = formatOfflineMessage(server, 'discord', now);
    expect(await delivered('discord', message)).toBe(message);
  });
});

describe('runOfflineCheck', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is a no-op when no webhook URL is configured', async () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'LIMS',
      hostname: 'HOUSE-LIMS-01',
      claim: 'test-claim',
      now: isoMinutesAgo(1000),
    });
    repository.approveServer(SERVER_ID, isoMinutesAgo(1000));
    repository.touchHeartbeat(SERVER_ID, isoMinutesAgo(1000), undefined);

    const config = {
      alertTargets: {},
      heartbeatExpectedIntervalMinutes: 60,
      heartbeatMissedThreshold: 2,
    } as const;

    await runOfflineCheck(repository, config as never, new Date());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends an offline alert and sets the dedup marker exactly once across two ticks', async () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'LIMS',
      hostname: 'HOUSE-LIMS-01',
      claim: 'test-claim',
      now: isoMinutesAgo(1000),
    });
    repository.approveServer(SERVER_ID, isoMinutesAgo(1000));
    repository.touchHeartbeat(SERVER_ID, isoMinutesAgo(1000), undefined);

    const config = {
      alertTargets: { discord: { url: 'https://discord.test/webhook' } },
      heartbeatExpectedIntervalMinutes: 60,
      heartbeatMissedThreshold: 2,
    } as const;

    await runOfflineCheck(repository, config as never, new Date());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(repository.listOfflineAlerts('discord').has(SERVER_ID)).toBe(true);

    await runOfflineCheck(repository, config as never, new Date());
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends a recovery alert and clears the dedup marker once the server is back online', async () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'LIMS',
      hostname: 'HOUSE-LIMS-01',
      claim: 'test-claim',
      now: isoMinutesAgo(1000),
    });
    repository.approveServer(SERVER_ID, isoMinutesAgo(1000));
    repository.markOfflineAlerted('discord', SERVER_ID, isoMinutesAgo(30));
    repository.touchHeartbeat(SERVER_ID, isoMinutesAgo(1), undefined);

    const config = {
      alertTargets: { discord: { url: 'https://discord.test/webhook' } },
      heartbeatExpectedIntervalMinutes: 60,
      heartbeatMissedThreshold: 2,
    } as const;

    await runOfflineCheck(repository, config as never, new Date());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(repository.listOfflineAlerts('discord').has(SERVER_ID)).toBe(false);
  });

  it('does not write the dedup marker when the Discord send fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 500 })));
    const repository = new OperationsRepository(openDb(':memory:'));
    repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'LIMS',
      hostname: 'HOUSE-LIMS-01',
      claim: 'test-claim',
      now: isoMinutesAgo(1000),
    });
    repository.approveServer(SERVER_ID, isoMinutesAgo(1000));
    repository.touchHeartbeat(SERVER_ID, isoMinutesAgo(1000), undefined);

    const config = {
      alertTargets: { discord: { url: 'https://discord.test/webhook' } },
      heartbeatExpectedIntervalMinutes: 60,
      heartbeatMissedThreshold: 2,
    } as const;

    await runOfflineCheck(repository, config as never, new Date());
    expect(repository.listOfflineAlerts('discord').has(SERVER_ID)).toBe(false);
  });
});

// D5 (Wave 2 hardening): a freshly-approved server has no last_heartbeat_at
// yet — its agent hasn't sent a first heartbeat. It must get the same
// grace window from approved_at that an already-reporting server gets
// between heartbeats, not be flagged offline immediately.
describe('runOfflineCheck grace period for freshly-approved servers (D5)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not alert immediately after approval, before any heartbeat is due', async () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'LIMS',
      hostname: 'HOUSE-LIMS-01',
      claim: 'test-claim',
      now: isoMinutesAgo(5),
    });
    const approvedAt = new Date().toISOString();
    repository.approveServer(SERVER_ID, approvedAt);
    // No touchHeartbeat call — the agent has not checked in yet.

    const config = {
      alertTargets: { discord: { url: 'https://discord.test/webhook' } },
      heartbeatExpectedIntervalMinutes: 60,
      heartbeatMissedThreshold: 2,
    } as const;

    // Run the check immediately (same instant as approval).
    await runOfflineCheck(repository, config as never, new Date(Date.parse(approvedAt)));
    expect(fetch).not.toHaveBeenCalled();
    expect(repository.listOfflineAlerts('discord').has(SERVER_ID)).toBe(false);
  });

  it('alerts once the grace window elapses with still no heartbeat', async () => {
    const repository = new OperationsRepository(openDb(':memory:'));
    repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'LIMS',
      hostname: 'HOUSE-LIMS-01',
      claim: 'test-claim',
      now: isoMinutesAgo(200),
    });
    const approvedAt = isoMinutesAgo(200);
    repository.approveServer(SERVER_ID, approvedAt);
    // Still no touchHeartbeat call.

    const config = {
      alertTargets: { discord: { url: 'https://discord.test/webhook' } },
      heartbeatExpectedIntervalMinutes: 60,
      heartbeatMissedThreshold: 2,
    } as const;

    // Grace window is 60 * 2 = 120 minutes; approvedAt was 200 minutes ago,
    // well past it.
    await runOfflineCheck(repository, config as never, new Date());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(repository.listOfflineAlerts('discord').has(SERVER_ID)).toBe(true);
  });
});

// D6 (Wave 2 hardening): scheduleOfflineMonitor's re-entrancy guard. A tick
// that fires while the previous run's promise is still pending must be
// skipped, not run concurrently.
describe('scheduleOfflineMonitor single-flight guard (D6)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('skips a tick that fires while the previous check is still in flight', async () => {
    vi.useFakeTimers();
    const repository = new OperationsRepository(openDb(':memory:'));
    repository.upsertPendingServer({
      id: SERVER_ID,
      institutionCode: '01234567',
      productType: 'LIMS',
      hostname: 'HOUSE-LIMS-01',
      claim: 'test-claim',
      now: isoMinutesAgo(1000),
    });
    repository.approveServer(SERVER_ID, isoMinutesAgo(1000));
    repository.touchHeartbeat(SERVER_ID, isoMinutesAgo(1000), undefined);
    // Монітор щойно працював: перший тик сповіщає одразу.
    repository.saveMonitorCheck(isoMinutesAgo(0));

    let resolveFetch: (() => void) | undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = () => resolve(new Response(null, { status: 204 }));
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // Interval well under alertChannels.ts's 10s request timeout, so the
    // abort timer can't fire mid-test and free up the in-flight flag on
    // its own before we assert the guard skipped the second tick.
    const config = {
      alertTargets: { discord: { url: 'https://discord.test/webhook' } },
      heartbeatExpectedIntervalMinutes: 60,
      heartbeatMissedThreshold: 2,
      offlineCheckIntervalMinutes: 0.1, // 6s
    } as const;

    const timer = scheduleOfflineMonitor(repository, config as never);
    try {
      // The initial run() call fires synchronously; its fetch is still
      // pending (we haven't resolved it yet).
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Advance past one full interval while the first run is still
      // in-flight — the tick should be skipped, not started concurrently.
      await vi.advanceTimersByTimeAsync(6_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('skipping this tick'));

      // Let the first run finish, then confirm a later tick behaves
      // normally again (guard only blocks genuine overlap).
      resolveFetch?.();
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      clearInterval(timer);
      warnSpy.mockRestore();
    }
  });
});

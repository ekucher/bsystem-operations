import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    OPERATIONS_BOOTSTRAP_SECRET: 'a-real-secret-of-at-least-32-chars',
    ...overrides,
  } as NodeJS.ProcessEnv;
}

describe('loadConfig — valid input', () => {
  it('applies documented defaults when nothing is set', () => {
    const config = loadConfig(baseEnv());
    expect(config).toMatchObject({
      port: 8080,
      dbPath: './data/operations.sqlite3',
      eventRetentionDays: 90,
      heartbeatMissedThreshold: 2,
      sessionTtlHours: 24,
      cookieSecure: true,
      heartbeatExpectedIntervalMinutes: 60,
      backupOverdueHours: 30,
      workingHoursOfflineHours: 80,
      workingHoursBackupOverdueHours: 80,
      enrollmentKeyWindowHours: 24,
      trustProxyHops: 1,
      offlineCheckIntervalMinutes: 5,
      gitSha: 'unknown',
    });
    expect(config.bootstrapSecret).toBe('a-real-secret-of-at-least-32-chars');
    expect(config.alertTargets).toEqual({});
  });

  it('passes explicit valid values through unchanged', () => {
    const config = loadConfig(
      baseEnv({
        PORT: '9090',
        EVENT_RETENTION_DAYS: '30',
        HEARTBEAT_MISSED_THRESHOLD: '3',
        COOKIE_SECURE: 'false',
        DISCORD_ALERTS_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/abc',
        GIT_SHA: 'cafebabe',
      }),
    );
    expect(config.port).toBe(9090);
    expect(config.eventRetentionDays).toBe(30);
    expect(config.heartbeatMissedThreshold).toBe(3);
    expect(config.cookieSecure).toBe(false);
    expect(config.alertTargets).toEqual({ discord: { url: 'https://discord.com/api/webhooks/123/abc' } });
    expect(config.gitSha).toBe('cafebabe');
  });

  it('leaves bootstrapSecret undefined when unset (fail-closed enrollment)', () => {
    const config = loadConfig({} as NodeJS.ProcessEnv);
    expect(config.bootstrapSecret).toBeUndefined();
  });
});

describe('loadConfig — invalid input fails loudly', () => {
  it('rejects a non-numeric PORT', () => {
    expect(() => loadConfig(baseEnv({ PORT: 'not-a-number' }))).toThrow(ConfigError);
    try {
      loadConfig(baseEnv({ PORT: 'not-a-number' }));
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toContain('PORT');
    }
  });

  it('rejects negative EVENT_RETENTION_DAYS', () => {
    expect(() => loadConfig(baseEnv({ EVENT_RETENTION_DAYS: '-5' }))).toThrow(/EVENT_RETENTION_DAYS/);
  });

  it('rejects a zero HEARTBEAT_MISSED_THRESHOLD', () => {
    expect(() => loadConfig(baseEnv({ HEARTBEAT_MISSED_THRESHOLD: '0' }))).toThrow(ConfigError);
  });

  it('читає всі месенджери', () => {
    const botToken = `1:${'x'.repeat(30)}`;
    const config = loadConfig(
      baseEnv({
        SLACK_ALERTS_WEBHOOK_URL: ' https://slack.test/hook ',
        TEAMS_ALERTS_WEBHOOK_URL: 'https://teams.test/hook?sig=1',
        TELEGRAM_BOT_TOKEN: botToken,
        TELEGRAM_CHAT_ID: '-1001',
        VIBER_AUTH_TOKEN: 'viber-test-token-0000',
      }),
    );
    expect(config.alertTargets).toEqual({
      slack: { url: 'https://slack.test/hook' },
      teams: { url: 'https://teams.test/hook?sig=1' },
      telegram: { botToken, chatId: '-1001' },
      viber: { authToken: 'viber-test-token-0000' },
    });
  });

  it('відхиляє половину налаштувань Telegram і хибні значення, не показуючи їх', () => {
    expect(() => loadConfig(baseEnv({ TELEGRAM_CHAT_ID: '-1001' }))).toThrow(/set both or neither/);
    for (const [name, value] of [
      ['TELEGRAM_BOT_TOKEN', 'not-a-token'],
      ['TELEGRAM_CHAT_ID', 'my chat'],
      ['VIBER_AUTH_TOKEN', 'a b'],
      ['DISCORD_ALERTS_WEBHOOK_URL', 'http://discord.test/hidden-part'],
      ['SLACK_ALERTS_WEBHOOK_URL', 'http://slack.test/hidden-part'],
      ['TEAMS_ALERTS_WEBHOOK_URL', 'hidden-part'],
    ]) {
      let message = '';
      try {
        loadConfig(baseEnv({ [name]: value }));
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(name);
      expect(message).not.toContain(value);
    }
  });

  it('rejects a malformed DISCORD_ALERTS_WEBHOOK_URL', () => {
    expect(() => loadConfig(baseEnv({ DISCORD_ALERTS_WEBHOOK_URL: 'not a url' }))).toThrow(
      /DISCORD_ALERTS_WEBHOOK_URL/,
    );
  });

  it('rejects a non-integer SESSION_TTL_HOURS', () => {
    expect(() => loadConfig(baseEnv({ SESSION_TTL_HOURS: '12.5' }))).toThrow(ConfigError);
  });

  it('rejects a COOKIE_SECURE value that is neither "true" nor "false"', () => {
    expect(() => loadConfig(baseEnv({ COOKIE_SECURE: 'flase' }))).toThrow(ConfigError);
  });

  it('reports every invalid field in one error, not just the first', () => {
    try {
      loadConfig(baseEnv({ PORT: 'abc', EVENT_RETENTION_DAYS: '-1' }));
      expect.unreachable();
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('PORT');
      expect(message).toContain('EVENT_RETENTION_DAYS');
    }
  });
});

describe('ALERT_GROUP_WEBHOOKS', () => {
  const load = (value: string) => loadConfig(baseEnv({ ALERT_GROUP_WEBHOOKS: value })).alertGroupWebhooks;

  it('порожньо — немає; записи через будь-які пробіли, «ї» з комбінованим знаком — та сама назва', () => {
    expect([loadConfig(baseEnv()).alertGroupWebhooks, load(' ')]).toEqual([[], []]);
    expect(load(` discord:${'Київ'.normalize('NFD')}=https://discord.test/a?x=1=2\n slack:Київ=https://slack.test/b  teams:duty_1-2=https://teams.test/c `)).toEqual([
      { messenger: 'discord', name: 'Київ', url: 'https://discord.test/a?x=1=2' },
      { messenger: 'slack', name: 'Київ', url: 'https://slack.test/b' },
      { messenger: 'teams', name: 'duty_1-2', url: 'https://teams.test/c' },
    ]);
  });

  it('viber: замість адреси — токен каналу', () => {
    const token = 'hidden-part-token-0001';
    expect(load(`viber:Чергові=${token}`)).toEqual([{ messenger: 'viber', name: 'Чергові', authToken: token }]);
    for (const second of ['viber:Б=https://discord.test/hidden-part', 'viber:Б=hidden-part', `viber:Б=${token}`]) {
      let message = '';
      try {
        load(`viber:А=${token} ${second}`);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/ALERT_GROUP_WEBHOOKS: entry 2 /);
      expect(message).not.toMatch(/hidden-part/);
    }
  });

  it.each([
    ['https://discord.test/hidden-part'],
    ['discord:Б=http://discord.test/hidden-part'],
    ['telegram:Б=https://discord.test/hidden-part'],
    ['discord:Б.В=https://discord.test/hidden-part'],
    [`discord:${'б'.repeat(41)}=https://discord.test/hidden-part`],
    ['discord:а=https://discord.test/hidden-part'],
    ['slack:Б=https://DISCORD.test/first'],
  ])('помилка називає номер запису, а не його вміст: %s', (second) => {
    let message = '';
    try {
      load(`discord:А=https://discord.test/first ${second}`);
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      message = (err as Error).message;
    }
    expect(message).toMatch(/ALERT_GROUP_WEBHOOKS: entry 2 /);
    expect(message).not.toMatch(/hidden-part|discord\.test|first/i);
  });
});

describe('повідомлення закладів і публічний вхід', () => {
  it('типово вхід вимкнено, канал general не задано, тексти живуть 30 днів', () => {
    expect(loadConfig(baseEnv())).toMatchObject({ ingestPort: undefined, publicUrl: undefined, notificationRetentionDays: 30 });
  });

  it('читає general окремо від alerts', () => {
    const config = loadConfig(
      baseEnv({
        DISCORD_GENERAL_WEBHOOK_URL: 'https://discord.test/g',
        SLACK_GENERAL_WEBHOOK_URL: 'https://slack.test/g',
        INGEST_PORT: '8081',
        OPERATIONS_PUBLIC_URL: 'https://ingest.example:8443',
      }),
    );
    expect(config.alertTargets).toEqual({
      'discord-general': { url: 'https://discord.test/g' },
      'slack-general': { url: 'https://slack.test/g' },
    });
    expect(config).toMatchObject({ ingestPort: 8081, publicUrl: 'https://ingest.example:8443' });
  });

  it.each([
    ['INGEST_PORT', '8080'],
    ['INGEST_PORT', '70000'],
    ['OPERATIONS_PUBLIC_URL', 'http://ingest.example'],
    ['OPERATIONS_PUBLIC_URL', 'https://ingest.example/'],
    ['OPERATIONS_PUBLIC_URL', 'https://ingest.example/path'],
    ['OPERATIONS_PUBLIC_URL', 'https://user:pass@ingest.example'],
    ['OPERATIONS_PUBLIC_URL', 'https://ingest.example#x'],
    ['DISCORD_GENERAL_WEBHOOK_URL', 'http://discord.test/g'],
    ['NOTIFICATION_RETENTION_DAYS', '0'],
  ])('відхиляє %s=%s', (name, value) => {
    expect(() => loadConfig(baseEnv({ [name]: value }))).toThrow(new RegExp(name));
  });
});

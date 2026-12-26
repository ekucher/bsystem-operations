// Centralised env-var reading so every consumer sees the same defaults —
// scattering `process.env.X` across route files makes it easy for two
// places to disagree on a default.
//
// Every raw value is validated with zod before it becomes part of
// AppConfig: a typo'd PORT or a negative retention day count must fail
// loudly at startup (see loadConfig()/index.ts), not silently become NaN
// or a nonsensical negative duration three layers deep in some route.
import { z } from 'zod';
import { NAMED_MESSENGERS, WEBHOOK_MESSENGERS, type AlertTargets } from './alertChannels.js';
import { WEBHOOK_NAME } from './schemas.js';

// Канал для груп колег, заданий під назвою.
export type AlertGroupWebhook =
  | { messenger: (typeof WEBHOOK_MESSENGERS)[number]; name: string; url: string }
  | { messenger: 'viber'; name: string; authToken: string };

const VIBER_TOKEN = /^[A-Za-z0-9-]{20,}$/;

export interface AppConfig {
  port: number;
  dbPath: string;
  bootstrapSecret: string | undefined;
  eventRetentionDays: number;
  heartbeatMissedThreshold: number;
  // Etap 3 (local accounts):
  sessionTtlHours: number;
  // Secure-only cookies by default (fail safe); local dev over plain
  // http sets COOKIE_SECURE=false explicitly to opt out.
  cookieSecure: boolean;
  // BRAVO.config's operationsReportingSettings.HeartbeatIntervalMinutes
  // default — the API has no per-server interval (agents don't report
  // it), so this is a fleet-wide assumption used only to flag a server
  // "offline" in the overview/detail UI. Offline alerting reuses
  // the same threshold.
  // The reference signal is any authenticated request (event or
  // heartbeat). Toolkit 5.3 sends a heartbeat every 30 minutes.
  heartbeatExpectedIntervalMinutes: number;
  // Скільки годин може минути від останнього успішного бекапу, перш ніж
  // сервер позначається як прострочений.
  backupOverdueHours: number;
  // serverProfile=working-hours: how long such a server may stay silent
  // before it counts as offline, and how old its last backup may be while
  // it is switched off.
  workingHoursOfflineHours: number;
  workingHoursBackupOverdueHours: number;
  // How long after approve or reissue the agent may collect its key via
  // GET /enroll/:id.
  enrollmentKeyWindowHours: number;
  // Number of trusted reverse proxies in front of the API (Express
  // `trust proxy`).
  trustProxyHops: number;
  // Месенджери для сповіщень; незаданий канал просто вимкнено.
  alertTargets: AlertTargets;
  // Вебхуки для груп колег (alertGroups.ts); на екрані видно лише їхні назви.
  alertGroupWebhooks: AlertGroupWebhook[];
  // Порт окремого застосунку для закладів (ingestApp.ts); не задано — вимкнено.
  ingestPort: number | undefined;
  // Публічна адреса для рядка підключення `https://<адреса>#<код>`.
  publicUrl: string | undefined;
  notificationRetentionDays: number;
  offlineCheckIntervalMinutes: number;
  // Build/deploy metadata (git revision), surfaced by GET /health for
  // "which build is actually running" debugging. Baked into the image at
  // build time (see api/Dockerfile's GIT_SHA build arg) — falls back to
  // "unknown" when nothing supplied it, which is a legitimate value (e.g.
  // local `npm run dev`), not a config error.
  gitSha: string;
}

/** Thrown by loadConfig() when the environment fails validation. Message
 * is already human-readable (one line per bad field) — callers should
 * print `error.message` directly rather than a stack trace. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

// `defaultValue` is applied when the var is unset/empty, then the result
// (default or supplied string) is run through the same numeric checks —
// so a bad *default* would fail loudly too, not just bad user input.
function positiveInt(defaultValue: number) {
  return z.preprocess((value) => {
    if (value === undefined || value === '') {
      return defaultValue;
    }
    if (typeof value !== 'string') {
      return value;
    }
    const trimmed = value.trim();
    return trimmed === '' ? defaultValue : Number(trimmed);
  }, z.number().finite('must be a finite number').int('must be a whole number').positive('must be greater than 0'));
}

// Секрет спільний для всіх серверів і відкриває реєстрацію, тож заглушка
// з прикладу чи короткий рядок — помилка запуску, а не робоче значення.
function optionalBootstrapSecret() {
  const hint = 'generate one with `openssl rand -hex 32`';
  return z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .refine((value) => value !== 'change-me', { message: `must not be the placeholder "change-me" — ${hint}`, abort: true })
      .min(32, `must be at least 32 characters long — ${hint}`)
      .optional(),
  );
}

// Адреса вебхука — секрет, тож повідомлення про помилку її не повторює.
const httpsUrl = z.url({ protocol: /^https$/, message: 'must be a valid https:// URL' });

function optionalHttpsUrl() {
  return z.preprocess((value) => (typeof value === 'string' ? value.trim() || undefined : value), httpsUrl.optional());
}

// `discord:Інженери=https://… viber:Чергові=<токен>`. Помилка називає лише
// номер запису: у самому записі — секретна адреса чи токен.
function groupWebhooks() {
  const WEBHOOK = /^([a-z]+):([^=:]+)=(\S+)$/;
  const isMessenger = (value: string): value is AlertGroupWebhook['messenger'] =>
    (NAMED_MESSENGERS as readonly string[]).includes(value);
  return z
    .string()
    .default('')
    .transform((value, ctx) => {
      const webhooks: AlertGroupWebhook[] = [];
      const seen = new Map<string, number>();
      const entries = value.normalize('NFC').split(/\s+/).filter(Boolean);
      for (const [index, entry] of entries.entries()) {
        const problem = (message: string): void => {
          ctx.addIssue({ code: 'custom', message: `entry ${index + 1} ${message}` });
        };
        const [, messenger = '', name = '', secret = ''] = WEBHOOK.exec(entry) ?? [];
        const valid = messenger === 'viber' ? VIBER_TOKEN.test(secret) : httpsUrl.safeParse(secret).success;
        if (!isMessenger(messenger) || !WEBHOOK_NAME.test(name) || !valid) {
          problem('must be messenger:name=https://... (messenger is discord, slack or teams) or viber:name=<channel token>; name has up to 40 letters, digits, "_" or "-"');
          continue;
        }
        for (const key of [`${messenger}:${name.toLocaleLowerCase('uk')}`, messenger === 'viber' ? secret : new URL(secret).href]) {
          const first = seen.get(key);
          if (first !== undefined) {
            problem(`repeats the name or the address of entry ${first}`);
          }
          seen.set(key, first ?? index + 1);
        }
        webhooks.push(messenger === 'viber' ? { messenger, name, authToken: secret } : { messenger, name, url: secret });
      }
      return webhooks;
    });
}

// Лише адреса сервера: шлях, параметри чи облікові дані зламали б рядок
// підключення. Скісна риска в кінці — теж шлях: Caddy обслуговував би тільки
// «/», а на решту маршрутів відповідав би порожнім 200.
function optionalHttpsOrigin() {
  return z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || undefined : value),
    z
      .string()
      .refine((value) => URL.canParse(value) && new URL(value).protocol === 'https:' && new URL(value).origin === value, {
        message: 'must be https://host[:port] in lower case, without a path or trailing slash',
      })
      .optional(),
  );
}

function optionalPort() {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : undefined),
    z.number().int('must be a whole number').min(1).max(65535).optional(),
  );
}

function optionalPattern(pattern: RegExp, message: string) {
  return z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || undefined : value),
    z.string().regex(pattern, message).optional(),
  );
}

// Stricter than a loose truthy check on purpose: an unset/empty value
// falls back to `defaultValue`, but a *set* value that is neither "true"
// nor "false" (e.g. a typo like "flase") is now a startup error instead
// of silently resolving to whichever side happens to be safe.
function booleanFlag(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || value === '') {
      return defaultValue ? 'true' : 'false';
    }
    return value;
  }, z.enum(['true', 'false'], { message: 'must be "true" or "false"' }));
}

const envSchema = z.object({
  PORT: positiveInt(8080),
  DB_PATH: z.preprocess(
    (value) => (value === undefined || value === '' ? './data/operations.sqlite3' : value),
    z.string().min(1),
  ),
  // No default on purpose: enrollment routes (see routes/enroll.ts +
  // crypto.ts's secretsMatch) fail closed when this is undefined, rather
  // than accepting an empty string as a valid secret.
  OPERATIONS_BOOTSTRAP_SECRET: optionalBootstrapSecret(),
  EVENT_RETENTION_DAYS: positiveInt(90),
  // Matches the BRAVO-Toolkit agent side decision (Q20): 2 consecutive
  // missed heartbeats mark a server offline.
  HEARTBEAT_MISSED_THRESHOLD: positiveInt(2),
  SESSION_TTL_HOURS: positiveInt(24),
  COOKIE_SECURE: booleanFlag(true),
  // Heartbeat агента — кожні 30 хв; 60 × 2 = чотири пропущені поспіль.
  HEARTBEAT_EXPECTED_INTERVAL_MINUTES: positiveInt(60),
  // Бекап щоденний; 30 год = доба + запас на різну тривалість прогону,
  // тож пропущена ніч видна вже зранку.
  BACKUP_OVERDUE_HOURS: positiveInt(30),
  // 80 = вечір п'ятниці — ранок понеділка із запасом.
  WORKING_HOURS_OFFLINE_HOURS: positiveInt(80),
  WORKING_HOURS_BACKUP_OVERDUE_HOURS: positiveInt(80),
  ENROLLMENT_KEY_WINDOW_HOURS: positiveInt(24),
  TRUST_PROXY_HOPS: positiveInt(1),
  DISCORD_ALERTS_WEBHOOK_URL: optionalHttpsUrl(),
  SLACK_ALERTS_WEBHOOK_URL: optionalHttpsUrl(),
  TEAMS_ALERTS_WEBHOOK_URL: optionalHttpsUrl(),
  TELEGRAM_BOT_TOKEN: optionalPattern(/^\d+:[A-Za-z0-9_-]{30,}$/, 'must look like 123456789:AA... (issued by @BotFather)'),
  VIBER_AUTH_TOKEN: optionalPattern(VIBER_TOKEN, 'must be the token from the channel\'s Developer Tools'),
  TELEGRAM_CHAT_ID: optionalPattern(/^(-?\d+|@[A-Za-z][A-Za-z0-9_]{3,})$/, 'must be a numeric chat id or @channelname'),
  ALERT_GROUP_WEBHOOKS: groupWebhooks(),
  OFFLINE_CHECK_INTERVAL_MINUTES: positiveInt(5),
  DISCORD_GENERAL_WEBHOOK_URL: optionalHttpsUrl(),
  SLACK_GENERAL_WEBHOOK_URL: optionalHttpsUrl(),
  INGEST_PORT: optionalPort(),
  OPERATIONS_PUBLIC_URL: optionalHttpsOrigin(),
  NOTIFICATION_RETENTION_DAYS: positiveInt(30),
  GIT_SHA: z.preprocess((value) => (value === undefined || value === '' ? 'unknown' : value), z.string().min(1)),
});

type RawEnv = z.infer<typeof envSchema>;

// Single source of truth for "which env vars does this app actually
// read" — reused by the env/compose documentation-parity check
// (envDocsParity.test.ts) so that list doesn't have to be kept in sync
// by hand in two places.
export const ENV_VAR_NAMES = Object.keys(envSchema.shape) as Array<keyof RawEnv>;

function parseEnv(env: NodeJS.ProcessEnv): RawEnv {
  const raw: Record<string, string | undefined> = {};
  for (const key of ENV_VAR_NAMES) {
    raw[key] = env[key];
  }
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`Invalid environment configuration:\n${details}`);
  }
  // Половина налаштувань Telegram — це мовчки вимкнений канал, а не вибір.
  if ((result.data.TELEGRAM_BOT_TOKEN === undefined) !== (result.data.TELEGRAM_CHAT_ID === undefined)) {
    throw new ConfigError(
      'Invalid environment configuration:\n  - TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID: set both or neither',
    );
  }
  if (result.data.INGEST_PORT === result.data.PORT) {
    throw new ConfigError('Invalid environment configuration:\n  - INGEST_PORT: must differ from PORT');
  }
  return result.data;
}

function alertTargetsFrom(parsed: RawEnv): AlertTargets {
  const targets: AlertTargets = {};
  if (parsed.DISCORD_ALERTS_WEBHOOK_URL) {
    targets.discord = { url: parsed.DISCORD_ALERTS_WEBHOOK_URL };
  }
  if (parsed.TELEGRAM_BOT_TOKEN && parsed.TELEGRAM_CHAT_ID) {
    targets.telegram = { botToken: parsed.TELEGRAM_BOT_TOKEN, chatId: parsed.TELEGRAM_CHAT_ID };
  }
  if (parsed.SLACK_ALERTS_WEBHOOK_URL) {
    targets.slack = { url: parsed.SLACK_ALERTS_WEBHOOK_URL };
  }
  if (parsed.TEAMS_ALERTS_WEBHOOK_URL) {
    targets.teams = { url: parsed.TEAMS_ALERTS_WEBHOOK_URL };
  }
  if (parsed.VIBER_AUTH_TOKEN) {
    targets.viber = { authToken: parsed.VIBER_AUTH_TOKEN };
  }
  if (parsed.DISCORD_GENERAL_WEBHOOK_URL) {
    targets['discord-general'] = { url: parsed.DISCORD_GENERAL_WEBHOOK_URL };
  }
  if (parsed.SLACK_GENERAL_WEBHOOK_URL) {
    targets['slack-general'] = { url: parsed.SLACK_GENERAL_WEBHOOK_URL };
  }
  return targets;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = parseEnv(env);
  return {
    port: parsed.PORT,
    dbPath: parsed.DB_PATH,
    bootstrapSecret: parsed.OPERATIONS_BOOTSTRAP_SECRET,
    eventRetentionDays: parsed.EVENT_RETENTION_DAYS,
    heartbeatMissedThreshold: parsed.HEARTBEAT_MISSED_THRESHOLD,
    sessionTtlHours: parsed.SESSION_TTL_HOURS,
    cookieSecure: parsed.COOKIE_SECURE === 'true',
    heartbeatExpectedIntervalMinutes: parsed.HEARTBEAT_EXPECTED_INTERVAL_MINUTES,
    backupOverdueHours: parsed.BACKUP_OVERDUE_HOURS,
    workingHoursOfflineHours: parsed.WORKING_HOURS_OFFLINE_HOURS,
    workingHoursBackupOverdueHours: parsed.WORKING_HOURS_BACKUP_OVERDUE_HOURS,
    enrollmentKeyWindowHours: parsed.ENROLLMENT_KEY_WINDOW_HOURS,
    trustProxyHops: parsed.TRUST_PROXY_HOPS,
    alertTargets: alertTargetsFrom(parsed),
    alertGroupWebhooks: parsed.ALERT_GROUP_WEBHOOKS,
    ingestPort: parsed.INGEST_PORT,
    publicUrl: parsed.OPERATIONS_PUBLIC_URL,
    notificationRetentionDays: parsed.NOTIFICATION_RETENTION_DAYS,
    offlineCheckIntervalMinutes: parsed.OFFLINE_CHECK_INTERVAL_MINUTES,
    gitSha: parsed.GIT_SHA,
  };
}

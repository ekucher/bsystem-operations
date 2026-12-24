import { ALERT_CHANNELS, configuredChannels, sendAlert, type AlertChannel } from './alertChannels.js';
import { connectionState, type StatusConfig } from './serverStatus.js';
import type { OperationsRepository, ServerRow } from './repository.js';
import type { AppConfig } from './config.js';

// Pure function so the transition logic
// (who newly went offline, who just recovered) is testable without a DB
// or a network call — mirrors serverStatus.ts's connectionState() split.
export interface OfflineTransition {
  server: ServerRow;
  kind: 'went-offline' | 'recovered';
}

// «Знову онлайн» — лише за справжнім сигналом сервера після сповіщення:
// стан online дає й саме підтвердження (approved_at).
function signalledSince(server: ServerRow, since: string): boolean {
  return server.last_seen_at !== null && Date.parse(server.last_seen_at) > Date.parse(since);
}

export function computeOfflineTransitions(
  servers: ServerRow[],
  // server.id → коли про цей епізод уже сповіщено.
  alertedAt: ReadonlyMap<string, string>,
  now: Date,
  config: StatusConfig,
): OfflineTransition[] {
  const transitions: OfflineTransition[] = [];
  for (const server of servers) {
    // Only approved servers were ever actually reporting heartbeats — a
    // still-pending enrollment isn't "offline", it's just not onboarded
    // yet, and must not trigger an alert.
    if (server.status !== 'approved') {
      continue;
    }
    const connection = connectionState(server, now, config);
    const alerted = alertedAt.get(server.id);
    if (connection === 'offline' && !alerted) {
      transitions.push({ server, kind: 'went-offline' });
    } else if (connection === 'online' && alerted && signalledSince(server, alerted)) {
      transitions.push({ server, kind: 'recovered' });
    }
  }
  return transitions;
}

export function formatOfflineMessage(server: ServerRow, channel: AlertChannel): string {
  const lastSignal = server.last_seen_at ?? server.last_heartbeat_at ?? 'ніколи';
  return `⚠️ ${hostLabel(server, channel)} офлайн. Останній сигнал: ${lastSignal}.`;
}

export function formatRecoveryMessage(server: ServerRow, channel: AlertChannel): string {
  return `✅ ${hostLabel(server, channel)} знову онлайн.`;
}

function hostLabel(server: ServerRow, channel: AlertChannel): string {
  const host = channel === 'discord' ? `**${server.hostname}**` : server.hostname;
  return `${host} (${server.institution_code})`;
}

// Мітка епізоду ведеться окремо для кожного каналу й змінюється лише після
// успішної відправки: збій одного месенджера повторить наступний тик, а
// решта не отримає дубля.
async function runChannel(
  repository: OperationsRepository,
  config: AppConfig,
  channel: AlertChannel,
  now: Date,
): Promise<void> {
  const transitions = computeOfflineTransitions(
    repository.listServers(),
    repository.listOfflineAlerts(channel),
    now,
    config,
  );
  for (const { server, kind } of transitions) {
    try {
      if (kind === 'went-offline') {
        await sendAlert(channel, config.alertTargets, formatOfflineMessage(server, channel));
        repository.markOfflineAlerted(channel, server.id, now.toISOString());
      } else {
        await sendAlert(channel, config.alertTargets, formatRecoveryMessage(server, channel));
        repository.clearOfflineAlert(channel, server.id);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`offlineMonitor: alert for server ${server.id} not delivered`, err);
    }
  }
}

export async function runOfflineCheck(repository: OperationsRepository, config: AppConfig, now: Date): Promise<void> {
  const settings = repository.listAlertChannelSettings();
  const active: AlertChannel[] = [];
  for (const channel of ALERT_CHANNELS) {
    if (config.alertTargets[channel] !== undefined && settings.get(channel)?.enabled !== false) {
      active.push(channel);
    } else {
      // Інакше після ввімкнення канал отримав би «знову онлайн» про
      // епізод, що давно минув.
      repository.clearOfflineAlerts(channel);
    }
  }
  // Канали паралельно: повільний месенджер не затримує інші.
  await Promise.all(active.map((channel) => runChannel(repository, config, channel, now)));
}

export function scheduleOfflineMonitor(repository: OperationsRepository, config: AppConfig): NodeJS.Timeout {
  if (configuredChannels(config.alertTargets).length === 0) {
    // eslint-disable-next-line no-console
    console.warn('No messenger configured — offline alerting is disabled (see .env.example).');
  }
  const intervalMs = config.offlineCheckIntervalMinutes * 60_000;
  // D6 (Wave 2 hardening): re-entrancy guard. runOfflineCheck is async and
  // now does per-server network calls (messengers, with their own
  // timeout/retry — see alertChannels.ts) that can outlast a single
  // tick's interval on a large fleet or a slow/rate-limited webhook. A
  // module-level in-flight flag (scoped to this scheduleOfflineMonitor
  // call, so each call — e.g. one per test — gets its own) means a tick
  // that fires while the previous run's promise is still pending is
  // skipped and logged rather than started concurrently, which would risk
  // double-sending alerts or racing on the same offline_alerts dedup
  // marker.
  let checkInFlight = false;
  const run = (): void => {
    if (checkInFlight) {
      // eslint-disable-next-line no-console
      console.warn('offlineMonitor: previous check still running, skipping this tick');
      return;
    }
    checkInFlight = true;
    runOfflineCheck(repository, config, new Date())
      .catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.error('offlineMonitor: check run failed', err);
      })
      .finally(() => {
        checkInFlight = false;
      });
  };
  run();
  return setInterval(run, intervalMs);
}

import { statfsSync } from 'node:fs';
import path from 'node:path';
import { configuredChannels, type AlertChannel } from './alertChannels.js';
import type { AppConfig } from './config.js';
import type { MonitorState } from './monitorState.js';
import type { OperationsRepository } from './repository.js';

export const LOW_DISK_BYTES = 2 * 1024 ** 3;
// Вище за поріг попередження: інакше коливання біля нього давали б попередження
// щоразу.
export const ENOUGH_DISK_BYTES = 2.5 * 1024 ** 3;
const CHECK_INTERVAL_MS = 10 * 60_000;
const REPEAT_MS = 24 * 60 * 60_000;

export function freeDiskBytes(dbPath: string): number {
  const { bavail, bsize } = statfsSync(path.dirname(dbPath));
  return bavail * bsize;
}

// Повний диск зупиняє прийом від усіх закладів, тож попереджає заздалегідь: раз
// на добу в кожен увімкнений канал тривог, доки місця мало.
export function createDiskSpaceCheck(
  repository: OperationsRepository,
  config: Pick<AppConfig, 'alertTargets' | 'dbPath'>,
  monitor: MonitorState,
  freeBytes: () => number = () => freeDiskBytes(config.dbPath),
): () => Promise<void> {
  const alertedAt = new Map<AlertChannel, number>();
  return async () => {
    const free = freeBytes();
    if (free >= ENOUGH_DISK_BYTES) {
      alertedAt.clear();
    }
    if (free >= LOW_DISK_BYTES) {
      return;
    }
    const text = [
      `🚨 Сервер BRAVO: мало місця на диску, вільно ${(free / 1024 ** 3).toFixed(1)} ГБ`,
      'Потрібна дія: звільнити місце. На повному диску дані від закладів не приймаються.',
    ].join('\n');
    const due = configuredChannels(config.alertTargets).filter(
      (channel) =>
        repository.isAlertChannelEnabled(channel) && Date.now() - (alertedAt.get(channel) ?? -Infinity) >= REPEAT_MS,
    );
    await Promise.all(
      due.map(async (channel) => {
        try {
          await monitor.deliver(channel, config.alertTargets, text);
          alertedAt.set(channel, Date.now());
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error('diskSpace: alert not delivered', err);
        }
      }),
    );
  };
}

export function scheduleDiskSpaceCheck(
  repository: OperationsRepository,
  config: Pick<AppConfig, 'alertTargets' | 'dbPath'>,
  monitor: MonitorState,
): NodeJS.Timeout {
  const check = createDiskSpaceCheck(repository, config, monitor);
  const run = (): void => {
    check().catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error('diskSpace: check failed', err);
    });
  };
  run();
  return setInterval(run, CHECK_INTERVAL_MS);
}

import { statfsSync } from 'node:fs';
import path from 'node:path';
import { configuredChannels, type Destination } from './alertChannels.js';
import { allTargets, groupRecipients, intoLanes, type MessengerConfig } from './alertGroups.js';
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
// на добу в кожен увімкнений канал тривог, доки місця мало. З груп — лише тим, хто
// отримує все про всі сервери.
export function createDiskSpaceCheck(
  repository: OperationsRepository,
  config: MessengerConfig & Pick<AppConfig, 'dbPath'>,
  monitor: MonitorState,
  freeBytes: () => number = () => freeDiskBytes(config.dbPath),
): () => Promise<void> {
  const alertedAt = new Map<Destination, number>();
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
    const targets = allTargets(repository, config);
    const shared = configuredChannels(config.alertTargets).filter((channel) => repository.isAlertChannelEnabled(channel));
    const groups = repository
      .listAlertGroups()
      .filter(({ tagIds, connection, level }) => tagIds === null && connection && level === 'all');
    const due = [...shared, ...groupRecipients(groups, shared, targets)].filter(
      (channel) => Date.now() - (alertedAt.get(channel) ?? -Infinity) >= REPEAT_MS,
    );
    await Promise.all(
      [...intoLanes(due, targets).values()].map(async (lane) => {
        for (const channel of lane) {
          try {
            await monitor.deliver(channel, targets, text);
            alertedAt.set(channel, Date.now());
          } catch (err) {
            // eslint-disable-next-line no-console
            console.error('diskSpace: alert not delivered', err);
          }
        }
      }),
    );
  };
}

export function scheduleDiskSpaceCheck(
  repository: OperationsRepository,
  config: MessengerConfig & Pick<AppConfig, 'dbPath'>,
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

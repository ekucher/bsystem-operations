import { allTargets, targetNames, type MessengerConfig } from './alertGroups.js';
import type { AppConfig } from './config.js';
import { addDays, latestNight } from './kyivTime.js';
import type { NightStore, NightWriter } from './nightStore.js';
import { NIGHTS_LIMIT } from './schemas.js';
import type { NotificationStore } from './notificationStore.js';
import type { OperationsRepository } from './repository.js';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Добові підсумки переживають події, з яких їх складено.
export function scheduleNightCleanup(nights: NightStore, writer: NightWriter): NodeJS.Timeout {
  let minute = 0;
  const run = (): void => {
    // Щохвилини — чергова частина ночей, підсумок яких не вдався; щогодини —
    // повтор тих, де не вдався і перерахунок, та прибирання.
    const hourly = minute % 60 === 0;
    minute += 1;
    try {
      const recounted = writer.recount(new Date().toISOString(), { retryFailed: hourly });
      if (recounted > 0) {
        // eslint-disable-next-line no-console
        console.log(`nights: recounted ${recounted} night(s)`);
      }
      if (!hourly) {
        return;
      }
      const deleted = nights.deleteOlderThan(addDays(latestNight(new Date()), 1 - NIGHTS_LIMIT));
      if (deleted > 0) {
        // eslint-disable-next-line no-console
        console.log(`retention: deleted ${deleted} night summary row(s) older than ${NIGHTS_LIMIT}d`);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('retention: night cleanup tick failed', err);
    }
  };
  run();
  return setInterval(run, 60_000);
}

// Grilling Q15: keep 90 days of event history. Runs once at startup (so a
// long-stopped process doesn't accumulate a backlog silently) and then
// daily — event volume here is small enough that a heavier cron-style
// scheduler would be pure overhead.
// D10 (Wave 2 hardening): the callback body is wrapped in try/catch so a
// single bad tick (e.g. a transient DB error) logs and lets the NEXT tick
// still fire on schedule, rather than throwing inside the setInterval
// callback — an uncaught exception there does not automatically restart
// the interval, so it would otherwise silently kill this housekeeping
// forever (or, depending on how it's wired, take down the whole process)
// without the API's core request handling ever being affected.
export function scheduleRetentionCleanup(repository: OperationsRepository, retentionDays: number): NodeJS.Timeout {
  const run = (): void => {
    try {
      const cutoffIso = new Date(Date.now() - retentionDays * ONE_DAY_MS).toISOString();
      const deleted = repository.deleteEventsOlderThan(cutoffIso);
      if (deleted > 0) {
        // eslint-disable-next-line no-console
        console.log(`retention: deleted ${deleted} event(s) older than ${retentionDays}d`);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('retention: cleanup tick failed', err);
    }
  };
  run();
  return setInterval(run, ONE_DAY_MS);
}

// Повідомлення закладів: тексти довше не потрібні, а повтор того самого
// notificationId через стільки днів уже неможливий.
export function scheduleNotificationCleanup(
  store: NotificationStore,
  config: MessengerConfig & Pick<AppConfig, 'notificationRetentionDays'>,
  // Звідки брати групи колег.
  repository?: OperationsRepository,
): NodeJS.Timeout {
  const run = (): void => {
    try {
      const now = new Date();
      const targets = repository ? allTargets(repository, config) : config.alertTargets;
      store.skipAbandoned(targetNames(targets), now);
      const deleted = store.deleteOlderThan(new Date(now.getTime() - config.notificationRetentionDays * ONE_DAY_MS).toISOString());
      if (deleted > 0) {
        // eslint-disable-next-line no-console
        console.log(`retention: deleted ${deleted} notification(s) older than ${config.notificationRetentionDays}d`);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('retention: notification cleanup tick failed', err);
    }
  };
  run();
  return setInterval(run, ONE_DAY_MS);
}

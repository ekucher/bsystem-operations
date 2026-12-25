import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDiskSpaceCheck, ENOUGH_DISK_BYTES, freeDiskBytes, LOW_DISK_BYTES } from './diskSpace.js';
import { buildTestApp, createTestUser } from './testUtils.js';

const HOUR = 3_600_000;
const fetchMock = vi.fn(async (_url: string, _init: { body: string }) => new Response(null, { status: 204 }));
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('мало місця: одне попередження на добу в увімкнені канали тривог, після збою — повтор', async () => {
  const { repository, config, monitor } = buildTestApp({
    alertTargets: {
      discord: { url: 'https://discord.test/hook' },
      slack: { url: 'https://slack.test/hook' },
      'discord-general': { url: 'https://general.test/hook' },
    },
  });
  const admin = await createTestUser(repository, 'admin', 'test-password');
  repository.setAlertChannelEnabled('slack', false, admin.id, new Date().toISOString());
  let free = LOW_DISK_BYTES;
  const check = createDiskSpaceCheck(repository, config, monitor, () => free);
  await check();
  expect(fetchMock).not.toHaveBeenCalled();
  free = LOW_DISK_BYTES / 2;
  fetchMock.mockImplementationOnce(async () => new Response(null, { status: 500 }));
  await check();
  await check();
  await check();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('https://discord.test/hook'));
  expect(fetchMock.mock.calls[1][1].body).toContain('вільно 1.0 ГБ');
  vi.advanceTimersByTime(25 * HOUR);
  await check();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  // Коливання біля межі не дають нового попередження.
  for (free of [LOW_DISK_BYTES, LOW_DISK_BYTES - 1, ENOUGH_DISK_BYTES - 1, LOW_DISK_BYTES - 1]) {
    await check();
  }
  expect(fetchMock).toHaveBeenCalledTimes(3);
  free = ENOUGH_DISK_BYTES;
  await check();
  free = 0;
  await check();
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it('читає справжнє вільне місце', () => {
  expect(freeDiskBytes('./x.sqlite3')).toBeGreaterThan(0);
});

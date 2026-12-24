import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OverviewPage from './OverviewPage';

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function overview(reportedHoursAgo: number): Response {
  return new Response(
    JSON.stringify({
      servers: [
        {
          id: 'a', institution_code: '00000000', product_type: 'LIMS', hostname: 'SRV-01', status: 'approved',
          bravo_version: '5.3.0', created_at: ago(1), approved_at: ago(1), last_seen_at: ago(0), last_heartbeat_at: null,
          last_backup_ok_at: ago(1), key_issue_until: null, isOnline: true, backupOverdue: false, latestByCategory: {},
          services: { items: [{ name: 'BRAVO', status: 'running' }], reportedAt: ago(reportedHoursAgo) },
        },
      ],
      heartbeatExpectedIntervalMinutes: 60, heartbeatMissedThreshold: 2, backupOverdueHours: 30,
    }),
  );
}

// Відповідає лише тим, що запит скасували.
function hang(_input: unknown, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
}

const noop = () => {};
const view = () => (
  <OverviewPage user={{ username: 'v', role: 'viewer' }} onOpenServer={noop} onHeartbeatConfig={noop} />
);
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('OverviewPage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('запит без відповіді обривається через 20 с з видимим попередженням', async () => {
    vi.stubGlobal('fetch', vi.fn(hang));
    render(view());
    await tick(19_999);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await tick(1);
    expect(screen.getByRole('alert')).toHaveTextContent('не відповів за 20 секунд');
    expect(screen.getByRole('alert')).toHaveTextContent('ще жодного разу не отримано');
  });

  it('після невдалого опитування показує час останнього успішного, після вдалого — прибирає', async () => {
    let answer: () => Promise<Response> = async () => overview(1);
    vi.stubGlobal('fetch', vi.fn(() => answer()));
    render(view());
    await tick(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    answer = async () => new Response('bad gateway', { status: 502 });
    await tick(30_000);
    expect(screen.getByRole('alert')).toHaveTextContent('HTTP 502');
    expect(screen.getByRole('alert')).toHaveTextContent(/Останнє успішне оновлення: \d/);
    expect(screen.getByText('SRV-01')).toBeInTheDocument();

    answer = async () => overview(1);
    await tick(30_000);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('застарілий знімок служб позначений, свіжий — ні', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => overview(25)));
    render(view());
    await tick(0);
    expect(screen.queryByText(/дані від/)).not.toBeInTheDocument();
    cleanup();

    vi.stubGlobal('fetch', vi.fn(async () => overview(27)));
    render(view());
    await tick(0);
    expect(screen.getByText(/дані від/)).toBeInTheDocument();
  });
});

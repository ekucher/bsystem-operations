// Вигадані відповіді API 1.1 для тестів.
import type { FleetNights, MonitorServer, Overview, ServerCard, StageKey } from './types';

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

export function server(patch: Partial<MonitorServer> = {}): MonitorServer {
  return {
    id: '11111111-1111-4111-8111-111111111111', institution_code: '90000001', institution_name: 'Лабораторія «Тест»', product_type: 'LIMS', hostname: 'DEMO-SRV-01',
    status: 'approved', bravo_version: '5.3.0', created_at: ago(900), approved_at: ago(900), last_seen_at: ago(0), last_heartbeat_at: ago(0),
    last_backup_ok_at: ago(5), key_issue_until: null, connection: 'online', server_profile: null, isOnline: true, backupOverdue: false, services: null,
    latestByCategory: {}, attention: [], group: 'ok', since: null, acknowledgement: null,
    copies: { localOkAt: ago(5), fresh: true, sftp: { state: 'ok', at: ago(5) }, smb: { state: 'off', at: null }, localOnly: false, parts: null },
    failedNightsInRow: 0, contact: null, tags: [],
    ...patch,
  };
}

export function overview(servers: MonitorServer[], patch: Partial<Overview['summary']> = {}): Overview {
  const approved = servers.filter((s) => s.status === 'approved');
  const group = (g: string) => servers.filter((s) => s.group === g).length;
  return {
    servers,
    summary: {
      total: approved.length, fresh: approved.filter((s) => s.copies.fresh).length,
      groups: { action: group('action'), review: group('review'), ok: group('ok'), revoked: group('revoked') },
      since: { new: 0, ongoing: 0, resolved: 0 }, inWork: 0, pending: 0, silent: null, commonCauses: [], lastSignalAt: ago(0),
      versions: [{ version: '5.3.0', servers: approved.length, notFresh: 0 }],
      ...patch,
    },
    tags: [...new Map(servers.flatMap((s) => s.tags).map((t) => [t.id, { ...t, institutions: 1 }])).values()],
    heartbeatExpectedIntervalMinutes: 60, heartbeatMissedThreshold: 2, backupOverdueHours: 30,
  };
}

export function fleetNights(ids: string[], cells = 'O'): FleetNights {
  const columns = [...cells].map((_, i) => {
    const night = `2026-12-${String(26 - cells.length + i).padStart(2, '0')}`;
    return { from: night, to: night, total: ids.length, counts: { full: ids.length, local: 0, partial: 0, failed: 0, nodata: 0, wait: 0 } };
  });
  const stage = { total: ids.length, counts: { ok: ids.length, warning: 0, error: 0, none: 0, off: 0 }, servers: { ok: ids, warning: [], error: [], none: [], off: [] } };
  const stages = Object.fromEntries((['backup', 'offsite', 'maintenance', 'health'] as StageKey[]).map((k) => [k, stage])) as unknown as FleetNights['stages'];
  return {
    from: columns[0].from, to: '2026-12-25', latest: '2026-12-25', granularity: 'night', detailsFrom: '2026-09-27', stages, columns,
    servers: ids.map((id) => ({ serverId: id, cells, results: { backup: 'ok', offsite: 'ok', maintenance: 'ok', health: 'ok' } })),
  };
}

export function card(s: MonitorServer, patch: Partial<ServerCard> = {}): ServerCard {
  return {
    server: s,
    lastBackup: {
      outcome: 'ok', startedAt: ago(6), finishedAt: ago(5), durationMs: 3_600_000, generationId: '20261225_230000', published: 3, enabled: 3,
      sftp: 'ok', smb: 'off', reasons: [], stages: [{ name: 'Архівація MODEL', status: 'ok', details: null, durationMs: 60_000 }],
    },
    lastAttempt: null, lastMaintenance: null, lastMaintenanceOk: null, latestNight: '2026-12-25', backupOverdueHours: 30,
    nights: [{
      night: '2026-12-25', state: 'ok', startedAt: ago(6), finishedAt: ago(5), durationMs: 3_600_000, generationId: '20261225_230000',
      published: 3, enabled: 3, attempts: 1, reason: null, sftp: 'ok', smb: 'off', maintenance: null, health: null,
    }],
    ...patch,
  };
}

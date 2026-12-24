import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, approveServer, listServers, SERVERS_TIMEOUT_MS } from '../api';
import { IconCritical, IconPending, IconRack, IconRefresh, IconSkipped, IconSuccess, IconWarning, TierIcon } from '../icons';
import ServicePills from './ServicePills';
import { attentionReasons, compareByAttention, needsAttention, staleAfterHours } from '../problems';
import { formatShortTime, formatTimestamp } from '../time';
import {
  CATEGORY_LABELS,
  NEVER_HEARTBEAT_LABEL,
  OFF_HOURS_LABEL,
  onlineLabel,
  pillClassForTier,
  serverStatusLabel,
  severityLabel,
  severityTier,
} from '../labels';
import { computeStaleLevel, type HeartbeatConfig } from '../staleness';
import type { AuthUser, ServerSummary, Severity } from '../types';

interface OverviewPageProps {
  user: AuthUser;
  onOpenServer: (serverId: string) => void;
  onHeartbeatConfig: (config: HeartbeatConfig) => void;
}

type SortKey = 'attention' | 'hostname' | 'institution_code' | 'product_type' | 'status' | 'last_seen_at';
type StatusFilter = 'all' | 'attention' | 'pending' | 'approved' | 'revoked';
type CategoryFilter = 'all' | Severity | 'none';

const POLL_INTERVAL_MS = 30_000;

function pollFailureText(err: unknown): string {
  if ((err as { name?: unknown } | null)?.name === 'AbortError') {
    return `сервер dashboard не відповів за ${SERVERS_TIMEOUT_MS / 1000} секунд`;
  }
  return err instanceof ApiError
    ? `сервер dashboard відповів помилкою (HTTP ${err.status})`
    : "немає з'єднання із сервером dashboard";
}

function matchesCategoryFilter(entrySeverity: Severity | undefined, filter: CategoryFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'none') {
    return !entrySeverity;
  }
  return entrySeverity === filter;
}

export default function OverviewPage({ user, onOpenServer, onHeartbeatConfig }: OverviewPageProps) {
  const [servers, setServers] = useState<ServerSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('attention');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [productFilter, setProductFilter] = useState<'all' | 'LIMS' | 'VETOFFICE'>('all');
  const [profileFilter, setProfileFilter] = useState<'all' | 'always-on' | 'working-hours'>('all');
  const [backupFilter, setBackupFilter] = useState<CategoryFilter>('all');
  const [maintenanceFilter, setMaintenanceFilter] = useState<CategoryFilter>('all');
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [heartbeatConfig, setHeartbeatConfigState] = useState<HeartbeatConfig | null>(null);
  const [backupOverdueHours, setBackupOverdueHours] = useState<number | null>(null);

  const refresh = useCallback(() => {
    listServers()
      .then((res) => {
        setServers(res.servers);
        setError(null);
        setPollError(null);
        setUpdatedAt(new Date().toISOString());
        const config: HeartbeatConfig = {
          expectedMinutes: res.heartbeatExpectedIntervalMinutes,
          missedThreshold: res.heartbeatMissedThreshold,
        };
        setHeartbeatConfigState(config);
        setBackupOverdueHours(res.backupOverdueHours);
        onHeartbeatConfig(config);
      })
      .catch((err: unknown) => {
        setPollError(pollFailureText(err));
      });
  }, [onHeartbeatConfig]);

  useEffect(() => {
    refresh();
    const interval = window.setInterval(refresh, POLL_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [refresh]);

  const filtered = useMemo(() => {
    if (!servers) {
      return [];
    }
    return servers
      .filter((s) => 
        statusFilter === 'all' || (statusFilter === 'attention' ? needsAttention(s) : s.status === statusFilter),
      )
      .filter((s) => productFilter === 'all' || s.product_type === productFilter)
      .filter((s) => profileFilter === 'all' || (s.server_profile ?? 'always-on') === profileFilter)
      .filter((s) => matchesCategoryFilter(s.latestByCategory.backup?.severity, backupFilter))
      .filter((s) => matchesCategoryFilter(s.latestByCategory.maintenance?.severity, maintenanceFilter))
      .slice()
      .sort((a, b) => {
        if (sortKey === 'attention') {
          return compareByAttention(a, b);
        }
        if (sortKey === 'last_seen_at') {
          // Найдовше мовчазні — першими.
          return (a.last_seen_at ?? '').localeCompare(b.last_seen_at ?? '');
        }
        const av = a[sortKey] ?? '';
        const bv = b[sortKey] ?? '';
        return String(av).localeCompare(String(bv), 'uk');
      });
  }, [servers, sortKey, statusFilter, productFilter, profileFilter, backupFilter, maintenanceFilter]);

  const counters = useMemo(() => {
    if (!servers) {
      return { total: 0, attention: 0, offline: 0, overdue: 0, pending: 0 };
    }
    return {
      total: servers.length,
      attention: servers.filter(needsAttention).length,
      offline: servers.filter((s) => s.status === 'approved' && !s.isOnline && s.connection !== 'off-hours').length,
      overdue: servers.filter((s) => s.backupOverdue).length,
      pending: servers.filter((s) => s.status === 'pending').length,
    };
  }, [servers]);

  const handleApprove = (serverId: string): void => {
    setApprovingId(serverId);
    approveServer(serverId)
      .then(refresh)
      .catch((err: unknown) => {
        setError(err instanceof ApiError ? err.message : 'Не вдалося підтвердити сервер.');
      })
      .finally(() => setApprovingId(null));
  };

  return (
    <section className="overview-page">
      <div className="page-head">
        <div>
          <h1>Огляд</h1>
          <p className="meta">{servers ? `Серверів: ${servers.length}` : 'Завантаження...'} · оновлюється кожні 30 секунд
            {backupOverdueHours !== null && ` · бекап вважається простроченим через ${backupOverdueHours} год`}</p>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-icon critical">
            <IconCritical />
          </span>
          <div>
            <div className="stat-value">{counters.attention}</div>
            <div className="stat-label">потребують уваги</div>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-icon offline">
            <IconSkipped />
          </span>
          <div>
            <div className="stat-value">{counters.offline}</div>
            <div className="stat-label">немає зв'язку</div>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-icon critical">
            <IconWarning />
          </span>
          <div>
            <div className="stat-value">{counters.overdue}</div>
            <div className="stat-label">прострочений бекап</div>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-icon pending">
            <IconPending />
          </span>
          <div>
            <div className="stat-value">{counters.pending}</div>
            <div className="stat-label">очікують підтвердження</div>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-icon neutral">
            <IconRack />
          </span>
          <div>
            <div className="stat-value">{counters.total}</div>
            <div className="stat-label">усього</div>
          </div>
        </div>
      </div>

      <div className="toolbar">
        <div className="field-inline">
          <label htmlFor="sort-select">Сортування</label>
          <select id="sort-select" value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
            <option value="attention">спершу проблемні</option>
            <option value="hostname">Хост</option>
            <option value="institution_code">Установа</option>
            <option value="product_type">Продукт</option>
            <option value="status">Статус</option>
            <option value="last_seen_at">Останній сигнал</option>
          </select>
        </div>
        <div className="field-inline">
          <label htmlFor="status-select">Статус</label>
          <select id="status-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}>
            <option value="all">усі</option>
            <option value="attention">потребують уваги</option>
            <option value="pending">очікують</option>
            <option value="approved">підтверджені</option>
            <option value="revoked">відкликані</option>
          </select>
        </div>
        <div className="field-inline">
          <label htmlFor="product-select">Продукт</label>
          <select
            id="product-select"
            value={productFilter}
            onChange={(e) => setProductFilter(e.target.value as 'all' | 'LIMS' | 'VETOFFICE')}
          >
            <option value="all">усі</option>
            <option value="LIMS">LIMS</option>
            <option value="VETOFFICE">VetOffice</option>
          </select>
        </div>
        <div className="field-inline">
          <label htmlFor="profile-select">Режим</label>
          <select
            id="profile-select"
            value={profileFilter}
            onChange={(e) => setProfileFilter(e.target.value as typeof profileFilter)}
          >
            <option value="all">усі</option>
            <option value="always-on">цілодобові</option>
            <option value="working-hours">робочого часу</option>
          </select>
        </div>
        <div className="field-inline">
          <label htmlFor="backup-select">{CATEGORY_LABELS.backup}</label>
          <select id="backup-select" value={backupFilter} onChange={(e) => setBackupFilter(e.target.value as CategoryFilter)}>
            <option value="all">усі</option>
            <option value="SUCCESS">успішно</option>
            <option value="WARNING">попередження</option>
            <option value="ERROR">помилка</option>
            <option value="CRITICAL">критично</option>
            <option value="none">немає даних</option>
          </select>
        </div>
        <div className="field-inline">
          <label htmlFor="maintenance-select">{CATEGORY_LABELS.maintenance}</label>
          <select
            id="maintenance-select"
            value={maintenanceFilter}
            onChange={(e) => setMaintenanceFilter(e.target.value as CategoryFilter)}
          >
            <option value="all">усі</option>
            <option value="SUCCESS">успішно</option>
            <option value="WARNING">попередження</option>
            <option value="ERROR">помилка</option>
            <option value="CRITICAL">критично</option>
            <option value="none">немає даних</option>
          </select>
        </div>
        <button type="button" className="btn" onClick={refresh}>
          <IconRefresh />
          Оновити зараз
        </button>
      </div>

      {pollError && (
        <p role="alert" className="form-error">
          Не вдалося оновити список: {pollError}.{' '}
          {updatedAt
            ? `Дані на екрані можуть бути застарілими. Останнє успішне оновлення: ${formatTimestamp(updatedAt)}.`
            : 'Список ще жодного разу не отримано.'}
        </p>
      )}

      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}

      <div className="table-card">
        <div className="table-wrap">
          <table className="servers-table">
            <thead>
              <tr>
                <th>Сервер</th>
                <th>Що не так</th>
                <th>{CATEGORY_LABELS.backup}</th>
                <th>{CATEGORY_LABELS.maintenance}</th>
                <th>{CATEGORY_LABELS.health}</th>
                <th>Служби</th>
                <th>Toolkit</th>
                <th>Останній сигнал</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((server) => {
                const staleLevel =
                  server.status === 'approved'
                    ? computeStaleLevel(server.last_seen_at, server.isOnline || server.connection === 'off-hours', heartbeatConfig)
                    : 'ok';
                const reasons = attentionReasons(server);
                return (
                  <tr key={server.id}>
                    <td>
                      <button type="button" className="host-link" onClick={() => onOpenServer(server.id)}>
                        {server.hostname}
                      </button>
                      <div className="institution">
                        {server.institution_code} · {server.product_type}
                      </div>
                    </td>
                    <td className="cell-reasons">
                      {reasons.length > 0 ? (
                        <ul className="reason-list">
                          {reasons.map((reason) => (
                            <li key={reason.text} className={`reason-${reason.level}`}>
                              {reason.level === 'critical' ? <IconCritical /> : <IconWarning />}
                              <span>{reason.text}</span>
                            </li>
                          ))}
                        </ul>
                      ) : server.status === 'approved' && server.connection === 'off-hours' ? (
                        <span className="muted">{OFF_HOURS_LABEL}</span>
                      ) : server.status === 'approved' ? (
                        <span className="reason-ok">
                          <IconSuccess />
                          зауважень немає
                        </span>
                      ) : (
                        <span className="muted">{serverStatusLabel(server.status)}</span>
                      )}
                      {server.status === 'pending' && user.role === 'admin' && (
                        <button
                          type="button"
                          className="btn"
                          disabled={approvingId === server.id}
                          onClick={() => handleApprove(server.id)}
                        >
                          {approvingId === server.id ? 'Підтвердження...' : 'Підтвердити'}
                        </button>
                      )}
                    </td>
                    {(['backup', 'maintenance', 'health'] as const).map((category) => {
                      const entry = server.latestByCategory[category];
                      const tier = severityTier(entry?.severity);
                      return (
                        <td key={category}>
                          {entry ? (
                            <>
                              <span className={`pill pill-${pillClassForTier(tier)}`}>
                                <TierIcon tier={tier} />
                                {severityLabel(entry.severity)}
                              </span>
                              <div className="cell-time" title={formatTimestamp(entry.occurredAt)}>
                                {formatShortTime(entry.occurredAt)}
                              </div>
                            </>
                          ) : (
                            <span className="pill pill-neutral">—</span>
                          )}
                        </td>
                      );
                    })}
                    <td>
                      <ServicePills services={server.services} staleAfterHours={staleAfterHours(server)} />
                    </td>
                    <td className="cell-meta">{server.bravo_version ?? <span className="muted">невідома</span>}</td>
                    <td className="cell-meta">
                      {staleLevel === 'ok' ? (
                        server.last_seen_at && (
                          <span title={formatTimestamp(server.last_seen_at)}>{formatShortTime(server.last_seen_at)}</span>
                        )
                      ) : staleLevel === 'never' ? (
                        <span className="stale-never" title="Сервер підтверджено, але жодного запиту від нього ще не надходило">
                          <IconWarning />
                          {NEVER_HEARTBEAT_LABEL}
                        </span>
                      ) : (
                        <span
                          className={staleLevel === 'critical' ? 'stale-critical' : 'stale-warn'}
                          title="Сервер не виходить на зв'язок довше очікуваного інтервалу"
                        >
                          {staleLevel === 'critical' ? <IconCritical /> : <IconWarning />}
                          {server.last_seen_at && formatShortTime(server.last_seen_at)}
                          <span className="visually-hidden"> ({onlineLabel(false)})</span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {servers && filtered.length === 0 && (
                <tr>
                  <td colSpan={8}>Немає серверів, що відповідають фільтру.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {!servers && !pollError && <p className="muted">Завантаження...</p>}
    </section>
  );
}


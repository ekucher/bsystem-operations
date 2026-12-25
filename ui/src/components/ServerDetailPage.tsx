import { useCallback, useEffect, useState } from 'react';
import { ApiError, getServer } from '../api';
import { IconChevronLeft, IconChevronRight, IconCritical, IconWarning, TierIcon } from '../icons';
import {
  CATEGORY_LABELS,
  eventLabel,
  componentLabel,
  detailLabel,
  formatDetailValue,
  formatDuration,
  humanMessage,
  humanTerms,
  NEVER_HEARTBEAT_LABEL,
  OFF_HOURS_LABEL,
  onlineLabel,
  onlineTier,
  pillClassForTier,
  serverProfileLabel,
  serverStatusLabel,
  serverStatusPillClass,
  serverStatusTier,
  severityLabel,
  severityTier,
  serviceStateLabel,
  serviceStateTier,
  SUMMARIZED_DETAILS,
  stageStatusLabel,
  stageTier,
} from '../labels';
import { attentionReasons, describeProblems } from '../problems';
import { computeStaleLevel, type HeartbeatConfig } from '../staleness';
import { formatTimestamp } from '../time';
import { isEventStage } from '../types';
import type { AuthUser, EventPayload, ServerDetail } from '../types';
import ServerActions from './ServerActions';

interface ServerDetailPageProps {
  user: AuthUser;
  serverId: string;
  onBack: () => void;
  heartbeatConfig: HeartbeatConfig | null;
}

const POLL_INTERVAL_MS = 30_000;

// Подія невідомої категорії зберігається як є, тож поля, які показує
// сторінка, можуть мати будь-який тип: беруться лише придатні.
function parsePayload(raw: string): EventPayload {
  const unreadable = { message: '(не вдалося розпарсити подію)' };
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof EventPayload, unknown>> | null;
    if (typeof value !== 'object' || value === null) {
      return unreadable;
    }
    const { message, component, details } = value;
    return {
      message: typeof message === 'string' ? message : unreadable.message,
      component: typeof component === 'string' ? component : undefined,
      details:
        typeof details === 'object' && details !== null && !Array.isArray(details)
          ? (details as Record<string, unknown>)
          : undefined,
    };
  } catch {
    return unreadable;
  }
}

// Текст проблем видно одразу, без розгортання події; дублікат самого
// повідомлення не показується.
function ProblemList({ problems, message }: { problems: string[]; message: string }) {
  const shown = problems.filter((problem) => problem !== message);
  if (shown.length === 0) {
    return null;
  }
  return (
    <ul className="event-problems">
      {shown.map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

export default function ServerDetailPage({ user, serverId, onBack, heartbeatConfig }: ServerDetailPageProps) {
  const [detail, setDetail] = useState<ServerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    getServer(serverId)
      .then((res) => {
        setDetail(res);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(err instanceof ApiError ? err.message : 'Не вдалося завантажити сервер.');
      });
  }, [serverId]);

  useEffect(() => {
    setDetail(null);
    refresh();
    const interval = window.setInterval(refresh, POLL_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [refresh]);

  if (error) {
    return (
      <section className="server-detail-page">
        <button type="button" className="back-link" onClick={onBack}>
          <IconChevronLeft />
          Назад до списку
        </button>
        <p role="alert" className="form-error">
          {error}
        </p>
      </section>
    );
  }

  if (!detail) {
    return (
      <section className="server-detail-page">
        <button type="button" className="back-link" onClick={onBack}>
          <IconChevronLeft />
          Назад до списку
        </button>
        <p className="muted">Завантаження...</p>
      </section>
    );
  }

  const { server, latestByCategory, events } = detail;
  const latestServices = server.services?.items ?? [];
  const reasons = attentionReasons(server);
  const offHours = server.connection === 'off-hours';
  const staleLevel =
    server.status === 'approved' ? computeStaleLevel(server.last_seen_at, server.isOnline || offHours, heartbeatConfig) : 'ok';
  const statusTier = serverStatusTier(server.status);

  return (
    <section className="server-detail-page">
      <button type="button" className="back-link" onClick={onBack}>
        <IconChevronLeft />
        Назад до списку
      </button>

      <div className="page-head">
        <div>
          <h1>
            {server.hostname} <span style={{ color: 'var(--text-faint)', fontWeight: 500 }}>({server.institution_code})</span>
          </h1>
          <p className="meta">
            Продукт: <strong>{server.product_type}</strong> · Режим: <strong>{serverProfileLabel(server.server_profile)}</strong> ·
            <span className={`pill pill-${serverStatusPillClass(server.status)}`}>
              <TierIcon tier={statusTier} />
              {serverStatusLabel(server.status)}
            </span>
            {server.status === 'approved' && staleLevel !== 'never' && (
              <span className={`pill pill-${server.isOnline ? 'success' : offHours ? 'neutral' : 'offline'}`}>
                <TierIcon tier={onlineTier(server.isOnline)} />
                {offHours ? OFF_HOURS_LABEL : onlineLabel(server.isOnline)}
              </span>
            )}
            · Останній сигнал:{' '}
            {staleLevel === 'ok' ? (
              formatTimestamp(server.last_seen_at)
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
                {formatTimestamp(server.last_seen_at)}
              </span>
            )}
            <span>· BRAVO-Toolkit: <strong>{server.bravo_version ?? 'версія невідома'}</strong></span>
          </p>
        </div>
      </div>

      {user.role === 'admin' && <ServerActions server={server} onChanged={refresh} />}

      {reasons.length > 0 && server.status === 'approved' && (
        <div className="card attention-card">
          <h2 className="status-card-title">Що потребує уваги</h2>
          <ul className="reason-list">
            {reasons.map((reason) => (
              <li key={reason.text} className={`reason-${reason.level}`}>
                {reason.level === 'critical' ? <IconCritical /> : <IconWarning />}
                <span>{reason.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="status-grid">
        {(['backup', 'maintenance', 'health', 'bazaSync'] as const).map((category) => {
          const entry = latestByCategory[category];
          // Синхронізації BAZA може не бути на сервері взагалі — порожня
          // картка лише збивала б із пантелику.
          if (!entry && category === 'bazaSync') {
            return null;
          }
          const tier = entry ? severityTier(entry.severity) : 'pending';
          return (
            <div key={category} className="status-card">
              <h2 className="status-card-title">{CATEGORY_LABELS[category]}</h2>
              {entry ? (
                <>
                  <span className={`pill pill-${pillClassForTier(tier)}`}>
                    <TierIcon tier={tier} />
                    {severityLabel(entry.severity)}
                  </span>
                  <p className="msg">{humanMessage(entry.payload.message)}</p>
                  <p className="ts">{formatTimestamp(entry.occurredAt)}</p>
                </>
              ) : (
                <p className="muted">Ще немає подій.</p>
              )}
              {category === 'backup' && (
                <p className="ts">
                  Остання успішна копія: {server.last_backup_ok_at ? formatTimestamp(server.last_backup_ok_at) : 'ще не було'}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <h2 className="section-title">
        Служби{' '}
        {server.services && <span className="section-note">станом на {formatTimestamp(server.services.reportedAt)}</span>}
      </h2>
      {latestServices.length > 0 ? (
        <div className="card">
          {latestServices.map((service) => {
            const tier = serviceStateTier(service);
            return (
              <div className="service-row" key={service.name}>
                <TierIcon tier={tier} style={{ color: `var(--${pillClassForTier(tier)}-text)` }} />
                <span className="service-name">{service.name}</span>
                <span className={`pill pill-${pillClassForTier(tier)}`}>{serviceStateLabel(service)}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="muted">Статус служб ще не отримано.</p>
      )}

      <h2 className="section-title">Історія подій</h2>
      {events.length > 0 ? (
        <ul className="card event-timeline">
          {events.map((event) => {
            const payload = parsePayload(event.payload);
            const rawStages = payload.details?.stages;
            // Malformed/future-shaped stage entries (non-object elements,
            // missing name/status, unexpected status strings) are skipped
            // rather than cast — see isEventStage. The rest of the event
            // still renders normally.
            const stagesIsArray = Array.isArray(rawStages);
            const stages = stagesIsArray ? (rawStages as unknown[]).filter(isEventStage) : null;
            const hasMalformedStages = stagesIsArray && stages !== null && stages.length < (rawStages as unknown[]).length;
            // If `stages` isn't even array-shaped (e.g. a string), it's left
            // in otherDetails so it still surfaces as raw JSON below rather
            // than being silently dropped.
            const truncated = payload.details?.truncated === true;
            const otherDetails = payload.details
              ? Object.fromEntries(
                  Object.entries(payload.details).filter(
                    ([key]) => !SUMMARIZED_DETAILS.includes(key) &&
                      (key !== 'stages' || !stagesIsArray) &&
                      (key !== 'truncated' || !truncated),
                  ),
                )
              : {};
            const knownEntries = Object.entries(otherDetails).filter(([key]) => detailLabel(key) !== null);
            const unknownEntries = Object.entries(otherDetails).filter(([key]) => detailLabel(key) === null);
            const hasExpandable =
              Boolean(stages?.length) || knownEntries.length > 0 || unknownEntries.length > 0 || hasMalformedStages || truncated;
            const tier = severityTier(event.severity);
            const occurredAt = event.occurred_at ?? event.created_at;
            const problems = event.severity === 'SUCCESS' ? [] : describeProblems(payload);
            const message = humanMessage(payload.message);
            return (
              <li key={event.id} className="event-row">
                {hasExpandable ? (
                  <details>
                    <summary className="event-summary">
                      <span className={`pill pill-${pillClassForTier(tier)}`}>
                        <TierIcon tier={tier} />
                        {severityLabel(event.severity)}
                      </span>
                      <span className="event-time" title={`Отримано: ${formatTimestamp(event.created_at)}`}>
                        {formatTimestamp(occurredAt)}
                      </span>
                      <span className="event-cat">{eventLabel(event)}</span>
                      {payload.component && !['Archive', 'Maintenance', 'Health'].includes(payload.component) ? <span className="event-tag">[{componentLabel(payload.component)}]</span> : null}
                      <span className="event-msg">{message}</span>
                      <ProblemList problems={problems} message={message} />
                      <IconChevronRight className="icon chev" />
                    </summary>
                    <div className="event-body">
                      {stages?.length ? (
                        <div className="stage-list">
                          {stages.map((stage, index) => {
                            const stageTierValue = stageTier(stage.status);
                            return (
                              <div className="stage-row" key={index}>
                                <span className={`pill pill-${pillClassForTier(stageTierValue)}`}>
                                  <TierIcon tier={stageTierValue} />
                                  {stageStatusLabel(stage.status)}
                                </span>
                                <span className="stage-name">{humanTerms(stage.name)}</span>
                                {typeof stage.durationMs === 'number' && (
                                  <span className="stage-duration">{formatDuration(stage.durationMs)}</span>
                                )}
                                {stage.details ? <span className="stage-note">{humanTerms(stage.details)}</span> : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                      {hasMalformedStages && (
                        <p className="muted stage-malformed-note">
                          Частину етапів події не вдалося розпізнати (несподіваний формат) — їх пропущено.
                        </p>
                      )}
                      {truncated && <p className="muted">Подробиці вкорочено.</p>}
                      {knownEntries.length > 0 && (
                        <dl className="kv-grid">
                          {knownEntries.map(([key, value]) => (
                            <div className="kv-pair" key={key}>
                              <dt>{detailLabel(key)}</dt>
                              <dd>{formatDetailValue(key, value)}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                      {unknownEntries.length > 0 && (
                        <>
                          <div className="raw-json-label">Інші поля (невідомі)</div>
                          <pre className="raw-json">{JSON.stringify(Object.fromEntries(unknownEntries), null, 2)}</pre>
                        </>
                      )}
                    </div>
                  </details>
                ) : (
                  <div className="event-summary" style={{ cursor: 'default' }}>
                    <span className={`pill pill-${pillClassForTier(tier)}`}>
                      <TierIcon tier={tier} />
                      {severityLabel(event.severity)}
                    </span>
                    <span className="event-time" title={`Отримано: ${formatTimestamp(event.created_at)}`}>
                        {formatTimestamp(occurredAt)}
                      </span>
                    <span className="event-cat">{eventLabel(event)}</span>
                    {payload.component && !['Archive', 'Maintenance', 'Health'].includes(payload.component) ? <span className="event-tag">[{componentLabel(payload.component)}]</span> : null}
                    <span className="event-msg">{message}</span>
                      <ProblemList problems={problems} message={message} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">Історія подій порожня.</p>
      )}
    </section>
  );
}

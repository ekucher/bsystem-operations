import { acknowledgementState, attentionReasons, criticalKeys, groupOf, type AttentionInput } from './attention.js';
import { CaseStore } from './cases.js';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { describeProblems } from './eventText.js';
import { firstExpectedNight, fleetNights, nightsOf, resolvePeriod, type Period } from './fleetNights.js';
import { InstitutionStore } from './institutions.js';
import { addDays, isNightAwaited, latestNight } from './kyivTime.js';
import type {
  AcknowledgementView,
  AttentionReason,
  CommonCause,
  ContactView,
  CopiesView,
  CopyState,
  EventPageView,
  FleetNightsView,
  FleetSummary,
  Group,
  NightCell,
  RecoveryView,
  Since,
  TagView,
} from './monitorViews.js';
import { NightStore, type BackupNightRow, type CopyTotals } from './nightStore.js';
import { isCompleteCopy, isFailedCopy, summarizeBackup } from './nightSummary.js';
import { toPublicServer, type OperationsRepository, type PublicServer, type ServerRow } from './repository.js';
import { NIGHTS_LIMIT, type EventPageQuery, type FleetEventsQuery, type PeriodQuery } from './schemas.js';
import { periodRange, ServerActivity, type TimeRange } from './serverActivity.js';
import {
  connectionState,
  groupLatestEventsByServer,
  isBackupOverdue,
  parseEventPayload,
  type Connection,
  type LatestCategoryStatus,
  type StatusConfig,
} from './serverStatus.js';

const HOUR_MS = 3_600_000;
// За скільки ночей шукати серію збоїв і день, відколи частин стало менше.
const RECENT_NIGHTS = 60;
const CARD_NIGHTS = 30;
const CARD_EVENTS = 100;
// Спільна причина й «мовчать майже всі»: скільки серверів уже не збіг.
const CAUSE_MIN = 3;
const CAUSE_SHARE = 0.2;
const SILENT_SHARE = 0.8;
// Прогін, старший за це, про спільну причину вже нічого не каже.
const CAUSE_WINDOW_HOURS = 30;

type Latest = Record<string, LatestCategoryStatus>;
type Services = AttentionInput['services'];

export interface MonitoredServer extends PublicServer {
  connection: Connection;
  isOnline: boolean;
  backupOverdue: boolean;
  services: Services;
  latestByCategory: Latest;
  attention: AttentionReason[];
  group: Group;
  since: Since;
  acknowledgement: AcknowledgementView | null;
  copies: CopiesView;
  failedNightsInRow: number;
  contact: ContactView | null;
  tags: TagView[];
  // Диски, Windows, IP, конфігурація, розклад: BRAVO-Toolkit їх ще не надсилає.
  passport: null;
}

const later = (a: string | null | undefined, b: string | null | undefined): string | null =>
  (a ?? '') > (b ?? '') ? a! : (b ?? null);

export class Monitor {
  readonly nights: NightStore;
  readonly institutions: InstitutionStore;
  readonly cases: CaseStore;
  readonly activity: ServerActivity;

  constructor(
    private readonly repository: OperationsRepository,
    db: Db,
    private readonly config: StatusConfig & Pick<AppConfig, 'eventRetentionDays'>,
  ) {
    this.nights = new NightStore(db);
    this.institutions = new InstitutionStore(db, repository);
    this.cases = new CaseStore(db, repository);
    this.activity = new ServerActivity(db);
  }

  // Подія «недоступне середовище» знімка служб не несе, але попередній
  // відомий стан від цього не зникає.
  private servicesOf(serverId: string, health: LatestCategoryStatus | undefined, before?: string): Services {
    if (!health) {
      return null;
    }
    const inLatest = (health.payload as { services?: unknown } | null)?.services;
    if (Array.isArray(inLatest)) {
      return { items: inLatest as unknown[], reportedAt: health.occurredAt };
    }
    const row = this.repository.getLatestServicesEvent(serverId, before);
    return row
      ? {
          items: (parseEventPayload(row.payload) as { services: unknown[] }).services,
          reportedAt: row.occurred_at ?? row.created_at,
        }
      : null;
  }

  // Чи було критичне добу тому. Те саме правило, але на тодішніх даних;
  // невідоме (наприклад, короткий обрив зв'язку) проблемою не вважається.
  private wasCritical(server: ServerRow, latest: Latest, totals: CopyTotals | undefined, then: Date): boolean {
    const at = then.toISOString();
    if (server.approved_at === null || server.approved_at > at) {
      return false;
    }
    const windowMs = this.config.heartbeatExpectedIntervalMinutes * this.config.heartbeatMissedThreshold * 60_000;
    let lastSeen = server.last_seen_at;
    if (lastSeen !== null && lastSeen > at) {
      // Останній сигнал перед перервою був щонайменше за вікно до online_since.
      const silentAt = server.online_since !== null && server.online_since > at ? Date.parse(server.online_since) - windowMs : null;
      lastSeen = silentAt !== null && silentAt <= then.getTime() ? new Date(silentAt - windowMs).toISOString() : at;
    }
    const okAt = later(totals?.local_ok_before, server.last_backup_ok_at !== null && server.last_backup_ok_at <= at ? server.last_backup_ok_at : null);
    const past: ServerRow = { ...server, last_seen_at: lastSeen, last_heartbeat_at: null, last_backup_ok_at: okAt, online_since: null };
    const connection = connectionState(past, then, this.config);
    const reasons = attentionReasons(
      {
        ...past,
        // Чи видано тоді ключ, уже не відновити.
        key_issue_until: null,
        connection,
        isOnline: connection === 'online',
        backupOverdue: isBackupOverdue(past, then, this.config),
        services: this.servicesOf(server.id, latest.health, at),
        latestByCategory: latest,
      },
      then,
    );
    return criticalKeys(reasons).length > 0;
  }

  // Без id — усі сервери: спільні дані читаються один раз на запит.
  private build(servers: ServerRow[], now: Date, only: string | null): MonitoredServer[] {
    const then = new Date(now.getTime() - 24 * HOUR_MS);
    const latestByServer = groupLatestEventsByServer(
      only === null ? this.repository.listLatestEventPerCategoryForAllServers() : this.repository.listLatestEventPerCategory(only),
    );
    const beforeByServer = groupLatestEventsByServer(this.repository.listLatestEventPerStreamBefore(then.toISOString(), only));
    const totals = this.nights.totals(then.toISOString());
    const recent = this.nights.recent(addDays(latestNight(now), -RECENT_NIGHTS));
    const acknowledgements = this.cases.acknowledgements();
    const contacts = this.institutions.contacts();
    const tags = this.institutions.tagsByInstitution();

    return servers.map((server) => {
      const latest = latestByServer.get(server.id) ?? {};
      const nights = recent.get(server.id) ?? [];
      const total = totals.get(server.id);
      const connection = connectionState(server, now, this.config);
      const localOkAt = later(total?.local_ok_at, server.last_backup_ok_at);
      const local: ServerRow = { ...server, last_backup_ok_at: localOkAt };
      const localOverdue = isBackupOverdue(local, now, this.config);
      const failedNightsInRow = failedInRow(nights, now);
      const services = this.servicesOf(server.id, latest.health);
      const attention = attentionReasons(
        {
          ...local,
          connection,
          isOnline: connection === 'online',
          backupOverdue: localOverdue,
          services,
          latestByCategory: latest,
          failedNightsInRow,
          fewerParts: fewerParts(nights, total),
        },
        now,
      );
      const lastRun = latest.backup && summarizeBackup({ stream: 'backup', severity: latest.backup.severity, payload: latest.backup.payload, at: latest.backup.occurredAt });
      const ack = acknowledgements.get(server.id);
      const critical = criticalKeys(attention).length > 0;
      const was = server.status === 'approved' && this.wasCritical(server, beforeByServer.get(server.id) ?? {}, total, then);
      return {
        ...toPublicServer(server),
        connection,
        isOnline: connection === 'online',
        backupOverdue: isBackupOverdue(server, now, this.config),
        services,
        latestByCategory: latest,
        attention,
        group: groupOf(server.status, attention),
        since: critical ? (was ? 'ongoing' : 'new') : was ? 'resolved' : null,
        acknowledgement: ack ? { ...ack, ...acknowledgementState(ack, attention, now) } : null,
        copies: {
          localOkAt,
          fresh: server.status === 'approved' && localOkAt !== null && !localOverdue && !isFailedCopy(lastRun?.outcome),
          ...places(nights, total),
        },
        failedNightsInRow,
        contact: contacts.get(server.institution_code) ?? null,
        tags: tags.get(server.institution_code) ?? [],
        passport: null,
      };
    });
  }

  overview(now: Date): { servers: MonitoredServer[]; summary: FleetSummary; tags: ReturnType<InstitutionStore['listTags']> } {
    const servers = this.build(this.repository.listServers(), now, null);
    return { servers, summary: summarize(servers, now), tags: this.institutions.listTags() };
  }

  acknowledgementOf(server: ServerRow, now: Date): AcknowledgementView | null {
    return this.build([server], now, server.id)[0].acknowledgement;
  }

  institution(code: string, now: Date) {
    const servers = this.repository.listServers().filter((server) => server.institution_code === code);
    if (servers.length === 0) {
      return null;
    }
    const built = servers.flatMap((server) => this.build([server], now, server.id));
    return {
      code,
      name: servers.find(({ institution_name: name }) => name !== null)?.institution_name ?? null,
      contact: built[0].contact,
      tags: built[0].tags,
      servers: built,
    };
  }

  serverCard(server: ServerRow, now: Date) {
    const [view] = this.build([server], now, server.id);
    const { nights, latest } = this.serverNights(server, { days: CARD_NIGHTS }, now);
    const { rows: events, next: eventsNext } = this.activity.recent(server.id, CARD_EVENTS);
    return {
      server: view,
      latestByCategory: view.latestByCategory,
      ...this.activity.lastRuns(server.id, this.allNights(server.id, now)),
      nights,
      latestNight: latest,
      passport: null,
      events,
      eventsNext,
    };
  }

  private allNights(serverId: string, now: Date): BackupNightRow[] {
    const latest = latestNight(now);
    // Прогін після полудня належить уже наступній ночі.
    return this.nights.backupNights(serverId, addDays(latest, 1 - NIGHTS_LIMIT), addDays(latest, 1));
  }

  serverNights(server: ServerRow, query: PeriodQuery, now: Date): Period & { nights: NightCell[] } {
    const period = resolvePeriod(query, now, this.config.eventRetentionDays);
    const backups = new Map(this.nights.backupNights(server.id, period.from, period.to).map((row) => [row.night, row]));
    const streams = new Map(
      this.nights.streamNights(server.id, period.from, period.to).map(({ night, stream, outcome }) => [`${night} ${stream}`, outcome]),
    );
    const first = server.approved_at === null ? '9' : firstExpectedNight(server.approved_at);
    const nights = nightsOf(period.from, period.to).flatMap((night): NightCell[] => {
      const row = backups.get(night);
      const maintenance = streams.get(`${night} maintenance`) ?? null;
      const health = streams.get(`${night} health`) ?? null;
      if (!row && night < first && maintenance === null && health === null) {
        return [];
      }
      return [
        {
          night,
          state: row ? (row.outcome === 'skipped' ? 'pending' : row.outcome) : isNightAwaited(night, now) ? 'pending' : 'nodata',
          startedAt: row?.started_at ?? null,
          finishedAt: row?.finished_at ?? null,
          durationMs: row?.duration_ms ?? null,
          generationId: row?.generation_id ?? null,
          published: row?.published_count ?? null,
          enabled: row?.enabled_count ?? null,
          attempts: row?.attempts ?? 0,
          reason: row?.reason ?? null,
          sftp: row?.sftp ?? 'unknown',
          smb: row?.smb ?? 'unknown',
          maintenance,
          health,
        },
      ];
    });
    return { ...period, nights };
  }

  fleetNights(query: PeriodQuery, now: Date): FleetNightsView {
    const latest = this.nights.recent(addDays(latestNight(now), -RECENT_NIGHTS));
    const servers = this.repository
      .listServers()
      .filter((server) => server.status === 'approved')
      .map((server) => ({
        id: server.id,
        approvedAt: server.approved_at ?? server.created_at,
        workingHours: server.server_profile === 'working-hours',
        localOnly: places(latest.get(server.id) ?? [], undefined).localOnly,
      }));
    return fleetNights(this.nights, servers, resolvePeriod(query, now, this.config.eventRetentionDays), now);
  }

  private range(query: PeriodQuery, now: Date): TimeRange {
    return periodRange(resolvePeriod(query, now, this.config.eventRetentionDays), now);
  }

  // Без періоду — усі збережені події.
  private eventRange(query: PeriodQuery, now: Date): TimeRange | null {
    return query.days === undefined && query.from === undefined ? null : this.range(query, now);
  }

  serverEvents(serverId: string, query: EventPageQuery, now: Date): EventPageView {
    return this.activity.events(query, [serverId], this.eventRange(query, now));
  }

  fleetEvents(query: FleetEventsQuery, now: Date): EventPageView {
    const text = query.q?.toLocaleLowerCase('uk') ?? '';
    const wanted = query.tags ?? [];
    const tags = this.institutions.tagsByInstitution();
    const servers = this.repository.listServers().filter((server) => {
      const own = (tags.get(server.institution_code) ?? []).map(({ id }) => id);
      const tagged =
        (wanted.length === 0 && query.untagged === undefined) ||
        (query.untagged !== undefined && own.length === 0) ||
        (wanted.length > 0 && (query.mode === 'all' ? wanted.every((id) => own.includes(id)) : wanted.some((id) => own.includes(id))));
      const name = `${server.institution_name ?? ''} ${server.institution_code} ${server.hostname}`.toLocaleLowerCase('uk');
      return tagged && name.includes(text);
    });
    return servers.length === 0
      ? { events: [], next: null }
      : this.activity.events(query, servers.map(({ id }) => id), this.eventRange(query, now));
  }

  services(server: ServerRow, query: PeriodQuery, now: Date) {
    const range = this.range(query, now);
    return {
      ...range,
      services: this.activity.services(server.id, server.server_profile, range, now),
      maintenance: this.activity.maintenanceWindows(server.id, range),
    };
  }

  runs(server: ServerRow, query: PeriodQuery, now: Date) {
    const range = this.range(query, now);
    return { ...range, plan: null, lastHeartbeatAt: server.last_heartbeat_at, runs: this.activity.runs(server.id, range) };
  }

  history(server: ServerRow, now: Date) {
    return this.cases.history(server.id, server.institution_code, this.allNights(server.id, now));
  }

  recovery(server: ServerRow, now: Date): RecoveryView {
    return {
      server: {
        id: server.id,
        hostname: server.hostname,
        institutionCode: server.institution_code,
        institutionName: server.institution_name,
        productType: server.product_type,
      },
      ...this.activity.recovery(server.id, this.allNights(server.id, now)),
      contact: this.institutions.contacts().get(server.institution_code) ?? null,
    };
  }

  // false — повної копії ще не було.
  acceptParts(server: ServerRow, adminUserId: string, now: Date): boolean {
    const row = this.allNights(server.id, now).filter(({ outcome }) => isCompleteCopy(outcome)).at(-1);
    if (!row) {
      return false;
    }
    this.cases.acceptParts(server.id, row.night, row.enabled_count, adminUserId, now.toISOString());
    return true;
  }
}

// nights — найновіші першими. Ніч без даних серію перериває: що було тоді,
// невідомо. Ніч, якої ще чекають, і пропущений прогін — ні.
function failedInRow(nights: BackupNightRow[], now: Date): number {
  let failed = 0;
  let expected: string | null = null;
  for (const row of nights) {
    if (expected !== null && row.night !== expected) {
      break;
    }
    expected = addDays(row.night, -1);
    if (row.outcome === 'skipped') {
      continue;
    }
    if (!isFailedCopy(row.outcome)) {
      break;
    }
    // Остання відома ніч — давня: серія закінчилася мовчанням.
    if (failed === 0 && !isNightAwaited(addDays(row.night, 1), now)) {
      break;
    }
    failed += 1;
  }
  return failed;
}

function fewerParts(nights: BackupNightRow[], totals: CopyTotals | undefined): AttentionInput['fewerParts'] {
  const copies = nights.filter(({ outcome, enabled_count: enabled }) => isCompleteCopy(outcome) && enabled !== null);
  const now = copies[0]?.enabled_count;
  const was = totals?.max_enabled;
  if (now == null || was == null || now >= was) {
    return null;
  }
  const change = copies.findIndex(({ enabled_count: enabled }) => enabled !== now);
  return { since: copies[change === -1 ? copies.length - 1 : change - 1].night, now, was };
}

function places(nights: BackupNightRow[], totals: CopyTotals | undefined): Pick<CopiesView, 'sftp' | 'smb' | 'localOnly' | 'parts'> {
  const last = nights.find(({ outcome }) => outcome !== 'skipped');
  // Чи ввімкнено копіювання поза сервер, видно лише з повного прогону.
  const complete = nights.find(({ outcome }) => isCompleteCopy(outcome));
  const state = (place: 'sftp' | 'smb'): CopyState => last?.[place] ?? (complete?.[place] === 'off' ? 'off' : 'unknown');
  return {
    sftp: { state: state('sftp'), at: totals?.sftp_at ?? null },
    smb: { state: state('smb'), at: totals?.smb_at ?? null },
    localOnly: complete?.sftp === 'off' && complete.smb === 'off',
    parts: last ? { published: last.published_count, enabled: last.enabled_count } : null,
  };
}

function summarize(servers: MonitoredServer[], now: Date): FleetSummary {
  const approved = servers.filter(({ status }) => status === 'approved');
  const groups: Record<Group, number> = { action: 0, review: 0, ok: 0, revoked: 0 };
  for (const { group } of servers) {
    groups[group] += 1;
  }
  const since = (value: Since): number => servers.filter((server) => server.since === value).length;
  const alwaysOn = approved.filter(({ server_profile: profile }) => profile !== 'working-hours');
  const silent = alwaysOn.filter(({ connection }) => connection === 'offline').length;
  const versions = new Map<string | null, { servers: number; notFresh: number }>();
  for (const { bravo_version: version, copies } of approved) {
    const entry = versions.get(version) ?? { servers: 0, notFresh: 0 };
    versions.set(version, { servers: entry.servers + 1, notFresh: entry.notFresh + (copies.fresh ? 0 : 1) });
  }
  return {
    total: approved.length,
    fresh: approved.filter(({ copies }) => copies.fresh).length,
    groups,
    since: { new: since('new'), ongoing: since('ongoing'), resolved: since('resolved') },
    inWork: servers.filter(({ group, acknowledgement: ack }) => group === 'action' && ack?.active && ack.kind === 'work').length,
    pending: servers.filter(({ status }) => status === 'pending').length,
    silent: silent >= CAUSE_MIN && silent >= SILENT_SHARE * alwaysOn.length ? { silent, total: alwaysOn.length } : null,
    commonCauses: commonCauses(approved, now),
    lastSignalAt: servers.reduce<string | null>((last, server) => later(last, server.last_seen_at), null),
    versions: [...versions]
      .map(([version, counts]) => ({ version, ...counts }))
      .sort((a, b) => (b.version ?? '').localeCompare(a.version ?? '', 'en', { numeric: true })),
  };
}

// «Схоже на спільну причину»: адреси приймального сервера в подіях немає.
function commonCauses(approved: MonitoredServer[], now: Date): CommonCause[] {
  const oldest = new Date(now.getTime() - CAUSE_WINDOW_HOURS * HOUR_MS).toISOString();
  const reporting = approved.filter(({ latestByCategory: { backup } }) => backup !== undefined && backup.occurredAt >= oldest);
  const has = (key: string) => (server: MonitoredServer): boolean => server.attention.some((reason) => reason.key === key);
  // sameHealth — етап перевірки стану, що повторює ту саму проблему.
  const candidates: { key: string; title: string; base: MonitoredServer[]; found: MonitoredServer[]; sameHealth: string }[] = [
    { key: 'offsite:sftp', title: 'SFTP не прийняв копії', place: 'sftp' as const, sameHealth: 'health:SFTP' },
    { key: 'offsite:smb', title: 'Мережева папка не прийняла копії', place: 'smb' as const, sameHealth: 'health:NAS/SMB' },
  ].map(({ place, ...cause }) => {
    const base = reporting.filter(({ copies }) => copies[place].state !== 'off');
    return { ...cause, base, found: base.filter(has(cause.key)) };
  });
  const byReason = new Map<string, MonitoredServer[]>();
  for (const server of reporting.filter(has('backup:failed'))) {
    const reason = describeProblems(server.latestByCategory.backup.payload)[0];
    byReason.set(reason, [...(byReason.get(reason) ?? []), server]);
  }
  for (const [reason, found] of byReason) {
    candidates.push({ key: 'backup:failed', title: `Копію не створено (${reason})`, base: reporting, found, sameHealth: 'health:Локальні резервні копії' });
  }
  return candidates
    .filter(({ base, found }) => found.length >= CAUSE_MIN && found.length >= CAUSE_SHARE * base.length)
    .map(({ key, title, base, found, sameHealth }) => ({
      key,
      title,
      total: base.length,
      serverIds: found.map(({ id }) => id),
      groupedServerIds: found
        .filter(({ attention }) => criticalKeys(attention).every((other) => other === key || other.startsWith(sameHealth)))
        .map(({ id }) => id),
    }));
}

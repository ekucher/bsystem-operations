import { z } from 'zod';
import { GROUP_MESSENGERS } from './alertChannels.js';
import { cleanLine, cleanText } from './notificationText.js';

// One product per server (grilling Q: "На одному сервері може бути лише
// один продукт або VetOffice або LIMS") — a server row carries exactly
// one of these, never both.
export const ProductType = z.enum(['LIMS', 'VETOFFICE']);
export type ProductType = z.infer<typeof ProductType>;

export const ServerStatus = z.enum(['pending', 'approved', 'revoked']);
export type ServerStatus = z.infer<typeof ServerStatus>;

export const EventCategory = z.enum(['backup', 'maintenance', 'health']);
export type EventCategory = z.infer<typeof EventCategory>;

export const Severity = z.enum(['SUCCESS', 'WARNING', 'ERROR', 'CRITICAL']);
export type Severity = z.infer<typeof Severity>;

// Mirrors BRAVO.Health's Get-ManagedServiceHealthIssues after its planned
// extension (Etap 2): every known service reports an explicit status on
// every health run, not just when something is wrong.
export const ServiceRunState = z.enum(['running', 'stopped', 'unknown']);
export type ServiceRunState = z.infer<typeof ServiceRunState>;

// Тип запуску служби: Disabled означає, що її вимкнено навмисно. Поле
// довідкове, тому невідоме значення відкидається, а не відхиляє всю подію
// (агент відклав би її без повтору). Auto — назва того самого в WMI.
export const ServiceStartMode = z.preprocess(
  (value) => (value === 'Auto' ? 'Automatic' : value),
  z.enum(['Automatic', 'Manual', 'Disabled']).optional().catch(undefined),
);

// BRAVO-Toolkit 5.3 серіалізує знімок служб із ключами Name/Status
// (властивості PowerShell-об'єкта), а контракт API — name/status. Без
// нормалізації кожна Health-подія зі службами отримувала б 400, і агент
// відкладав би її в dead-letter без повтору.
export const ServiceStatusEntry = z.preprocess(
  (value) => {
    if (typeof value !== 'object' || value === null || 'name' in value || !('Name' in value)) {
      return value;
    }
    const entry = value as { Name: unknown; Status?: unknown; StartMode?: unknown };
    return { name: entry.Name, status: entry.Status, startMode: entry.StartMode };
  },
  z.object({
    name: z.string().min(1),
    // Новий стан від новішого Toolkit не має відхиляти всю подію.
    status: ServiceRunState.catch('unknown'),
    startMode: ServiceStartMode,
  }),
);
export type ServiceStatusEntry = z.infer<typeof ServiceStatusEntry>;

// Deliberately open-ended (`details`): backup/maintenance/health events
// carry different domain-specific fields (drive free space, sync issue
// counts, restore verification age, ...). Forcing a single rigid shape
// across all three categories this early would either lose information
// or force a premature union type. `message`/`component`/`services` are
// the fields Etap 3's UI needs unconditionally; everything else rides in
// `details` and is rendered generically until a concrete UI need narrows
// it.
export const EventPayload = z.object({
  message: z.string().min(1),
  component: z.string().optional(),
  // Зайве відкидається окремо, подія лишається. Справжній знімок — до десятка
  // служб, а назва служби Windows не довша за 256 знаків.
  services: z
    .array(ServiceStatusEntry)
    .transform((services) => services.filter(({ name }) => name.length <= 256).slice(0, 100))
    .optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type EventPayload = z.infer<typeof EventPayload>;

// Межі довжини рядків, що потрапляють у базу, огляд і сповіщення. 255 —
// найдовше доменне ім'я Windows; агент шле COMPUTERNAME.
const MAX_NAME_LENGTH = 255;
const MAX_REASON_LENGTH = 1000;
export const Username = z.string().min(1).max(MAX_NAME_LENGTH);

// D2 (agent-enrollment hardening): the bootstrap secret travels ONLY as
// the X-Bootstrap-Secret header now, for both POST /enroll and
// GET /enroll/:serverId — one canonical transport for one credential,
// instead of the body-vs-header split this schema used to encode.
export const EnrollRequest = z.object({
  serverId: z.string().uuid(),
  institutionCode: z.string().min(1).max(MAX_NAME_LENGTH),
  productType: ProductType,
  hostname: z.string().min(1).max(MAX_NAME_LENGTH),
});
export type EnrollRequest = z.infer<typeof EnrollRequest>;

// eventId/occurredAt/schemaVersion (E4/E5/E7): optional so pre-outbox
// agents (no local envelope yet) keep working unchanged. When an agent
// does supply eventId, the API guarantees UNIQUE(server_id, event_id) —
// a retried POST for the same event is accepted idempotently, not
// duplicated (see repository.insertEvent). occurredAt lets the dashboard
// eventually distinguish "when it actually happened" from
// "when the API received it" (createdAt) for an event delayed by a
// durable local outbox during an outage.
// Довідкове поле: невідоме значення відкидається, а не відхиляє запит.
export const ServerProfile = z.enum(['always-on', 'working-hours']).optional().catch(undefined);
export type ServerProfile = z.infer<typeof ServerProfile>;

const AgentVersion = z
  .string()
  .max(100)
  .transform((value) => cleanLine(value) || undefined)
  .optional()
  .catch(undefined);

export const EventRequest = z.object({
  serverProfile: ServerProfile,
  category: EventCategory,
  severity: Severity,
  payload: EventPayload,
  eventId: z.string().min(1).max(200).optional(),
  occurredAt: z.string().datetime().optional(),
  schemaVersion: z.number().int().positive().optional(),
  // Необов'язкові поля конверта: версія Toolkit і код завершення прогону
  // (exitCode може бути і в payload.details — так його передає Archive).
  exitCode: z.number().int().optional(),
  bravoVersion: AgentVersion,
});
export type EventRequest = z.infer<typeof EventRequest>;

// Подія з категорією, якої ця версія не знає (Toolkit новіший за
// dashboard). Відповідь 400 агент відклав би назавжди (dead-letter), тому
// подія приймається й зберігається як нерозпізнана: перевіряється лише
// конверт, тіло лишається як є.
export const UnrecognizedEventRequest = EventRequest.extend({
  category: z.string().trim().min(1).max(64),
  severity: Severity.catch('WARNING'),
  payload: z
    .record(z.string(), z.unknown())
    .catch({})
    .transform((payload) => ({
      ...payload,
      message: typeof payload.message === 'string' && payload.message ? payload.message : 'Подія невідомого типу',
    })),
});

// Контракт повідомлень закладів — docs/openapi.yaml і docs/contract/v1.
export const NotificationRoute = z.enum(['general', 'alerts']);
export type NotificationRoute = z.infer<typeof NotificationRoute>;

export const NotificationStatus = z.enum(['pending', 'delivered', 'partial', 'failed', 'stored']);
export type NotificationStatus = z.infer<typeof NotificationStatus>;

const NOT_BLANK = 'must contain visible characters';
const line = (max: number) => z.string().min(1).max(max).transform(cleanLine).refine((value) => value !== '', NOT_BLANK);

export const NotificationId = z.uuid().toLowerCase();

export const NotificationRequest = z.object({
  schemaVersion: z.number().int().positive(),
  notificationId: NotificationId,
  occurredAt: z.iso.datetime(),
  route: NotificationRoute,
  severity: Severity,
  title: line(200),
  text: z.string().min(1).max(1800).transform(cleanText).refine((value) => value !== '', NOT_BLANK),
  bravoVersion: AgentVersion,
  test: z.boolean().optional().catch(undefined),
});
export type NotificationRequest = z.infer<typeof NotificationRequest>;

// Код будь-якого вигляду: негодящий дає ту саму відмову, що й невідомий.
export const RegisterRequest = z.object({
  code: z.string().min(1),
  serverId: z.uuid(),
  hostname: line(MAX_NAME_LENGTH),
  bravoVersion: AgentVersion,
});
export type RegisterRequest = z.infer<typeof RegisterRequest>;

export const EnrollmentClaim = z.string().min(16).max(200);

export const EnrollmentCodeRequest = z
  .object({
    serverId: z.uuid().optional(),
    institutionName: line(100).optional(),
    institutionCode: line(100).optional(),
    productType: ProductType.optional(),
  })
  .superRefine((value, ctx) => {
    for (const field of ['institutionName', 'institutionCode', 'productType'] as const) {
      if (value.serverId === undefined && value[field] === undefined) {
        ctx.addIssue({ code: 'custom', path: [field], message: 'required for a new server' });
      }
    }
  });
export type EnrollmentCodeRequest = z.infer<typeof EnrollmentCodeRequest>;

export const NotificationListQuery = z.object({
  serverId: z.uuid().optional(),
  status: NotificationStatus.optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type NotificationListQuery = z.infer<typeof NotificationListQuery>;

export const HeartbeatRequest = z.object({
  bravoVersion: AgentVersion,
  serverProfile: ServerProfile,
});
export type HeartbeatRequest = z.infer<typeof HeartbeatRequest>;

// Etap 3: role — RBAC-поняття, окреме від джерела автентифікації
// (v1 = local password_hash), щоб пізніше мігрувати на authentik OIDC,
// не переписуючи авторизаційні перевірки. 'admin' = перегляд + approve
// pending-серверів; 'viewer' = лише перегляд.
export const UserRole = z.enum(['admin', 'viewer']);
export type UserRole = z.infer<typeof UserRole>;

export const LoginRequest = z.object({
  username: Username,
  password: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

// Minimum password policy for local accounts (create-admin CLI — see
// src/cli/create-admin.ts, the only place a password is ever set). Not
// applied to login: an existing weak password from before this policy
// existed must still be allowed to authenticate, only new/changed
// passwords are gated. Deliberately no composition rules (forced
// uppercase/digit/special-char) — length plus a denylist of the
// passwords attackers try first buys most of the real protection
// without the usability cost.
const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  'password1234',
  '123456789',
  '1234567890',
  '12345678910',
  'qwertyuiop',
  'qwertyuiop12',
  'qwertyuiop123',
  'letmein12345',
  'admin123456',
  'administrator',
  'changeme123',
  'welcome12345',
]);

// D4 (agent-enrollment hardening): audit trail for admin-initiated
// lifecycle changes on a server row. У базі CHECK немає (міграція 18), тож
// нову дію додають лише тут.
export const AdminActionType = z.enum([
  'approve',
  'revoke',
  'reissue',
  'acknowledge',
  'planned_work',
  'acknowledge_remove',
  'parts_accept',
  'note_add',
  'institution_rename',
  'contact_update',
  'contact_remove',
  'institution_tags',
  'tag_update',
  'tag_merge',
  'tag_delete',
  'alert_group_create',
  'alert_group_update',
  'alert_group_delete',
]);
export type AdminActionType = z.infer<typeof AdminActionType>;

// Optional free-text reason attached to a revoke/reissue admin action.
export const RevokeRequest = z.object({
  reason: z.string().min(1).max(MAX_REASON_LENGTH).optional(),
});
export type RevokeRequest = z.infer<typeof RevokeRequest>;

// Вигляд монітора в одного користувача. Зміст перевіряє екран: невідоме значення
// він замінить типовим. null прибирає поле.
const choice = z.string().regex(/^[a-z-]{1,20}$/).nullable();
const columnKeys = z.array(z.string().min(1).max(64)).max(50).nullable();
export const UserSettingsPatch = z
  .strictObject({
    theme: choice,
    palette: choice,
    fontSize: choice,
    startPage: choice,
    overviewGroups: z.boolean().nullable(),
    overviewOk: choice,
    overviewStats: z.boolean().nullable(),
    overviewSort: choice,
    statusSort: choice,
    statusHidden: columnKeys,
    statusOrder: columnKeys,
  })
  .partial();
export type UserSettingsPatch = z.infer<typeof UserSettingsPatch>;

// username — кого бачить сторінка: у сусідній вкладці міг увійти хтось інший,
// а cookie у вкладок спільна.
export const UserSettingsUpdate = z.strictObject({ username: z.string(), settings: UserSettingsPatch });

export const AlertChannelUpdate = z.object({ enabled: z.boolean() });

export const AlertLevel = z.enum(['errors', 'warnings', 'all']);
export type AlertLevel = z.infer<typeof AlertLevel>;

export const WEBHOOK_NAME = /^[\p{L}\p{N}_-]{1,40}$/u;

export const AlertGroupInput = z
  .object({
    name: line(60),
    enabled: z.boolean(),
    messenger: z.enum(GROUP_MESSENGERS),
    // chat_id лише від'ємний — групи й канали, не особисті чати; для решти —
    // назва вебхука з .env.
    address: z.string().max(200).transform((value) => value.normalize('NFC').trim()),
    level: AlertLevel,
    connection: z.boolean(),
    tagIds: z.array(z.uuid().toLowerCase()).min(1).max(50).transform((ids) => [...new Set(ids)]).nullable(),
  })
  .superRefine(({ messenger, address }, ctx) => {
    if (!(messenger === 'telegram' ? /^-[1-9]\d{0,18}$/ : WEBHOOK_NAME).test(address)) {
      ctx.addIssue({ code: 'custom', path: ['address'], message: 'must be a negative chat id or a webhook name' });
    }
  });
export type AlertGroupInput = z.infer<typeof AlertGroupInput>;

// updatedAt — з останнього GET: чужої зміни, якої людина не бачила, PUT не стирає.
export const AlertGroupUpdate = AlertGroupInput.safeExtend({ updatedAt: z.string().min(1).max(40) });
export type AlertGroupUpdate = z.infer<typeof AlertGroupUpdate>;

export const ReissueRequest = z.object({
  reason: z.string().min(1).max(MAX_REASON_LENGTH).optional(),
});
export type ReissueRequest = z.infer<typeof ReissueRequest>;

export const NewPassword = z
  .string()
  .min(12, 'Password must be at least 12 characters long.')
  .refine((value) => !COMMON_WEAK_PASSWORDS.has(value.toLowerCase()), {
    message: 'Password is too common/predictable — choose a less guessable one.',
  });
export type NewPassword = z.infer<typeof NewPassword>;

// ===== Монітор 1.1 (docs/monitor-1.1-api.md) =====

export const NIGHTS_LIMIT = 400;
export const TAG_NAME_LIMIT = 24;
export const TAGS_PER_INSTITUTION = 10;
export const TAG_COLOR_COUNT = 6;

// Справжня календарна дата: 2026-02-30 — помилка, а не 2 березня.
export const NightDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const ms = Date.parse(`${value}T00:00:00.000Z`);
    return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(value);
  }, 'must be a calendar date');

// Або days (до останньої ночі), або from і to разом.
const PERIOD = {
  days: z.coerce.number().int().min(1).max(NIGHTS_LIMIT).optional(),
  from: NightDate.optional(),
  to: NightDate.optional(),
};
const checkPeriod = (value: { days?: number; from?: string; to?: string }, ctx: z.RefinementCtx): void => {
  if ((value.from === undefined) !== (value.to === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['from'], message: 'from and to go together' });
  } else if (value.from !== undefined && value.to !== undefined) {
    const nights = (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000 + 1;
    if (value.days !== undefined || nights < 1 || nights > NIGHTS_LIMIT) {
      ctx.addIssue({ code: 'custom', path: ['from'], message: `period must be 1 to ${NIGHTS_LIMIT} nights` });
    }
  }
};
export const PeriodQuery = z.object(PERIOD).superRefine(checkPeriod);
export type PeriodQuery = z.infer<typeof PeriodQuery>;

export const EventKind = z.enum(['backup', 'baza', 'maintenance', 'health', 'other']);
export type EventKind = z.infer<typeof EventKind>;

const EVENT_PAGE = {
  ...PERIOD,
  kind: EventKind.optional(),
  // bad — усе, крім SUCCESS.
  result: z.enum(['all', 'bad']).default('all'),
  // next попередньої сторінки: час події та її id.
  before: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T[\d:.]{5,20}Z?_\d{1,15}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
};
export const EventPageQuery = z.object(EVENT_PAGE).superRefine(checkPeriod);
export type EventPageQuery = z.infer<typeof EventPageQuery>;

export const FleetEventsQuery = z
  .object({
    ...EVENT_PAGE,
    // Назва закладу, його код або ім'я сервера; у тексті подій не шукає.
    q: z.string().trim().max(100).optional(),
    tags: z
      .string()
      .max(2000)
      .transform((value) => value.split(',').filter(Boolean))
      .optional(),
    mode: z.enum(['any', 'all']).default('any'),
    untagged: z.literal('1').optional(),
  })
  .superRefine(checkPeriod);
export type FleetEventsQuery = z.infer<typeof FleetEventsQuery>;

const optionalLine = (max: number) =>
  z
    .string()
    .max(max)
    .transform((value) => cleanLine(value) || null)
    .nullish()
    .transform((value) => value ?? null);

export const AcknowledgementRequest = z.object({
  kind: z.enum(['work', 'planned']).default('work'),
  // Ключі критичних проблем, які бачила людина: нова після цього проблема
  // повертає сервер у список.
  problemKeys: z.array(z.string().min(1).max(400)).max(100).default([]),
  until: z.iso.datetime(),
  note: optionalLine(MAX_REASON_LENGTH),
});
export type AcknowledgementRequest = z.infer<typeof AcknowledgementRequest>;

export const NoteRequest = z.object({ text: line(MAX_REASON_LENGTH) });

export const InstitutionContact = z.object({
  name: line(100),
  role: optionalLine(100),
  phone: line(50).refine((value) => /^[\d+()\-\s.,;#*добext]+$/i.test(value) && /\d{3}/.test(value.replace(/\D/g, '')), 'must be a phone number'),
  hours: optionalLine(100),
  note: optionalLine(500),
});
export type InstitutionContact = z.infer<typeof InstitutionContact>;

// Поле, якого немає, не змінюється; contact: null прибирає контакт.
export const InstitutionUpdate = z
  .object({ name: line(100).optional(), contact: InstitutionContact.nullable().optional() })
  .refine((value) => value.name !== undefined || value.contact !== undefined, 'nothing to update');
export type InstitutionUpdate = z.infer<typeof InstitutionUpdate>;

const TagName = line(TAG_NAME_LIMIT);
export const InstitutionTagsRequest = z.object({ names: z.array(TagName).max(TAGS_PER_INSTITUTION) });
export const TagUpdate = z
  .object({ name: TagName.optional(), color: z.number().int().min(0).max(TAG_COLOR_COUNT - 1).optional() })
  .refine((value) => value.name !== undefined || value.color !== undefined, 'nothing to update');
export const TagMergeRequest = z.object({ into: z.uuid() });

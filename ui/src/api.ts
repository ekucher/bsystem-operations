import type {
  AlertChannelName, AlertChannelState, AlertGroupInput, AlertGroups, AlertGroupUpdate, AlertTestResult, AuthUser, ContactInput, EnrollmentCode, EventPage, FleetNights, FleetStatus, History,
  Institution, NotificationItem, Overview, ProductType, Recovery, Runs, ServerCard, ServicesHistory,
} from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: unknown,
  ) {
    super(message);
  }
}

const LOGIN_PATH = '/api/v1/auth/login';

type SessionExpiredHandler = () => void;

// A protected call (anything but the login endpoint itself) returning 401
// means the ops_session cookie died server-side mid-session (expiry,
// server restart, revocation) — not a login attempt with a wrong
// password, which LoginPage already handles locally via ApiError.status.
// App registers a single handler here so every page's polling/requests
// funnel through one place that resets auth state, instead of each page
// showing its own generic fetch-failure message and leaving the user
// stuck on a dead session.
let onSessionExpired: SessionExpiredHandler | null = null;

export function setSessionExpiredHandler(handler: SessionExpiredHandler | null): void {
  onSessionExpired = handler;
}

// credentials:'include' — the ops_session cookie is httpOnly and set by
// the API; the dev proxy (vite.config.ts) and the production nginx
// reverse-proxy (nginx.conf) both keep /api same-origin, so this is a
// same-site cookie, not a cross-origin one.
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let body: { error?: string } | undefined;
    try {
      body = (await res.json()) as { error?: string };
      if (body.error) {
        message = body.error;
      }
    } catch {
      // Non-JSON error body — keep the generic HTTP-status message.
    }
    if (res.status === 401 && path !== LOGIN_PATH) {
      onSessionExpired?.();
    }
    throw new ApiError(res.status, message, body);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export function login(username: string, password: string): Promise<AuthUser> {
  return request('/api/v1/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
}

export function logout(): Promise<void> {
  return request('/api/v1/auth/logout', { method: 'POST' });
}

export function me(): Promise<AuthUser> {
  return request('/api/v1/auth/me');
}

export function saveSettings(username: string, settings: Record<string, unknown>): Promise<void> {
  return request('/api/v1/auth/me/settings', { method: 'PATCH', body: JSON.stringify({ username, settings }), signal: AbortSignal.timeout(SERVERS_TIMEOUT_MS) });
}

export const SERVERS_TIMEOUT_MS = 20_000;

// Без обмеження запит, що завис, лишав би на екрані старі дані без жодної
// ознаки.
function timed<T>(path: string): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), SERVERS_TIMEOUT_MS);
  return request<T>(path, { signal: controller.signal }).finally(() => window.clearTimeout(timer));
}

export function getOverview(): Promise<Overview> {
  return timed('/api/v1/admin/servers');
}

// query: '' — лише остання ніч, інакше days=N або from=…&to=….
export function getFleetNights(query: string): Promise<FleetNights> {
  return timed(`/api/v1/admin/fleet/nights${query ? `?${query}` : ''}`);
}

export const getFleetStatus = (): Promise<FleetStatus> => timed('/api/v1/admin/fleet/status');

const server = (id: string): string => `/api/v1/admin/servers/${encodeURIComponent(id)}`;
const institution = (code: string): string => `/api/v1/admin/institutions/${encodeURIComponent(code)}`;
const tag = (id: string): string => `/api/v1/admin/tags/${encodeURIComponent(id)}`;
const send = <T>(path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<T> =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export const getCard = (id: string): Promise<ServerCard> => timed(server(id));
export const getServices = (id: string, query: string): Promise<ServicesHistory> => timed(`${server(id)}/services?${query}`);
export const getRuns = (id: string, query: string): Promise<Runs> => timed(`${server(id)}/runs?${query}`);
export const getHistory = (id: string): Promise<History> => timed(`${server(id)}/history`);
export const addNote = (id: string, text: string): Promise<unknown> => send(`${server(id)}/notes`, 'POST', { text });
export const getServerEvents = (id: string, query: string): Promise<EventPage> => timed(`${server(id)}/events?${query}`);
export const getFleetEvents = (query: string): Promise<EventPage> => timed(`/api/v1/admin/events?${query}`);
export const getRecovery = (id: string): Promise<Recovery> => timed(`${server(id)}/recovery`);
export const getInstitution = (code: string): Promise<Institution> => timed(institution(code));
export const saveContact = (code: string, contact: ContactInput): Promise<unknown> => send(institution(code), 'PUT', { contact });
export const saveTags = (code: string, names: string[]): Promise<unknown> => send(`${institution(code)}/tags`, 'PUT', { names });
export const updateTag = (id: string, change: { name?: string; color?: number }): Promise<unknown> => send(tag(id), 'PUT', change);
export const deleteTag = (id: string): Promise<void> => send(tag(id), 'DELETE');
export const mergeTag = (id: string, into: string): Promise<unknown> => send(`${tag(id)}/merge`, 'POST', { into });
export const listCodes = (): Promise<{ codes: EnrollmentCode[] }> => timed('/api/v1/admin/enrollment-codes');
export const createCode = (
  body: { serverId: string } | { institutionName: string; institutionCode: string; productType: ProductType },
): Promise<{ code: string; connectionString: string | null; enrollmentCode: EnrollmentCode }> => send('/api/v1/admin/enrollment-codes', 'POST', body);
export const revokeCode = (id: string): Promise<unknown> => send(`/api/v1/admin/enrollment-codes/${encodeURIComponent(id)}/revoke`, 'POST');
export const getNotifications = (query: string): Promise<{ notifications: NotificationItem[]; nextBefore: number | null }> =>
  timed(`/api/v1/admin/notifications?${query}`);

export interface TakeBody {
  kind: 'work' | 'planned';
  problemKeys: string[];
  until: string;
  note?: string;
}

export function takeServer(id: string, body: TakeBody): Promise<unknown> {
  return request(`/api/v1/admin/servers/${encodeURIComponent(id)}/acknowledgement`, { method: 'PUT', body: JSON.stringify(body) });
}

export function releaseServer(id: string): Promise<void> {
  return request(`/api/v1/admin/servers/${encodeURIComponent(id)}/acknowledgement`, { method: 'DELETE' });
}

export function acceptParts(id: string): Promise<void> {
  return request(`/api/v1/admin/servers/${encodeURIComponent(id)}/parts-accepted`, { method: 'POST' });
}

export function approveServer(id: string): Promise<{ status: string }> {
  return request(`/api/v1/admin/servers/${id}/approve`, { method: 'POST' });
}

export function reissueServerKey(id: string): Promise<{ status: string }> {
  return request(`/api/v1/admin/servers/${id}/reissue`, { method: 'POST' });
}

export function revokeServer(id: string): Promise<{ status: string }> {
  return request(`/api/v1/admin/servers/${id}/revoke`, { method: 'POST' });
}

export function listAlertChannels(): Promise<{ channels: AlertChannelState[] }> {
  return request('/api/v1/admin/alert-channels');
}

export function setAlertChannel(channel: AlertChannelName, enabled: boolean): Promise<{ channels: AlertChannelState[] }> {
  return request(`/api/v1/admin/alert-channels/${channel}`, { method: 'PUT', body: JSON.stringify({ enabled }) });
}

export function testAlertChannel(channel: AlertChannelName): Promise<AlertTestResult> {
  return request(`/api/v1/admin/alert-channels/${channel}/test`, { method: 'POST' });
}

const groups = '/api/v1/admin/alert-groups';
const group = (id: string): string => `${groups}/${encodeURIComponent(id)}`;
export const listAlertGroups = (): Promise<AlertGroups> => timed(groups);
export const createAlertGroup = (input: AlertGroupInput): Promise<AlertGroups> => send(groups, 'POST', input);
export const updateAlertGroup = (id: string, input: AlertGroupUpdate): Promise<AlertGroups> => send(group(id), 'PUT', input);
export const deleteAlertGroup = (id: string): Promise<AlertGroups> => send(group(id), 'DELETE');
export const testAlertGroup = (id: string): Promise<AlertTestResult> => send(`${group(id)}/test`, 'POST');

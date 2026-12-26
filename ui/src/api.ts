import type { AlertChannelName, AlertChannelState, AlertTestResult, AuthUser, FleetNights, Overview, ServerDetail, ServerRuns } from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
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
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) {
        message = body.error;
      }
    } catch {
      // Non-JSON error body — keep the generic HTTP-status message.
    }
    if (res.status === 401 && path !== LOGIN_PATH) {
      onSessionExpired?.();
    }
    throw new ApiError(res.status, message);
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

export function getServerRuns(id: string): Promise<ServerRuns> {
  return timed(`/api/v1/admin/servers/${encodeURIComponent(id)}`);
}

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

export function getServer(id: string): Promise<ServerDetail> {
  return request(`/api/v1/admin/servers/${id}`);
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

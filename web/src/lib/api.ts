export class DashboardApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DashboardApiError';
  }
}

export interface DashboardConfig {
  authMode: 'single' | 'multi';
  allowRegistration: boolean;
  freeMonthlyLimit: number | null;
}

export interface MeProfile {
  id: string;
  email: string;
  authMode: 'single' | 'multi';
  monthlyLimit: number | null;
  monthlyUsed: number;
  yearMonth: string;
}

export interface ProjectItem {
  id: string;
  name: string;
  telegramBotId: string;
  botUsername: string;
  botTokenMasked: string;
  status: 'active' | 'invalid_token' | 'paused';
  rateLimitPerSec: number;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface IssuedApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  rawKey: string;
}

export interface JobItem {
  id: string;
  source: 'timer' | 'cron';
  method: string;
  chatId: string;
  status:
    | 'scheduled'
    | 'queued'
    | 'processing'
    | 'sent'
    | 'failed_retryable'
    | 'failed_permanent'
    | 'blocked'
    | 'cancelled';
  attempts: number;
  runAt: string;
  lastErrorCode: number | null;
  lastErrorMessage: string | null;
  telegramMessageId: string | null;
  executedAt: string | null;
  createdAt: string;
}

export interface CronItem {
  id: string;
  name: string;
  cron: string;
  timezone: string;
  chatId: string;
  method: string;
  enabled: boolean;
  status: 'active' | 'paused' | 'deleted';
  nextRunAt: string | null;
  lastTriggeredAt: string | null;
}

export interface BroadcastItem {
  id: string;
  name: string | null;
  method: string;
  status: 'pending' | 'running' | 'completed' | 'completed_with_errors' | 'cancelled' | 'failed';
  totalCount: number;
  skippedBlockedCount: number;
  sentCount: number;
  blockedCount: number;
  failedCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  headers.set('X-Requested-With', 'tgcloud-kit');
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? (parsed as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new DashboardApiError(
      res.status,
      errObj?.code ?? `HTTP_${res.status}`,
      errObj?.message ?? res.statusText ?? 'Request failed',
    );
  }

  return parsed as T;
}

export const dashboardApi = {
  getConfig: () => apiFetch<DashboardConfig>('/api/dashboard/config'),

  register: (email: string, password: string) =>
    apiFetch<{ user: { id: string; email: string; monthlyLimit: number } }>(
      '/api/dashboard/auth/register',
      { method: 'POST', body: JSON.stringify({ email, password }) },
    ),

  loginSingle: (secret: string) =>
    apiFetch<{ user: { id: string; email: string; monthlyLimit: number } }>(
      '/api/dashboard/auth/login',
      { method: 'POST', body: JSON.stringify({ secret }) },
    ),

  loginMulti: (email: string, password: string) =>
    apiFetch<{ user: { id: string; email: string; monthlyLimit: number } }>(
      '/api/dashboard/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password }) },
    ),

  logout: () => apiFetch<{ ok: boolean }>('/api/dashboard/auth/logout', { method: 'POST' }),

  getMe: () => apiFetch<MeProfile>('/api/dashboard/me'),

  listProjects: () => apiFetch<{ items: ProjectItem[] }>('/api/dashboard/projects'),

  createProject: (body: { name: string; botToken: string; rateLimitPerSec: number }) =>
    apiFetch<{ project: ProjectItem; apiKey: IssuedApiKey }>('/api/dashboard/projects', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateProject: (
    id: string,
    body: {
      name?: string;
      botToken?: string;
      rateLimitPerSec?: number;
      status?: 'active' | 'paused';
    },
  ) =>
    apiFetch<{ project: ProjectItem }>(`/api/dashboard/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteProject: (id: string) =>
    apiFetch<{ id: string; deleted: boolean }>(`/api/dashboard/projects/${id}`, {
      method: 'DELETE',
    }),

  listApiKeys: (projectId: string) =>
    apiFetch<{ items: ApiKeyItem[] }>(`/api/dashboard/projects/${projectId}/keys`),

  createApiKey: (projectId: string, name: string) =>
    apiFetch<IssuedApiKey & { createdAt: string }>(`/api/dashboard/projects/${projectId}/keys`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  revokeApiKey: (projectId: string, keyId: string) =>
    apiFetch<{ id: string; revoked: boolean }>(
      `/api/dashboard/projects/${projectId}/keys/${keyId}`,
      { method: 'DELETE' },
    ),

  listJobs: (projectId: string, status?: string) => {
    const q = status ? `?status=${encodeURIComponent(status)}&limit=100` : '?limit=100';
    return apiFetch<{ items: JobItem[] }>(`/api/dashboard/projects/${projectId}/jobs${q}`);
  },

  cancelJob: (projectId: string, jobId: string) =>
    apiFetch<{ id: string; status: string }>(`/api/dashboard/projects/${projectId}/jobs/${jobId}`, {
      method: 'DELETE',
    }),

  listCrons: (projectId: string) =>
    apiFetch<{ items: CronItem[] }>(`/api/dashboard/projects/${projectId}/crons`),

  setCronEnabled: (projectId: string, name: string, enabled: boolean) =>
    apiFetch<{ id: string; status: string }>(
      `/api/dashboard/projects/${projectId}/crons/${encodeURIComponent(name)}`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) },
    ),

  deleteCron: (projectId: string, name: string) =>
    apiFetch<{ id: string; status: string }>(
      `/api/dashboard/projects/${projectId}/crons/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    ),

  listBroadcasts: (projectId: string) =>
    apiFetch<{ items: BroadcastItem[] }>(`/api/dashboard/projects/${projectId}/broadcasts`),

  cancelBroadcast: (projectId: string, broadcastId: string) =>
    apiFetch<{ id: string; status: string; refundedQuota: number }>(
      `/api/dashboard/projects/${projectId}/broadcasts/${broadcastId}/cancel`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  blockedChatsCsvUrl: (projectId: string) =>
    `/api/dashboard/projects/${projectId}/blocked-chats.csv`,
};

/**
 * Client for the Bizenly integration section of the owner panel.
 *
 * Two layers:
 *  - `bizenlyApi`: the owner-session admin API of the integration itself, `/admin/v1/bizenly/:appId/...`
 *    (added by the backend package of the Bizenly upgrade). Sections that need it add typed functions below.
 *  - `appsApi`: typed wrappers of the pre-existing owner endpoints under `/applications/:id/...`, used by the
 *    sections that need no new backend endpoint.
 *
 * Conventions (same as api.ts): cookie session + CSRF are handled by `api()`; a sensitive write is wrapped by the
 * caller as `await withStepUp(() => bizenlyApi.xxx(...))`; one-time secrets are shown with `SecretOnce`.
 * Never call a step-up route without `useStepUp()`.
 */
import { api, type AppCatalog, type Application, type ApplicationDetail, type Delivery, type WebhookEndpoint } from './api';

export const enc = encodeURIComponent;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Opts = { background?: boolean };

/** Typed fetch against `/admin/v1/bizenly/:appId<path>`; `path` starts with `/` (e.g. `/overview`, `/dids?limit=50`). */
export function bizenlyFetch<T>(method: Method, appId: string, path: string, body?: unknown, opts?: Opts): Promise<T> {
  return api<T>(method, `/bizenly/${enc(appId)}${path}`, body, opts);
}

export const bizenlyApi = {
  get: <T>(appId: string, path: string, opts?: Opts) => bizenlyFetch<T>('GET', appId, path, undefined, opts),
  post: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('POST', appId, path, body ?? {}),
  put: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('PUT', appId, path, body ?? {}),
  patch: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('PATCH', appId, path, body ?? {}),
  delete: <T>(appId: string, path: string, body?: unknown) => bizenlyFetch<T>('DELETE', appId, path, body),
};

// ------------------------------------------------------------------ existing owner endpoints (/applications/:id/...)

export interface CredentialCreated {
  id: string;
  clientId: string;
  clientSecret: string;
  createdAt: string;
  notice: string;
}
export interface WebhookCreated extends WebhookEndpoint {
  signingSecret: string;
  notice: string;
}
export interface WebhookRotated {
  signingSecret: string;
  previousValidUntil?: string | null;
  notice: string;
}
export interface WebhookPatch {
  url?: string;
  events?: string[];
  enabled?: boolean;
  description?: string;
}

export const appsApi = {
  list: (background = false) => api<{ applications: Application[] }>('GET', '/applications', undefined, { background }),
  get: (appId: string, background = false) => api<ApplicationDetail>('GET', `/applications/${enc(appId)}`, undefined, { background }),
  catalog: () => api<AppCatalog>('GET', '/applications/catalog'),
  createCredential: (appId: string, label?: string) => api<CredentialCreated>('POST', `/applications/${enc(appId)}/credentials`, label ? { label } : {}),
  revokeCredential: (appId: string, credentialId: string) => api<unknown>('POST', `/applications/${enc(appId)}/credentials/${enc(credentialId)}/revoke`),
  setScopes: (appId: string, scopes: string[]) => api<ApplicationDetail>('PATCH', `/applications/${enc(appId)}`, { scopes }),
  createWebhook: (appId: string, body: { url: string; events: string[]; description?: string }) => api<WebhookCreated>('POST', `/applications/${enc(appId)}/webhooks`, body),
  updateWebhook: (appId: string, webhookId: string, body: WebhookPatch) => api<WebhookEndpoint>('PATCH', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}`, body),
  deleteWebhook: (appId: string, webhookId: string) => api<unknown>('DELETE', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}`),
  testWebhook: (appId: string, webhookId: string) => api<Delivery>('POST', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/test`),
  rotateWebhook: (appId: string, webhookId: string, overlapHours: number) =>
    api<WebhookRotated>('POST', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/rotate-secret`, { overlapHours }),
  endOverlap: (appId: string, webhookId: string) => api<unknown>('POST', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/end-overlap`),
  deliveries: async (appId: string, webhookId: string) => (await api<{ deliveries: Delivery[] }>('GET', `/applications/${enc(appId)}/webhooks/${enc(webhookId)}/deliveries`)).deliveries,
};

import { apiFetch, API_BASE } from './client'
import { rememberCsrfToken } from './csrf'
import type {
  Account,
  ConnectionPage,
  ConnectionProvider,
  ConnectionStart,
  CsrfToken,
  JobSummary,
  NotificationPage,
  OAuthStart,
  PasswordChange,
  Preferences,
  PreferencesPatch,
} from './models'
import { PROVIDER_PATH } from './models'

/** Top-level navigation target of the "Google로 로그인" button (GET, login-only flow, MODULE_CONTRACTS 12.2). */
export function googleLoginStartUrl(returnTo?: string): string {
  const base = `${API_BASE}/auth/oauth/google_login/start`
  return returnTo ? `${base}?return_to=${encodeURIComponent(returnTo)}` : base
}

/** CSRF bootstrap: sets the cookie and returns the token. Call at start and again after login. */
export async function fetchCsrf(signal?: AbortSignal): Promise<void> {
  const { data } = await apiFetch<CsrfToken>('/auth/csrf', { signal })
  rememberCsrfToken(data.csrf_token)
}

export async function fetchMe(signal?: AbortSignal): Promise<Account> {
  return (await apiFetch<Account>('/auth/me', { signal })).data
}

export async function postLogin(email: string, password: string): Promise<Account> {
  return (await apiFetch<Account>('/auth/login', { method: 'POST', body: { email, password } })).data
}

export async function postLogout(): Promise<void> {
  await apiFetch('/auth/logout', { method: 'POST' })
}

export async function fetchPreferences(signal?: AbortSignal): Promise<Preferences> {
  return (await apiFetch<Preferences>('/auth/preferences', { signal })).data
}

export async function patchPreferences(patch: PreferencesPatch): Promise<Preferences> {
  return (await apiFetch<Preferences>('/auth/preferences', { method: 'PATCH', body: patch })).data
}

export async function postPassword(body: PasswordChange): Promise<void> {
  await apiFetch('/auth/password', { method: 'POST', body })
}

export async function fetchConnections(signal?: AbortSignal): Promise<ConnectionPage> {
  return (await apiFetch<ConnectionPage>('/auth/connections', { signal })).data
}

export async function startConnection(provider: ConnectionProvider, body: ConnectionStart = {}): Promise<OAuthStart> {
  return (
    await apiFetch<OAuthStart>(`/auth/connections/${PROVIDER_PATH[provider]}/start`, { method: 'POST', body })
  ).data
}

export async function deleteConnection(provider: ConnectionProvider): Promise<void> {
  await apiFetch(`/auth/connections/${PROVIDER_PATH[provider]}`, { method: 'DELETE' })
}

export async function fetchJobSummary(signal?: AbortSignal): Promise<JobSummary> {
  return (await apiFetch<JobSummary>('/jobs/summary', { signal })).data
}

export async function fetchNotifications(signal?: AbortSignal): Promise<NotificationPage> {
  return (await apiFetch<NotificationPage>('/notifications?limit=1', { signal })).data
}

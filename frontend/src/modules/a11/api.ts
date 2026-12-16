import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'

type S = components['schemas']

export type Health = S['Health']
export type LogItem = S['Log']
export type LogPage = S['LogPage']
export type BackupItem = S['Backup']
export type BackupPage = S['BackupPage']
export type NotificationItem = S['Notification']
export type NotificationPage = S['NotificationPage']
export type AccountItem = S['Account']
export type AccountPage = S['AccountPage']
export type UserPatch = S['UserPatch']

export async function runMaintenance(process: Health['processes'][number]['name']) {
  return (await apiFetch<{count:number}>('/admin/health/'+process+'/maintenance', {
    method:'POST', body:{confirm:process}
  })).data
}

export interface LogFilters {
  process?: string
  kind?: 'EVENT' | 'AUDIT'
  level?: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL'
  module?: string
  trace_id?: string
  job_id?: string
  error_code?: string
  action?: string
  from?: string
  to?: string
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const out = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') out.set(k, String(v))
  }
  const s = out.toString()
  return s ? `?${s}` : ''
}

export async function getHealth(signal?: AbortSignal): Promise<Health> {
  return (await apiFetch<Health>('/admin/health', { signal })).data
}

export async function getLogs(filters: LogFilters, cursor?: string, signal?: AbortSignal, limit = 50): Promise<LogPage> {
  return (await apiFetch<LogPage>(`/admin/logs${qs({ ...filters, cursor, limit })}`, { signal })).data
}

export async function getBackups(cursor?: string, signal?: AbortSignal): Promise<BackupPage> {
  return (await apiFetch<BackupPage>(`/admin/backups${qs({ cursor, limit: 20 })}`, { signal })).data
}

export async function getUsers(cursor?: string, signal?: AbortSignal): Promise<AccountPage> {
  return (await apiFetch<AccountPage>(`/admin/users${qs({ cursor, limit: 50 })}`, { signal })).data
}

export async function patchUser(id: string, patch: UserPatch): Promise<AccountItem> {
  return (await apiFetch<AccountItem>(`/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })).data
}

export async function getNotifications(unreadOnly: boolean, cursor?: string, signal?: AbortSignal): Promise<NotificationPage> {
  return (await apiFetch<NotificationPage>(`/notifications${qs({ cursor, limit: 20, unread: unreadOnly ? true : undefined })}`, { signal })).data
}

export async function markRead(id: string): Promise<void> {
  await apiFetch(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' })
}

export async function markAllRead(): Promise<void> {
  await apiFetch('/notifications/read-all', { method: 'POST' })
}

import { apiFetch, SLOW_TIMEOUT_MS } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'

type S = components['schemas']

export type DriveStatus = S['DriveStatus']
export type Version = S['Version']
export type VersionPage = S['VersionPage']
export type VersionDocument = S['VersionDocument']
export type DriveRemoteDocument = S['DriveRemoteDocument']
export type DocumentSnapshot = S['DocumentSnapshot']
export type Job = S['Job']
export type Post = S['Post']

export async function getDriveStatus(opts: { postId?: string; probe?: boolean } = {}, signal?: AbortSignal): Promise<DriveStatus> {
  const sp = new URLSearchParams()
  if (opts.postId) sp.set('post_id', opts.postId)
  if (opts.probe) sp.set('probe', 'true')
  const qs = sp.toString()
  return (await apiFetch<DriveStatus>(`/storage/drive/status${qs ? `?${qs}` : ''}`, { signal, timeoutMs: opts.probe ? SLOW_TIMEOUT_MS : undefined })).data
}

export async function putDriveFolder(body: { name: string; recreate: boolean }): Promise<DriveStatus> {
  return (await apiFetch<DriveStatus>('/storage/drive/folder', { method: 'PUT', body, timeoutMs: SLOW_TIMEOUT_MS })).data
}

/** Minimal post read for page headers (A05 never imports another module's files). */
export async function getPostHead(id: string, signal?: AbortSignal): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${encodeURIComponent(id)}`, { signal })).data
}

export async function listVersions(postId: string, cursor?: string, signal?: AbortSignal): Promise<VersionPage> {
  const sp = new URLSearchParams({ limit: '20' })
  if (cursor) sp.set('cursor', cursor)
  return (await apiFetch<VersionPage>(`/posts/${encodeURIComponent(postId)}/versions?${sp.toString()}`, { signal })).data
}

export async function getVersion(postId: string, revision: number, signal?: AbortSignal): Promise<VersionDocument> {
  return (await apiFetch<VersionDocument>(`/posts/${encodeURIComponent(postId)}/versions/${revision}`, { signal, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function markVersion(postId: string, body: { revision: number; note?: string; idempotency_key: string }): Promise<Job> {
  return (await apiFetch<Job>(`/posts/${encodeURIComponent(postId)}/versions`, { method: 'POST', body, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function restoreVersion(
  postId: string,
  revision: number,
  body: { base_revision: number; preserve_current: boolean; idempotency_key: string },
): Promise<Job> {
  return (await apiFetch<Job>(`/posts/${encodeURIComponent(postId)}/versions/${revision}/restore`, { method: 'POST', body, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function getRemote(postId: string, signal?: AbortSignal): Promise<DriveRemoteDocument> {
  return (await apiFetch<DriveRemoteDocument>(`/posts/${encodeURIComponent(postId)}/drive/remote`, { signal, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function getDocument(postId: string, signal?: AbortSignal): Promise<DocumentSnapshot> {
  return (await apiFetch<DocumentSnapshot>(`/posts/${encodeURIComponent(postId)}/document`, { signal, timeoutMs: SLOW_TIMEOUT_MS })).data
}

import { apiFetch, SLOW_TIMEOUT_MS } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'

type S = components['schemas']

export type PublishSettings = S['PublishSettings']
export type PublishSettingsWrite = S['PublishSettingsWrite']
export type PublishDestination = S['PublishDestination']
export type RepositoryPage = S['RepositoryPage']
export type Repository = S['Repository']
export type PublishPreview = S['PublishPreview']
export type PublishStatus = S['PublishStatus']
export type PublishSummary = S['PublishSummary']
export type PublishEvent = S['PublishEvent']
export type PublishEventPage = S['PublishEventPage']
export type PublishRemoteFile = S['PublishRemoteFile']
export type Job = S['Job']
export type Post = S['Post']

const enc = encodeURIComponent

export async function getSettings(signal?: AbortSignal): Promise<PublishSettings> {
  return (await apiFetch<PublishSettings>('/publish/settings', { signal })).data
}

export async function putSettings(body: PublishSettingsWrite): Promise<PublishSettings> {
  return (await apiFetch<PublishSettings>('/publish/settings', { method: 'PUT', body })).data
}

export async function listRepositories(cursor?: string, signal?: AbortSignal): Promise<RepositoryPage> {
  const sp = new URLSearchParams({ limit: '50' })
  if (cursor) sp.set('cursor', cursor)
  return (await apiFetch<RepositoryPage>(`/publish/repositories?${sp.toString()}`, { signal, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function createPreview(body: { post_id: string; revision: number }): Promise<PublishPreview> {
  return (await apiFetch<PublishPreview>('/publish/previews', { method: 'POST', body, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function getStatus(postId: string, signal?: AbortSignal): Promise<PublishStatus> {
  return (await apiFetch<PublishStatus>(`/publish/status?post_id=${enc(postId)}`, { signal })).data
}

export async function refreshStatus(body: { post_id: string; destination_id?: string }): Promise<PublishStatus> {
  return (await apiFetch<PublishStatus>('/publish/status/refresh', { method: 'POST', body, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function getSummary(signal?: AbortSignal): Promise<PublishSummary> {
  return (await apiFetch<PublishSummary>('/publish/summary', { signal })).data
}

export async function getHistory(opts: { cursor?: string; postId?: string }, signal?: AbortSignal): Promise<PublishEventPage> {
  const sp = new URLSearchParams({ limit: '50' })
  if (opts.cursor) sp.set('cursor', opts.cursor)
  if (opts.postId) sp.set('post_id', opts.postId)
  return (await apiFetch<PublishEventPage>(`/publish/history?${sp.toString()}`, { signal })).data
}

export async function getRemote(postId: string, destinationId?: string, signal?: AbortSignal): Promise<PublishRemoteFile> {
  const sp = new URLSearchParams({ post_id: postId })
  if (destinationId) sp.set('destination_id', destinationId)
  return (await apiFetch<PublishRemoteFile>(`/publish/remote?${sp.toString()}`, { signal, timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function getPostHead(id: string, signal?: AbortSignal): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${enc(id)}`, { signal })).data
}

export async function submitPublish(body: {
  post_id: string
  revision: number
  destination_id: string
  approved_preview_hash: string
  approved_asset_ids: string[]
  idempotency_key: string
}): Promise<Job> {
  return (await apiFetch<Job>('/jobs', { method: 'POST', body: { kind: 'GITHUB_PUBLISH', ...body } })).data
}

export async function submitUnpublish(body: {
  post_id: string
  destination_id: string
  approved_paths: string[]
  idempotency_key: string
}): Promise<Job> {
  return (await apiFetch<Job>('/jobs', { method: 'POST', body: { kind: 'GITHUB_UNPUBLISH', ...body } })).data
}

export type PostPickerPage = S['PostPage']

/** Posts the publish picker lists (own call: modules never import each other). Trash is excluded server-side by default. */
export async function listPostsForPicker(opts: { q?: string; cursor?: string }, signal?: AbortSignal): Promise<PostPickerPage> {
  const sp = new URLSearchParams({ limit: '20', sort: opts.q ? 'RELEVANCE' : 'UPDATED_DESC' })
  if (opts.q) sp.set('q', opts.q)
  if (opts.cursor) sp.set('cursor', opts.cursor)
  return (await apiFetch<PostPickerPage>(`/posts?${sp.toString()}`, { signal })).data
}

export async function getJob(id: string, signal?: AbortSignal): Promise<Job> {
  return (await apiFetch<Job>(`/jobs/${enc(id)}`, { signal })).data
}

// Network calls of the editor (MODULE_CONTRACTS.md 16 header). Conversion is local (@aibw/converter), never POST /convert.
import { API_BASE, ApiError, apiFetch, refreshCsrfToken, SLOW_TIMEOUT_MS } from '../../shared/api/client'
import { readCsrfToken } from '../../shared/api/csrf'
import type { components } from '../../shared/api/schema'
import type { Document } from './model'

type S = components['schemas']
export type Post = S['Post']
export type DraftAck = S['DraftAck']
export type DocumentSnapshot = Omit<S['DocumentSnapshot'], 'document'> & { document: Document }
export type Asset = S['Asset']
export type DriveStatus = S['DriveStatus']
export type PublishStatus = S['PublishStatus']
export type Reference = S['Reference']

const enc = encodeURIComponent

export async function getPost(id: string, signal?: AbortSignal): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${enc(id)}`, { signal })).data
}

export async function getDocument(id: string, opts: { recheck?: boolean } = {}, signal?: AbortSignal): Promise<DocumentSnapshot> {
  const qs = opts.recheck ? '?recheck=true' : ''
  return (await apiFetch<DocumentSnapshot>(`/posts/${enc(id)}/document${qs}`, { signal, timeoutMs: opts.recheck ? SLOW_TIMEOUT_MS : undefined })).data
}

export async function createPost(body: { title: string; idempotency_key: string }): Promise<Post> {
  return (await apiFetch<Post>('/posts', { method: 'POST', body })).data
}

export async function patchTitle(id: string, title: string, baseRevision: number): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${enc(id)}`, { method: 'PATCH', body: { title, base_revision: baseRevision } })).data
}

export async function putDraft(id: string, body: { base_revision: number; document: Document; idempotency_key: string }): Promise<DraftAck> {
  return (await apiFetch<DraftAck>(`/posts/${enc(id)}/draft`, { method: 'PUT', body })).data
}

export async function getDriveStatus(postId: string, signal?: AbortSignal): Promise<DriveStatus> {
  return (await apiFetch<DriveStatus>(`/storage/drive/status?post_id=${enc(postId)}`, { signal })).data
}

export async function createJob(body: { kind: 'DRIVE_SYNC' | 'VERSION_PRESERVE'; idempotency_key: string; post_id: string; revision: number; content_hash?: string }): Promise<unknown> {
  return (await apiFetch('/jobs', { method: 'POST', body })).data
}

export async function preserveVersion(postId: string, body: { revision: number; idempotency_key: string; note?: string }): Promise<unknown> {
  return (await apiFetch(`/posts/${enc(postId)}/versions`, { method: 'POST', body })).data
}

export async function getPublishStatus(postId: string, signal?: AbortSignal): Promise<PublishStatus | null> {
  try {
    return (await apiFetch<PublishStatus>(`/publish/status?post_id=${enc(postId)}`, { signal })).data
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

export async function listAssets(kind: 'IMAGE' | 'FILE', signal?: AbortSignal): Promise<Asset[]> {
  return (await apiFetch<S['AssetPage']>(`/assets?kind=${kind}&limit=50`, { signal })).data.items
}

export async function listPostReferences(postId: string, signal?: AbortSignal): Promise<Reference[]> {
  return (await apiFetch<S['ReferencePage']>(`/posts/${enc(postId)}/references?limit=100`, { signal })).data.items
}

export async function listReferences(signal?: AbortSignal): Promise<Reference[]> {
  return (await apiFetch<S['ReferencePage']>('/references?limit=50', { signal })).data.items
}

export async function linkReference(postId: string, referenceId: string): Promise<void> {
  await apiFetch(`/posts/${enc(postId)}/references`, { method: 'POST', body: { reference_id: referenceId } })
}

export async function unlinkReference(postId: string, referenceId: string): Promise<void> {
  await apiFetch(`/posts/${enc(postId)}/references/${enc(referenceId)}`, { method: 'DELETE' })
}

/** POST /assets (multipart, field "file"). apiFetch only sends JSON, so this builds the request itself. */
export async function uploadAsset(file: File, signal?: AbortSignal): Promise<Asset> {
  try {
    return await uploadAssetOnce(file, signal)
  } catch (err) {
    // Same rule as apiFetch (12.1): a rotated or missing CSRF token gets one fresh token and one more try.
    if (!(err instanceof ApiError && err.code === 'CSRF_FAILED')) throw err
    await refreshCsrfToken(signal)
    return uploadAssetOnce(file, signal)
  }
}

async function uploadAssetOnce(file: File, signal?: AbortSignal): Promise<Asset> {
  const form = new FormData()
  form.append('file', file, file.name)
  const headers = new Headers({ Accept: 'application/json' })
  const token = readCsrfToken()
  if (token) headers.set('X-CSRFToken', token)
  let response: Response
  try {
    response = await fetch(`${API_BASE}/assets`, { method: 'POST', body: form, headers, credentials: 'same-origin', signal })
  } catch {
    throw new ApiError({ status: 0, code: 'NETWORK_ERROR', message: '서버에 연결하지 못했습니다.', retryable: true })
  }
  let json: unknown = null
  try {
    json = JSON.parse(await response.text())
  } catch {
    json = null
  }
  if (response.ok && json && typeof json === 'object') return json as Asset
  const body = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>
  throw new ApiError({
    status: response.status,
    code: typeof body.code === 'string' ? body.code : 'UNEXPECTED_RESPONSE',
    message: typeof body.message === 'string' ? body.message : '서버 응답을 해석하지 못했습니다.',
    retryable: body.retryable === true,
    details: body.details && typeof body.details === 'object' ? (body.details as Record<string, unknown>) : null,
  })
}

export function assetUrl(assetId: string): string {
  return `${API_BASE}/assets/${assetId}/download`
}

export function newKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`
}

// ---- category and tags of one post (flag fields: PATCH /posts/{id} needs no base_revision) ----

export type Category = S['Category']
export type Tag = S['Tag']

async function listAll<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = []
  let cursor: string | null = null
  for (let i = 0; i < 30; i += 1) {
    const qs: string = `?limit=100${cursor ? `&cursor=${enc(cursor)}` : ''}`
    const res: { data: { items: T[]; next_cursor: string | null } } = await apiFetch(`${path}${qs}`, { signal })
    items.push(...res.data.items)
    cursor = res.data.next_cursor
    if (!cursor) break
  }
  return items
}

export const listCategories = (signal?: AbortSignal) => listAll<Category>('/categories', signal)
export const listTags = (signal?: AbortSignal) => listAll<Tag>('/tags', signal)

export async function createTag(name: string): Promise<Tag> {
  return (await apiFetch<Tag>('/tags', { method: 'POST', body: { name } })).data
}

export async function patchPostMeta(id: string, body: { category_id?: string | null; tag_ids?: string[] }): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${enc(id)}`, { method: 'PATCH', body })).data
}

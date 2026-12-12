import { ApiError, API_BASE, apiFetch, refreshCsrfToken, SLOW_TIMEOUT_MS } from '../../shared/api/client'
import { readCsrfToken } from '../../shared/api/csrf'
import type { components } from '../../shared/api/schema'

type S = components['schemas']

export type Asset = S['Asset']
export type AssetPage = S['AssetPage']
export type AssetUsage = S['AssetUsage']
export type Reference = S['Reference']
export type ReferencePage = S['ReferencePage']
export type ReferenceType = Reference['type']
export type AssetKind = Asset['kind']
export type AssetState = Asset['state']

export interface AssetFilters {
  kind?: AssetKind
  q?: string
  trashed?: boolean
  unused?: boolean
}

export interface ReferenceFilters {
  q?: string
  type?: ReferenceType
}

/** Body of POST /references (ReferenceWrite). Exactly one target field matches `type`. */
export interface ReferenceCreateBody {
  type: ReferenceType
  title: string
  asset_id?: string
  url?: string
  drive_file_id?: string
  source?: string
  author?: string
  note?: string
}

export interface ReferencePatchBody {
  title?: string
  url?: string
  source?: string
  author?: string
  note?: string
}

export const PAGE_LIMIT = 24

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && v !== false) sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

const enc = encodeURIComponent

export function assetDownloadUrl(id: string, disposition?: 'inline' | 'attachment'): string {
  return `${API_BASE}/assets/${enc(id)}/download${disposition ? `?disposition=${disposition}` : ''}`
}

export async function listAssets(filters: AssetFilters, cursor?: string | null, signal?: AbortSignal): Promise<AssetPage> {
  const qs = query({ ...filters, cursor, limit: PAGE_LIMIT })
  return (await apiFetch<AssetPage>(`/assets${qs}`, { signal })).data
}

export async function getAsset(id: string, signal?: AbortSignal): Promise<Asset> {
  return (await apiFetch<Asset>(`/assets/${enc(id)}`, { signal })).data
}

export async function getAssetUsage(id: string, signal?: AbortSignal): Promise<AssetUsage> {
  return (await apiFetch<AssetUsage>(`/assets/${enc(id)}/usage`, { signal })).data
}

export async function renameAsset(id: string, title: string): Promise<Asset> {
  return (await apiFetch<Asset>(`/assets/${enc(id)}`, { method: 'PATCH', body: { title } })).data
}

export async function trashAsset(id: string): Promise<void> {
  await apiFetch(`/assets/${enc(id)}`, { method: 'DELETE' })
}

export async function restoreAsset(id: string): Promise<Asset> {
  return (await apiFetch<Asset>(`/assets/${enc(id)}/restore`, { method: 'POST', timeoutMs: SLOW_TIMEOUT_MS })).data
}

export async function deleteAssetPermanently(id: string): Promise<void> {
  await apiFetch(`/assets/${enc(id)}?permanent=true`, { method: 'DELETE', timeoutMs: SLOW_TIMEOUT_MS })
}

export interface UploadResult {
  asset: Asset
  /** 200 = identical bytes were already stored, 202 = stored now (Drive copy follows in the background). */
  status: number
}

function parseErrorBody(text: string, status: number, traceHeader: string | null): ApiError {
  try {
    const json = JSON.parse(text) as Record<string, unknown>
    if (typeof json.code === 'string' && typeof json.message === 'string') {
      return new ApiError({
        status,
        code: json.code,
        message: json.message,
        traceId: typeof json.trace_id === 'string' ? json.trace_id : traceHeader,
        retryable: json.retryable === true,
        details: typeof json.details === 'object' && json.details !== null ? (json.details as Record<string, unknown>) : null,
      })
    }
  } catch {
    // fall through
  }
  if (status === 413) return new ApiError({ status, code: 'A06_FILE_TOO_LARGE', message: '파일이 너무 큽니다.' })
  if (status === 502 || status === 503 || status === 504) {
    return new ApiError({ status, code: 'SERVER_UNREACHABLE', message: '서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.', retryable: true })
  }
  return new ApiError({ status, code: 'UNEXPECTED_RESPONSE', message: '서버 응답을 해석하지 못했습니다.' })
}

/** Multipart upload through XMLHttpRequest (fetch has no upload progress). Field name is `file` (15.2). */
export async function uploadAsset(file: File, opts: { title?: string; onProgress?: (fraction: number) => void; signal?: AbortSignal } = {}): Promise<UploadResult> {
  try {
    return await uploadAssetOnce(file, opts)
  } catch (err) {
    // Same rule as apiFetch (12.1): a rotated or missing CSRF token gets one fresh token and one more try.
    if (!(err instanceof ApiError && err.code === 'CSRF_FAILED')) throw err
    await refreshCsrfToken(opts.signal)
    return uploadAssetOnce(file, opts)
  }
}

function uploadAssetOnce(file: File, opts: { title?: string; onProgress?: (fraction: number) => void; signal?: AbortSignal }): Promise<UploadResult> {
  return new Promise<UploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${API_BASE}/assets`)
    xhr.withCredentials = true
    xhr.timeout = 10 * 60 * 1000
    xhr.setRequestHeader('Accept', 'application/json')
    const token = readCsrfToken()
    if (token) xhr.setRequestHeader('X-CSRFToken', token)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(1, e.loaded / e.total))
    }
    xhr.onload = () => {
      const text = xhr.responseText ?? ''
      if (xhr.status === 200 || xhr.status === 202) {
        try {
          resolve({ asset: JSON.parse(text) as Asset, status: xhr.status })
          return
        } catch {
          reject(new ApiError({ status: xhr.status, code: 'UNEXPECTED_RESPONSE', message: '서버 응답을 해석하지 못했습니다.' }))
          return
        }
      }
      reject(parseErrorBody(text, xhr.status, xhr.getResponseHeader('X-Trace-Id')))
    }
    xhr.onerror = () => reject(new ApiError({ status: 0, code: 'NETWORK_ERROR', message: '서버에 연결하지 못했습니다.', retryable: true }))
    xhr.ontimeout = () => reject(new ApiError({ status: 0, code: 'TIMEOUT', message: '서버 응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.', retryable: true }))
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'))
    opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    const form = new FormData()
    form.append('file', file)
    if (opts.title) form.append('title', opts.title)
    xhr.send(form)
  })
}

export async function listReferences(filters: ReferenceFilters, cursor?: string | null, signal?: AbortSignal): Promise<ReferencePage> {
  const qs = query({ ...filters, cursor, limit: PAGE_LIMIT })
  return (await apiFetch<ReferencePage>(`/references${qs}`, { signal })).data
}

export async function getReference(id: string, signal?: AbortSignal): Promise<Reference> {
  return (await apiFetch<Reference>(`/references/${enc(id)}`, { signal })).data
}

export async function createReference(body: ReferenceCreateBody): Promise<Reference> {
  return (await apiFetch<Reference>('/references', { method: 'POST', body })).data
}

export async function patchReference(id: string, body: ReferencePatchBody): Promise<Reference> {
  return (await apiFetch<Reference>(`/references/${enc(id)}`, { method: 'PATCH', body })).data
}

export async function deleteReference(id: string): Promise<void> {
  await apiFetch(`/references/${enc(id)}`, { method: 'DELETE' })
}

export async function listPostReferences(postId: string, cursor?: string | null, signal?: AbortSignal): Promise<ReferencePage> {
  const qs = query({ cursor, limit: 100 })
  return (await apiFetch<ReferencePage>(`/posts/${enc(postId)}/references${qs}`, { signal })).data
}

export async function linkReference(postId: string, referenceId: string): Promise<void> {
  await apiFetch(`/posts/${enc(postId)}/references`, { method: 'POST', body: { reference_id: referenceId } })
}

export async function unlinkReference(postId: string, referenceId: string): Promise<void> {
  await apiFetch(`/posts/${enc(postId)}/references/${enc(referenceId)}`, { method: 'DELETE' })
}

/** Only the title is needed here; A03 owns the post screens. */
export async function getPostTitle(postId: string, signal?: AbortSignal): Promise<{ id: string; title: string; trashed: boolean }> {
  const { data } = await apiFetch<{ id: string; title: string; trashed: boolean }>(`/posts/${enc(postId)}`, { signal })
  return { id: data.id, title: data.title, trashed: data.trashed }
}

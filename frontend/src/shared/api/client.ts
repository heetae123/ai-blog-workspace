import { readCsrfToken, rememberCsrfToken } from './csrf'
import type { ApiErrorBody, ServiceHealth } from './types'

export const API_BASE = '/api/v1'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const PROXY_GATEWAY_STATUSES = new Set([502, 503, 504])
/** Client-side cap so a hung request never leaves the UI loading forever. */
export const DEFAULT_TIMEOUT_MS = 10_000
/** For calls the server answers synchronously after slow external work (Drive, GitHub, large documents); nginx allows 120 s. */
export const SLOW_TIMEOUT_MS = 120_000

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly traceId: string | null
  readonly retryable: boolean
  readonly details: Record<string, unknown> | null
  /** Parsed Retry-After header (seconds) when the server sent one, otherwise null. */
  readonly retryAfterSeconds: number | null

  constructor(init: {
    status: number
    code: string
    message: string
    traceId?: string | null
    retryable?: boolean
    details?: Record<string, unknown> | null
    retryAfterSeconds?: number | null
  }) {
    super(init.message)
    this.name = 'ApiError'
    this.status = init.status
    this.code = init.code
    this.traceId = init.traceId ?? null
    this.retryable = init.retryable ?? false
    this.details = init.details ?? null
    this.retryAfterSeconds = init.retryAfterSeconds ?? null
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isErrorBody(v: unknown): v is ApiErrorBody {
  return (
    isRecord(v) &&
    typeof v.code === 'string' &&
    typeof v.message === 'string' &&
    typeof v.trace_id === 'string' &&
    typeof v.retryable === 'boolean'
  )
}

function parseRetryAfter(value: string | null): number | null {
  if (value === null) return null
  const n = Number(value.trim())
  return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : null
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body' | 'credentials'> {
  body?: unknown
  /** Statuses (besides 2xx) that are returned as normal results. */
  acceptStatuses?: number[]
  /** Request timeout in ms (default DEFAULT_TIMEOUT_MS). */
  timeoutMs?: number
  /** On 403 CSRF_FAILED for an unsafe method, fetch a fresh token (GET /auth/csrf) and retry once. Default true. */
  csrfRetry?: boolean
}

export interface ApiResult<T> {
  data: T
  status: number
}

/**
 * JSON API request. An unsafe request that fails with CSRF_FAILED (token missing or rotated, e.g. after a
 * login in another tab) gets one fresh token from GET /auth/csrf and is sent once more (MODULE_CONTRACTS 12.1).
 */
export async function apiFetch<T = unknown>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<ApiResult<T>> {
  const { csrfRetry = true, ...rest } = options
  const method = (rest.method ?? 'GET').toUpperCase()
  try {
    return await apiFetchOnce<T>(path, rest)
  } catch (err) {
    const retry = csrfRetry && UNSAFE_METHODS.has(method) && err instanceof ApiError && err.code === 'CSRF_FAILED'
    if (!retry) throw err
    await refreshCsrfToken(rest.signal ?? undefined)
    return apiFetchOnce<T>(path, rest)
  }
}

/** GET /auth/csrf and remember the token. Used by every unsafe request that retries once after CSRF_FAILED (12.1). */
export async function refreshCsrfToken(signal?: AbortSignal): Promise<void> {
  const { data } = await apiFetchOnce<{ csrf_token: string }>('/auth/csrf', { signal })
  rememberCsrfToken(data.csrf_token)
}

async function apiFetchOnce<T = unknown>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<ApiResult<T>> {
  const {
    body,
    acceptStatuses = [],
    timeoutMs = DEFAULT_TIMEOUT_MS,
    headers: extraHeaders,
    signal: callerSignal,
    ...rest
  } = options
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal
  const method = (rest.method ?? 'GET').toUpperCase()
  const headers = new Headers(extraHeaders)
  headers.set('Accept', 'application/json')

  let payload: BodyInit | undefined
  if (body !== undefined) {
    payload = JSON.stringify(body)
    headers.set('Content-Type', 'application/json')
  }
  if (UNSAFE_METHODS.has(method)) {
    const token = readCsrfToken()
    if (token) headers.set('X-CSRFToken', token)
  }

  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...rest,
      method,
      headers,
      body: payload,
      credentials: 'same-origin',
      // The address of the page can hold what somebody asks or looks for (?q=). The web server would write it to its
      // error log. Origin, which the CSRF check needs, is sent all the same.
      referrerPolicy: 'no-referrer',
      signal,
    })
  } catch (err) {
    if (timeoutSignal.aborted && !callerSignal?.aborted) {
      throw new ApiError({
        status: 0,
        code: 'TIMEOUT',
        message: '서버 응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.',
        retryable: true,
      })
    }
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: '서버에 연결하지 못했습니다.',
      retryable: true,
    })
  }

  // Read as text once so "empty" and "invalid JSON" can be told apart.
  let text = ''
  try {
    text = await response.text()
  } catch {
    text = ''
  }
  let json: unknown = undefined
  let parsed = false
  if (text.trim() !== '') {
    try {
      json = JSON.parse(text)
      parsed = true
    } catch {
      parsed = false
    }
  }

  if (response.ok) {
    if (parsed) return { data: json as T, status: response.status }
    if (text.trim() === '') {
      return { data: undefined as T, status: response.status }
    }
    throw new ApiError({
      status: response.status,
      code: 'UNEXPECTED_RESPONSE',
      message: '서버 응답을 해석하지 못했습니다.',
      traceId: response.headers.get('X-Trace-Id'),
    })
  }
  if (acceptStatuses.includes(response.status) && parsed) {
    return { data: json as T, status: response.status }
  }

  const headerTrace = response.headers.get('X-Trace-Id')
  const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'))
  if (parsed && isErrorBody(json)) {
    throw new ApiError({
      status: response.status,
      code: json.code,
      message: json.message,
      traceId: json.trace_id || headerTrace,
      retryable: json.retryable,
      details: isRecord(json.details) ? json.details : null,
      retryAfterSeconds,
    })
  }
  if (PROXY_GATEWAY_STATUSES.has(response.status)) {
    // The proxy answered for a backend that is down or restarting (no app Error body).
    throw new ApiError({
      status: response.status,
      code: 'SERVER_UNREACHABLE',
      message: '서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.',
      traceId: headerTrace,
      retryable: true,
    })
  }
  throw new ApiError({
    status: response.status,
    code: 'UNEXPECTED_RESPONSE',
    message: '서버 응답을 해석하지 못했습니다.',
    traceId: headerTrace,
    retryable: false,
  })
}

function isServiceHealth(v: unknown): v is ServiceHealth {
  return (
    isRecord(v) &&
    (v.status === 'OK' || v.status === 'DEGRADED') &&
    (v.db === 'OK' || v.db === 'FAILED') &&
    (v.environment === 'TEST' || v.environment === 'STAGING' || v.environment === 'PROD') &&
    typeof v.version === 'string' &&
    typeof v.checked_at === 'string'
  )
}

export interface HealthResult {
  health: ServiceHealth
  httpStatus: number
}

/** 200 (OK) and 503 (DEGRADED) are both valid health results. */
export async function getHealth(signal?: AbortSignal): Promise<HealthResult> {
  const res = await apiFetch<unknown>('/health', { signal, acceptStatuses: [503] })
  if (!isServiceHealth(res.data)) {
    throw new ApiError({
      status: res.status,
      code: 'UNEXPECTED_RESPONSE',
      message: '서버 응답을 해석하지 못했습니다.',
    })
  }
  return { health: res.data, httpStatus: res.status }
}

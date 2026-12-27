import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiFetch, getHealth } from './client'
import { rememberCsrfToken } from './csrf'

const health = {
  status: 'OK',
  db: 'OK',
  environment: 'TEST',
  version: '0.1.0',
  checked_at: '2026-12-12T00:00:00Z',
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

describe('api client', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    document.cookie = 'aibw_test_csrftoken=tok123; path=/'
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    rememberCsrfToken(null)
    document.cookie = 'aibw_test_csrftoken=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'
  })

  it('A10-R01 CSRF_FAILED on an unsafe request refreshes the token from GET /auth/csrf and retries once', async () => {
    const err = { code: 'CSRF_FAILED', message: 'csrf', trace_id: 't', retryable: false }
    fetchMock
      .mockImplementationOnce(() => Promise.resolve(json(err, 403)))
      .mockImplementationOnce(() => Promise.resolve(json({ csrf_token: 'fresh-token' })))
      .mockImplementationOnce(() => Promise.resolve(json({ ok: true })))
    const { data } = await apiFetch('/posts', { method: 'POST', body: { a: 1 } })
    expect(data).toEqual({ ok: true })
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(['/api/v1/posts', '/api/v1/auth/csrf', '/api/v1/posts'])
    expect(((fetchMock.mock.calls[2][1] as RequestInit).headers as Headers).get('X-CSRFToken')).toBe('fresh-token')
  })

  it('A10-R01 a second CSRF_FAILED is reported, and GET requests are never retried', async () => {
    const err = { code: 'CSRF_FAILED', message: 'csrf', trace_id: 't', retryable: false }
    fetchMock.mockImplementation((url: string) => Promise.resolve(String(url).endsWith('/auth/csrf') ? json({ csrf_token: 'x' }) : json(err, 403)))
    await expect(apiFetch('/posts', { method: 'POST', body: {} })).rejects.toMatchObject({ code: 'CSRF_FAILED' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    fetchMock.mockClear()
    await expect(apiFetch('/posts')).rejects.toBeInstanceOf(ApiError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sends X-CSRFToken on POST but not on GET', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json({ ok: true })))
    await apiFetch('/x', { method: 'POST', body: { a: 1 } })
    await apiFetch('/x')
    const post = fetchMock.mock.calls[0][1] as RequestInit
    const get = fetchMock.mock.calls[1][1] as RequestInit
    const postHeaders = post.headers as Headers
    expect(postHeaders.get('X-CSRFToken')).toBe('tok123')
    expect(postHeaders.get('Content-Type')).toBe('application/json')
    expect(post.credentials).toBe('same-origin')
    // What somebody asks or looks for stands in the address of the page, which must not reach the server's logs.
    expect(fetchMock.mock.calls.map((c) => (c[1] as RequestInit).referrerPolicy)).toEqual(['no-referrer', 'no-referrer'])
    expect((get.headers as Headers).has('X-CSRFToken')).toBe(false)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/x')
  })

  it('maps an Error body to ApiError', async () => {
    fetchMock.mockResolvedValue(
      json(
        { code: 'FORBIDDEN', message: '권한이 없습니다.', trace_id: 'tr-1', retryable: false, details: { a: 1 } },
        403,
      ),
    )
    const err = await apiFetch('/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    const e = err as ApiError
    expect(e).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: '권한이 없습니다.',
      traceId: 'tr-1',
      retryable: false,
      details: { a: 1 },
    })
  })

  it('maps a proxy 502 page (backend down) to retryable SERVER_UNREACHABLE', async () => {
    fetchMock.mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502, headers: { 'X-Trace-Id': 'hdr-9' } }))
    const e = (await apiFetch('/x').catch((x: unknown) => x)) as ApiError
    expect(e.code).toBe('SERVER_UNREACHABLE')
    expect(e.message).toBe('서버가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.')
    expect(e.status).toBe(502)
    expect(e.retryable).toBe(true)
    expect(e.traceId).toBe('hdr-9')
  })

  it('maps other non-JSON errors to UNEXPECTED_RESPONSE', async () => {
    fetchMock.mockResolvedValue(new Response('oops', { status: 500, headers: { 'X-Trace-Id': 'hdr-10' } }))
    const e = (await apiFetch('/x').catch((x: unknown) => x)) as ApiError
    expect(e.code).toBe('UNEXPECTED_RESPONSE')
    expect(e.message).toBe('서버 응답을 해석하지 못했습니다.')
    expect(e.traceId).toBe('hdr-10')
  })

  it('maps a hung request to retryable TIMEOUT', async () => {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')))
        }),
    )
    const e = (await apiFetch('/x', { timeoutMs: 20 }).catch((x: unknown) => x)) as ApiError
    expect(e.code).toBe('TIMEOUT')
    expect(e.retryable).toBe(true)
  })

  it('returns undefined data for 204', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await apiFetch('/x', { method: 'DELETE' })).toEqual({ data: undefined, status: 204 })
  })

  it('rejects a 200 with a non-JSON body as UNEXPECTED_RESPONSE', async () => {
    fetchMock.mockResolvedValue(new Response('<html>hi</html>', { status: 200 }))
    await expect(apiFetch('/x')).rejects.toMatchObject({ code: 'UNEXPECTED_RESPONSE', status: 200 })
  })

  it('returns parsed data for a 200 JSON body', async () => {
    fetchMock.mockResolvedValue(json({ a: 1 }))
    expect(await apiFetch('/x')).toEqual({ data: { a: 1 }, status: 200 })
  })

  it('maps fetch rejection to NETWORK_ERROR', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const e = (await apiFetch('/x').catch((x: unknown) => x)) as ApiError
    expect(e).toMatchObject({ status: 0, code: 'NETWORK_ERROR', message: '서버에 연결하지 못했습니다.', retryable: true })
  })

  it('getHealth returns 200 and 503 DEGRADED as results', async () => {
    fetchMock.mockResolvedValueOnce(json(health, 200))
    expect(await getHealth()).toEqual({ health, httpStatus: 200 })
    const degraded = { ...health, status: 'DEGRADED', db: 'FAILED' }
    fetchMock.mockResolvedValueOnce(json(degraded, 503))
    expect(await getHealth()).toEqual({ health: degraded, httpStatus: 503 })
  })

  it('getHealth rejects a malformed body', async () => {
    fetchMock.mockResolvedValue(json({ status: 'WEIRD' }, 200))
    await expect(getHealth()).rejects.toMatchObject({ code: 'UNEXPECTED_RESPONSE' })
  })

  it('getHealth surfaces other statuses as errors', async () => {
    fetchMock.mockResolvedValue(
      json({ code: 'INTERNAL', message: '서버 오류', trace_id: 't', retryable: true }, 500),
    )
    await expect(getHealth()).rejects.toMatchObject({ status: 500, code: 'INTERNAL' })
  })
})

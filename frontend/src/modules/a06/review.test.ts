import { afterEach, describe, expect, it, vi } from 'vitest'
import { rememberCsrfToken } from '../../shared/api/csrf'
import { errorBody, installFakeApi } from '../../test/harness'
import { uploadAsset } from './api'

class Xhr {
  static all: Xhr[] = []
  upload = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeout: (() => void) | null = null
  onabort: (() => void) | null = null
  status = 0
  responseText = ''
  token = ''
  open() {}
  setRequestHeader(k: string, v: string) {
    if (k === 'X-CSRFToken') this.token = v
  }
  getResponseHeader() {
    return null
  }
  abort() {}
  send() {
    Xhr.all.push(this)
    queueMicrotask(() => {
      if (this.token === 'fresh') {
        this.status = 202
        this.responseText = JSON.stringify({ id: 'a1' })
      } else {
        this.status = 403
        this.responseText = JSON.stringify(errorBody('CSRF_FAILED', 'csrf'))
      }
      this.onload?.()
    })
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  Xhr.all = []
})

describe('A06-R05 multipart upload CSRF retry', () => {
  it('A06-R05 a CSRF_FAILED answer fetches GET /auth/csrf, remembers the token and retries once', async () => {
    const api = installFakeApi({ 'GET /auth/csrf': { body: { csrf_token: 'fresh', header_name: 'X-CSRFToken' } } })
    vi.stubGlobal('XMLHttpRequest', Xhr)
    rememberCsrfToken('stale')
    const res = await uploadAsset(new File(['x'], 'a.png'))
    expect(res.status).toBe(202)
    expect(Xhr.all).toHaveLength(2)
    expect(api.count('GET /auth/csrf')).toBe(1)
  })

  it('A06-R05 another failure is not retried', async () => {
    installFakeApi({ 'GET /auth/csrf': { body: { csrf_token: 'still-bad', header_name: 'X-CSRFToken' } } })
    vi.stubGlobal('XMLHttpRequest', Xhr)
    rememberCsrfToken('stale')
    await expect(uploadAsset(new File(['x'], 'a.png'))).rejects.toMatchObject({ code: 'CSRF_FAILED' })
    expect(Xhr.all).toHaveLength(2)
  })
})

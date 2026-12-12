// Regression tests of the review round (R04 recovery, R05 uploads, R06 locking).
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../app/App'
import { createRegistry } from '../../app/registry/registry'
import { modules } from '../../app/registry/modules'
import { createTestRouter } from '../../app/router/createAppRouter'
import { rememberCsrfToken } from '../../shared/api/csrf'
import { createQueryClient } from '../../shared/api/queries'
import { account, errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { uploadAsset } from './api'
import { MemoryRecoveryStore, setRecoveryStoreOverride } from './recovery'
import { hashOfText, installDraftApi, POST_ID, postFixture, snapshotFixture } from './testkit'

let store: MemoryRecoveryStore
beforeAll(async () => {
  await import('./EditorPage')
  await import('./SidePanel')
}, 30_000)
beforeEach(() => {
  const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  window.localStorage.clear()
  store = new MemoryRecoveryStore()
  setRecoveryStoreOverride(store)
})
afterEach(() => {
  setRecoveryStoreOverride(null)
  vi.unstubAllGlobals()
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
})

const baseApi = (extra: Record<string, never> = {}) =>
  installDraftApi(
    loggedInApi({
      [`GET /posts/${POST_ID}`]: { body: postFixture() },
      [`GET /posts/${POST_ID}/document`]: { body: snapshotFixture() },
      'GET /storage/drive/status': { body: { connected: false, connection_status: 'NOT_CONNECTED', state: 'NOT_SYNCED' } },
      ...extra,
    }),
  )

describe('A02-R04 session expiry while editing', () => {
  it('A02-R04 expire mid-edit, leave without saving, log in again: the recovery record is offered', async () => {
    const d = baseApi()
    const view = renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    const title = await screen.findByLabelText('제목')
    await user.type(title, ' 수정')
    // The session ends: any request that sees 401 re-checks /auth/me.
    d.api.set('GET /auth/me', { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    d.api.set(`PUT /posts/${POST_ID}/draft`, { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: ['auth', 'me'] })
    })
    const dialog = await screen.findByRole('dialog', { name: '저장하지 않은 변경 사항이 있습니다' })
    await user.click(within(dialog).getByRole('button', { name: '저장하지 않고 이동' }))
    await screen.findByRole('form', { name: '이메일 로그인' })
    // The record survived the leave.
    const kept = await store.get(account.id, POST_ID)
    expect(kept?.title).toBe('첫 글 수정')
    // Re-login: opening the post offers the record again.
    cleanup()
    baseApi()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    expect(await screen.findByText('저장되지 않은 변경이 있습니다')).toBeInTheDocument()
  })
})

describe('A02-R04 recovered new post with unapplied Markdown', () => {
  it('A02-R04 "복구" on a new post record reopens the Markdown source', async () => {
    await store.put({
      schema: 1, env: 'test', user_id: account.id, post_key: 'new:md1', tab_id: 'x', base_revision: 0, base_content_hash: '', mode: 'MARKDOWN',
      document: { schema_version: 1, asset_ids: [], doc: { type: 'doc', content: [{ type: 'paragraph' }] } }, content_hash: hashOfText(''),
      markdown: '# 미적용 원문\n\n<div>x</div>', title: '새 글 제목', converter_version: '1', updated_at: '2026-12-12T01:00:00Z',
    })
    installDraftApi(loggedInApi({ 'GET /storage/drive/status': { body: { connected: false, connection_status: 'NOT_CONNECTED', state: 'NOT_SYNCED' } } }))
    renderApp({ path: '/posts/new' })
    await userEvent.setup().click(await screen.findByRole('button', { name: '복구' }))
    const source = await screen.findByLabelText('Markdown 원문')
    expect((source as HTMLTextAreaElement).value).toContain('미적용 원문')
  })
})

describe('A02-R06 edit lock under StrictMode', () => {
  it('A02-R06 the second StrictMode mount is not told another tab is editing', async () => {
    // A minimal Web Locks: ifAvailable fails while the same name is held.
    const held = new Set<string>()
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (name: string, options: { ifAvailable?: boolean }, cb: (lock: unknown) => Promise<void> | void) => {
          if (held.has(name)) return options.ifAvailable ? Promise.resolve(cb(null)) : new Promise(() => undefined)
          held.add(name)
          return Promise.resolve(cb({})).finally(() => held.delete(name))
        },
      },
    })
    baseApi()
    rememberCsrfToken(null)
    const registry = createRegistry(modules)
    const router = createTestRouter(registry, [`/posts/${POST_ID}/edit`])
    render(
      <StrictMode>
        <App registry={registry} router={router} queryClient={createQueryClient()} />
      </StrictMode>,
    )
    await screen.findByLabelText('제목')
    expect(screen.queryByText(/다른 탭에서 편집 중/)).toBeNull()
    expect(screen.getByLabelText('제목')).not.toHaveAttribute('readonly')
  })
})

describe('A02-R05 asset upload CSRF retry', () => {
  it('A02-R05 a CSRF_FAILED upload fetches a fresh token and is sent once more', async () => {
    let attempts = 0
    const api = installFakeApi({
      'GET /auth/csrf': { body: { csrf_token: 'fresh', header_name: 'X-CSRFToken' } },
      'POST /assets': ({ headers }) => {
        attempts += 1
        if (headers.get('X-CSRFToken') !== 'fresh') return { status: 403, body: errorBody('CSRF_FAILED', 'csrf') }
        return { status: 202, body: { id: 'a', title: 't', file_name: 'f.pdf', kind: 'FILE', mime: 'application/pdf', size: 1, hash: 'h', width: null, height: null, state: 'PENDING', job_id: null } }
      },
    })
    rememberCsrfToken('stale')
    const asset = await uploadAsset(new File(['x'], 'f.pdf', { type: 'application/pdf' }))
    expect(asset.id).toBe('a')
    expect(attempts).toBe(2)
    expect(api.count('GET /auth/csrf')).toBe(1)
  })

  it('A02-R05 a second CSRF_FAILED is reported, not retried again', async () => {
    const api = installFakeApi({
      'GET /auth/csrf': { body: { csrf_token: 'fresh', header_name: 'X-CSRFToken' } },
      'POST /assets': { status: 403, body: errorBody('CSRF_FAILED', 'csrf') },
    })
    await expect(uploadAsset(new File(['x'], 'f.pdf'))).rejects.toMatchObject({ code: 'CSRF_FAILED' })
    expect(api.count('POST /assets')).toBe(2)
  })
})


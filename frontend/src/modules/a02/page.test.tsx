import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, loggedInApi, renderApp } from '../../test/harness'
import { MemoryRecoveryStore, setRecoveryStoreOverride } from './recovery'
import { ASSET_ID, hashOfText, installDraftApi, POST_ID, postFixture, snapshotFixture, textDoc } from './testkit'

let store: MemoryRecoveryStore
// The route chunk (Tiptap, lowlight) is large: load it once so the tests do not race the lazy import.
beforeAll(async () => {
  await import('./EditorPage')
  await import('./SidePanel')
}, 30_000)
beforeEach(() => {
  // jsdom has no layout: ProseMirror's scrollIntoView needs these.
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
})

function api(snapshot: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return installDraftApi(
    loggedInApi({
      [`GET /posts/${POST_ID}`]: { body: postFixture() },
      [`GET /posts/${POST_ID}/document`]: { body: snapshotFixture(snapshot) },
      [`GET /storage/drive/status`]: { body: { connected: false, connection_status: 'NOT_CONNECTED', state: 'NOT_SYNCED' } },
      ...(extra as Record<string, never>),
    }),
  )
}

describe('A02 editor page', () => {
  it('A02-R05 a missing asset shows a broken slot with "자산을 찾을 수 없음"', async () => {
    api({ document: { schema_version: 1, asset_ids: [ASSET_ID], doc: { type: 'doc', content: [{ type: 'image', attrs: { asset_id: ASSET_ID, alt: '그림' } }] } } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const img = await screen.findByAltText('그림')
    expect(img.getAttribute('src')).toBe(`/api/v1/assets/${ASSET_ID}/download`)
    fireEvent.error(img)
    expect(await screen.findByText('자산을 찾을 수 없음')).toBeInTheDocument()
  })

  it('A02-R05 a rejected upload explains why and inserts no node', async () => {
    const d = api({}, { 'POST /assets': { status: 422, body: errorBody('A06_FILE_TYPE_NOT_ALLOWED', 'no') } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    await screen.findByLabelText('제목')
    const input = await screen.findByTestId('a02-file-input')
    await userEvent.setup().upload(input, new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }))
    expect(await screen.findByText(/이 형식의 파일은 올릴 수 없습니다/)).toBeInTheDocument()
    expect(d.api.count('POST /assets')).toBe(1)
    expect(document.querySelector('.a02-attachment')).toBeNull()
  })

  it('A02-R05 a successful upload is sent as an attachment node with the asset id and file name', async () => {
    api({}, { 'POST /assets': { status: 202, body: { id: ASSET_ID, title: '문서', file_name: '문서.pdf', kind: 'FILE', mime: 'application/pdf', size: 1, hash: 'h', width: null, height: null, state: 'PENDING', job_id: null } } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const input = await screen.findByTestId('a02-file-input')
    const user = userEvent.setup()
    await user.upload(input, new File(['%PDF-'], '문서.pdf', { type: 'application/pdf' }))
    // The file waits as a chip in the composer; sending turns it into an attachment block.
    await screen.findByText('문서.pdf')
    await waitFor(() => expect(screen.queryByText('올리는 중…')).toBeNull())
    await user.click(screen.getByRole('button', { name: '블록 추가' }))
    await waitFor(() => expect(document.querySelector('.a02-attachment')?.textContent).toContain('문서.pdf'))
  })

  it('A02-R06 a document read from the verified cache shows the check time and rechecks with Drive', async () => {
    const d = api({ source: 'VERIFIED_CACHE', verified_at: '2026-12-11T03:00:00Z', recheck: 'NOT_RECHECKED' })
    d.api.set(`GET /posts/${POST_ID}/document`, ({ url }) => ({ body: snapshotFixture({ source: 'VERIFIED_CACHE', verified_at: '2026-12-11T03:00:00Z', recheck: url.includes('recheck=true') ? 'REMOTE_CHANGED' : 'NOT_RECHECKED' }) }))
    renderApp({ path: `/posts/${POST_ID}/edit` })
    expect(await screen.findByText(/마지막으로 확인한 사본/)).toBeInTheDocument()
    expect(screen.getByText(/확인 시각/)).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Drive 재확인' }))
    expect(await screen.findByText(/Drive의 원본이 다릅니다/)).toBeInTheDocument()
    expect(d.api.calls.some((c) => c.url.includes('recheck=true'))).toBe(true)
  })

  it('A02-R06 marking an important version saves first, then posts the current revision', async () => {
    const d = api({}, { [`POST /posts/${POST_ID}/versions`]: { status: 202, body: {} } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await user.click(screen.getByRole('button', { name: '중요 버전으로 지정' }))
    expect(screen.getByText(/남기지 않은 중간 상태는 나중에 복원할 수 없습니다/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '지정' }))
    await waitFor(() => expect(d.api.count(`POST /posts/${POST_ID}/versions`)).toBe(1))
    expect((d.api.last(`POST /posts/${POST_ID}/versions`)?.body as { revision: number } | undefined)?.revision).toBe(3)
  })

  it('A02-R06 a trashed post opens read-only with an explanation', async () => {
    installDraftApi(loggedInApi({ [`GET /posts/${POST_ID}`]: { body: postFixture({ trashed: true }) }, [`GET /posts/${POST_ID}/document`]: { body: snapshotFixture() } }))
    renderApp({ path: `/posts/${POST_ID}/edit` })
    expect(await screen.findByText(/휴지통에 있어 읽기만 할 수 있습니다/)).toBeInTheDocument()
    expect(screen.getByLabelText('제목')).toHaveAttribute('readonly')
  })

  it('A02-R04 a document that fails validation opens read-only and never autosaves', async () => {
    const d = api({ document: { schema_version: 1, asset_ids: [], doc: { type: 'doc', content: [{ type: 'bogus' }] } } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    expect(await screen.findByText(/읽기 전용으로 열었습니다/)).toBeInTheDocument()
    expect(d.puts).toHaveLength(0)
  })

  it('A02-R04 the recovery offer for the same revision appears when the page opens', async () => {
    await store.put({ schema: 1, env: 'test', user_id: '11111111-1111-4111-8111-111111111111', post_key: POST_ID, tab_id: 'x', base_revision: 3, base_content_hash: hashOfText('안녕'), mode: 'RICH', document: textDoc('복구본'), content_hash: hashOfText('복구본'), markdown: null, title: null, converter_version: '1', updated_at: '2026-12-12T01:00:00Z' })
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    expect(await screen.findByText('저장되지 않은 변경이 있습니다')).toBeInTheDocument()
  })

  it('A02-R02 the mode tabs, Korean save status and 44px-class controls exist', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    await screen.findByLabelText('제목')
    for (const name of ['편집', 'Markdown', '미리보기']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
    expect(screen.getByTestId('a02-save-status').textContent).toContain('저장됨')
    expect(screen.queryByRole('button', { name: /병합|분할/ })).toBeNull()
  })

  it('A02-R04 a new post is created on the first input with this visit\'s idempotency key and the visit moves to the edit route', async () => {
    const d = installDraftApi(
      loggedInApi({
        'POST /posts': ({ body }) => ({ body: postFixture({ revision: 0, title: (body as { title: string }).title, content_hash: hashOfText('') }) }),
        [`GET /storage/drive/status`]: { body: { connected: false, connection_status: 'NOT_CONNECTED', state: 'NOT_SYNCED' } },
      }),
    )
    renderApp({ path: '/posts/new' })
    const title = await screen.findByLabelText('제목')
    expect(d.api.count('POST /posts')).toBe(0)
    await userEvent.setup().type(title, '새')
    await waitFor(() => expect(d.api.count('POST /posts')).toBe(1))
    const body = d.api.last('POST /posts')?.body as { idempotency_key: string }
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(screen.getByLabelText('제목')).toHaveValue('새'))
    expect(screen.queryByText('저장되지 않은 변경이 있습니다')).toBeNull()
  })

  it('A02-R04 an unsaved new post found in the buffer is offered for recovery', async () => {
    await store.put({ schema: 1, env: 'test', user_id: '11111111-1111-4111-8111-111111111111', post_key: 'new:abc', tab_id: 'x', base_revision: 0, base_content_hash: '', mode: 'RICH', document: textDoc('쓰던 글'), content_hash: hashOfText('쓰던 글'), markdown: null, title: '쓰던 제목', converter_version: '1', updated_at: '2026-12-12T01:00:00Z' })
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    expect(await screen.findByText('저장되지 않은 새 글이 있습니다')).toBeInTheDocument()
  })
})

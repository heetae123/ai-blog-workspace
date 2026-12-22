import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import type { components } from '../../shared/api/schema'

type S = components['schemas']
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const PID = '00000000-0000-4000-8000-000000000001'

function status(over: Partial<S['DriveStatus']> = {}): S['DriveStatus'] {
  return {
    connected: true,
    connection_status: 'CONNECTED',
    error_code: null,
    account_label: 'me@gmail.com',
    folder: { state: 'OK', id: 'f1', name: '내 블로그 원본', web_url: 'https://drive.google.com/drive/folders/f1' },
    state: 'SYNCED',
    last_checked_at: '2026-12-12T01:00:00Z',
    last_synced_at: '2026-12-12T00:50:00Z',
    counts: { posts: 10, synced: 7, unsynced: 3, syncing: 1, failed: 1, review_required: 1 },
    ...over,
  }
}

function post(over: Record<string, unknown> = {}) {
  return {
    id: PID,
    title: '버전 있는 글',
    slug: 's',
    category_id: null,
    tag_ids: [],
    revision: 5,
    content_hash: 'h',
    synced_revision: 5,
    published_revision: null,
    editing_state: 'DRAFT',
    favorite: false,
    archived: false,
    trashed: false,
    trashed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
    ...over,
  }
}

const doc = (text: string) => ({
  schema_version: 1,
  doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  asset_ids: [],
})

const version = (revision: number, over: Partial<S['Version']> = {}): S['Version'] => ({
  revision,
  content_hash: 'h',
  labels: ['IMPORTANT'],
  title: '버전 있는 글',
  size_bytes: 2048,
  created_at: '2026-12-09T00:00:00Z',
  ...over,
})

const job = { id: '30000000-0000-4000-8000-000000000001', kind: 'VERSION_PRESERVE', state: 'PENDING' }

describe('A05 Drive status panel', () => {
  it('A05-R04 connected: account, folder, link and Korean state labels, no raw enums', async () => {
    installFakeApi(loggedInApi({ 'GET /storage/drive/status': { body: status() } }))
    renderApp({ path: '/storage/drive' })
    await screen.findByText('me@gmail.com')
    expect(screen.getByText('연결됨')).toBeInTheDocument()
    expect(screen.getByText('모두 저장됨')).toBeInTheDocument()
    expect(screen.getByText('정상')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '폴더 열기 (새 창)' })).toHaveAttribute('href', 'https://drive.google.com/drive/folders/f1')
    expect(document.body.textContent).not.toMatch(/\b(CONNECTED|SYNCED|REAUTH_REQUIRED|NOT_CREATED)\b/)
  })

  it('A05-R04 not connected links to the connections settings', async () => {
    installFakeApi(
      loggedInApi({
        'GET /storage/drive/status': {
          body: status({ connected: false, connection_status: 'NOT_CONNECTED', account_label: null, folder: { state: 'NOT_CREATED', id: null, name: null, web_url: null }, state: 'NOT_SYNCED', last_checked_at: null, last_synced_at: null }),
        },
      }),
    )
    renderApp({ path: '/storage/drive' })
    await screen.findByText('Google Drive가 연결되어 있지 않습니다.')
    expect(screen.getByRole('link', { name: 'Google Drive 연결하러 가기' })).toHaveAttribute('href', '/settings/connections')
    expect(screen.getByLabelText('폴더 이름')).toBeDisabled()
    expect(screen.getAllByText('기록 없음').length).toBeGreaterThan(0)
  })

  it('A05-R04 reauth needed explains the hold and offers reconnect', async () => {
    installFakeApi(
      loggedInApi({ 'GET /storage/drive/status': { body: status({ connected: false, connection_status: 'REAUTH_REQUIRED', error_code: 'A10_CONNECTION_REAUTH_REQUIRED' }) } }),
    )
    renderApp({ path: '/storage/drive' })
    const alert = await screen.findByText(/Google Drive 연결이 만료되었습니다/)
    expect(alert.textContent).toMatch(/다시 연결하면 자동으로 이어서 저장됩니다/)
    expect(screen.getByRole('link', { name: '다시 연결하기' })).toHaveAttribute('href', '/settings/connections')
    expect(screen.getByText('다시 연결 필요')).toBeInTheDocument()
  })

  it('A05-R04 transient connection error is explained without raw codes', async () => {
    installFakeApi(loggedInApi({ 'GET /storage/drive/status': { body: status({ connected: false, connection_status: 'ERROR', error_code: 'EXTERNAL_SERVICE_ERROR' }) } }))
    renderApp({ path: '/storage/drive' })
    await screen.findByText(/Google Drive와 통신하지 못했습니다/)
    expect(document.body.textContent).not.toMatch(/EXTERNAL_SERVICE_ERROR/)
  })

  it('A05-R04 status load failure shows an error with retry and an exit', async () => {
    const user = userEvent.setup()
    let fail = true
    installFakeApi(loggedInApi({ 'GET /storage/drive/status': () => (fail ? { status: 502, body: errorBody('EXTERNAL_SERVICE_ERROR', 'x') } : { body: status() }) }))
    renderApp({ path: '/storage/drive' })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('link', { name: '연결 설정으로 이동' })).toBeInTheDocument()
    fail = false
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }))
    await screen.findByText('me@gmail.com')
  })

  it('A05-R04 live check uses probe=true', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /storage/drive/status': { body: status() } }))
    renderApp({ path: '/storage/drive' })
    await user.click(await screen.findByRole('button', { name: '지금 상태 확인' }))
    await screen.findByText('Google Drive 상태를 다시 확인했습니다.')
    expect(api.last('GET /storage/drive/status')?.url).toContain('probe=true')
  })

  it('A05-R01 folder name is saved with PUT {name, recreate:false}', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /storage/drive/status': { body: status() },
        'PUT /storage/drive/folder': { body: status({ folder: { state: 'OK', id: 'f1', name: '새 이름', web_url: null } }) },
      }),
    )
    renderApp({ path: '/storage/drive' })
    const input = await screen.findByLabelText('폴더 이름')
    await user.clear(input)
    await user.type(input, '새 이름')
    await user.click(screen.getByRole('button', { name: '이름 저장' }))
    await screen.findByText('폴더 이름을 저장했습니다.')
    expect(api.last('PUT /storage/drive/folder')?.body).toEqual({ name: '새 이름', recreate: false })
    expect(api.last('PUT /storage/drive/folder')?.headers.get('X-CSRFToken')).toBe('tok-1')
  })

  it('A05-R04 missing folder offers recreate (recreate:true) and hides plain save', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /storage/drive/status': { body: status({ folder: { state: 'MISSING', id: 'f1', name: '옛 폴더', web_url: null } }) },
        'PUT /storage/drive/folder': { body: status() },
      }),
    )
    renderApp({ path: '/storage/drive' })
    await screen.findByText(/Drive에서 폴더를 찾을 수 없습니다/)
    expect(screen.getByRole('button', { name: '이름 저장' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '폴더 다시 만들기' }))
    await screen.findByText('폴더를 새로 만들었습니다.')
    expect(api.last('PUT /storage/drive/folder')?.body).toEqual({ name: '옛 폴더', recreate: true })
  })

  it('A05-R04 folder errors from the server are shown in Korean', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /storage/drive/status': { body: status() },
        'PUT /storage/drive/folder': { status: 409, body: errorBody('A05_DRIVE_ACCOUNT_MISMATCH', 'x') },
      }),
    )
    renderApp({ path: '/storage/drive' })
    await user.click(await screen.findByRole('button', { name: '이름 저장' }))
    expect(await screen.findByText(/연결된 Google 계정이 폴더를 만든 계정과 다릅니다/)).toBeInTheDocument()
  })

  it('A05-R04 sync overview shows counts and the overall state', async () => {
    installFakeApi(loggedInApi({ 'GET /storage/drive/status': { body: status({ state: 'REVIEW_REQUIRED' }) } }))
    renderApp({ path: '/storage/sync' })
    await screen.findByRole('heading', { name: /^글 \d+개 중 7개가 Drive에 저장되어 있습니다$/ })
    expect(screen.getAllByText('확인 필요')).toHaveLength(2)
    // 3 posts are not stored: one being stored, one failed, one to check, so none is just waiting.
    expect(screen.getByText('저장 전').closest('dt')?.nextSibling).toHaveTextContent(/^0개$/)
    expect(screen.getByRole('heading', { name: /저장하지 못한 글은 작업 목록에서/ })).toBeInTheDocument()
  })
})

describe('A05 versions', () => {
  const api = (extra: Record<string, never | object> = {}) =>
    installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: { body: post() },
        [`GET /posts/${PID}/versions`]: { body: { items: [version(5, { labels: ['IMPORTANT', 'PUBLISHED'], note: '발행 직전' }), version(2)], next_cursor: null } },
        ...(extra as Record<string, never>),
      }),
    )

  it('A05-R03 lists preserved versions with Korean labels, note, size and current marker', async () => {
    api()
    renderApp({ path: `/posts/${PID}/versions` })
    await screen.findByRole('heading', { name: '수정본 5' })
    expect(screen.getAllByText('중요')).toHaveLength(2)
    expect(screen.getByText('발행', { selector: '.badge' })).toBeInTheDocument()
    expect(screen.getByText('현재 수정본')).toBeInTheDocument()
    expect(screen.getByText('메모: 발행 직전')).toBeInTheDocument()
    expect(screen.getAllByText(/2\.0KB/).length).toBe(2)
    expect(document.body.textContent).not.toMatch(/\b(IMPORTANT|PUBLISHED)\b/)
    // the current revision cannot be "restored" onto itself
    expect(screen.getByRole('button', { name: '이 버전으로 복원 수정본 5' })).toBeDisabled()
  })

  it('A05-R03 empty list explains how to create one; marking posts the current revision with a key', async () => {
    const user = userEvent.setup()
    const fake = installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: { body: post() },
        [`GET /posts/${PID}/versions`]: { body: { items: [], next_cursor: null } },
        [`POST /posts/${PID}/versions`]: { status: 202, body: job },
      }),
    )
    renderApp({ path: `/posts/${PID}/versions` })
    await screen.findByText('보존된 버전이 없습니다.')
    await user.type(screen.getByLabelText('메모 (선택)'), '이정표')
    await user.click(screen.getByRole('button', { name: '수정본 5 보존하기' }))
    await screen.findByText(/중요 버전으로 보존하는 작업을 접수했습니다/)
    const body = fake.last(`POST /posts/${PID}/versions`)?.body as { revision: number; note: string; idempotency_key: string }
    expect(body.revision).toBe(5)
    expect(body.note).toBe('이정표')
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('A05-R03 preview shows the version text fetched from Drive', async () => {
    const user = userEvent.setup()
    api({
      [`GET /posts/${PID}/versions/2`]: { body: { post_id: PID, revision: 2, content_hash: 'h', labels: ['IMPORTANT'], title: 't', created_at: '2026-12-09T00:00:00Z', converter_version: 'v', document: doc('두 번째 수정본의 본문 <b>x</b>'), fetched_at: '2026-12-12T00:00:00Z' } },
    })
    renderApp({ path: `/posts/${PID}/versions` })
    await user.click(await screen.findByRole('button', { name: '내용 보기 수정본 2' }))
    const preview = await screen.findByLabelText('수정본 2 내용')
    expect(preview).toHaveTextContent('두 번째 수정본의 본문 <b>x</b>')
    expect(preview.querySelector('b')).toBeNull()
  })

  it('A05-R03 preview failure shows a Korean error with retry', async () => {
    const user = userEvent.setup()
    api({ [`GET /posts/${PID}/versions/2`]: { status: 502, body: errorBody('A05_ORIGINAL_MISSING', 'x') } })
    renderApp({ path: `/posts/${PID}/versions` })
    await user.click(await screen.findByRole('button', { name: '내용 보기 수정본 2' }))
    expect(await screen.findByText('Drive에서 이 파일을 찾을 수 없습니다.')).toBeInTheDocument()
  })

  it('A05-R03 restore confirms first, then POSTs VersionRestore (base_revision, preserve_current, key)', async () => {
    const user = userEvent.setup()
    const fake = api({ [`POST /posts/${PID}/versions/2/restore`]: { status: 202, body: { ...job, kind: 'VERSION_RESTORE' } } })
    renderApp({ path: `/posts/${PID}/versions` })
    await user.click(await screen.findByRole('button', { name: '이 버전으로 복원 수정본 2' }))
    const dialog = screen.getByRole('dialog', { name: '수정본 2(으)로 복원할까요?' })
    expect(within(dialog).getByText(/복원 결과는 새 수정본으로 기록됩니다/)).toBeInTheDocument()
    expect(fake.count(`POST /posts/${PID}/versions/2/restore`)).toBe(0)
    await user.click(within(dialog).getByLabelText('복원하기 전에 현재 내용을 중요 버전으로 보존'))
    await user.click(within(dialog).getByRole('button', { name: '복원하기' }))
    await screen.findByText(/수정본 2\(으\)로 복원하는 작업을 접수했습니다/)
    const body = fake.last(`POST /posts/${PID}/versions/2/restore`)?.body as Record<string, unknown>
    expect(body.base_revision).toBe(5)
    expect(body.preserve_current).toBe(false)
    expect(body.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('A05-R03 cancelling the restore dialog sends nothing', async () => {
    const user = userEvent.setup()
    const fake = api()
    renderApp({ path: `/posts/${PID}/versions` })
    await user.click(await screen.findByRole('button', { name: '이 버전으로 복원 수정본 2' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(fake.count(`POST /posts/${PID}/versions/2/restore`)).toBe(0)
  })

  it('A05-R03 restore 409 REVISION_CONFLICT shows a clear message and a reload action', async () => {
    const user = userEvent.setup()
    let revision = 5
    installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: () => ({ body: post({ revision }) }),
        [`GET /posts/${PID}/versions`]: { body: { items: [version(2)], next_cursor: null } },
        [`POST /posts/${PID}/versions/2/restore`]: { status: 409, body: errorBody('REVISION_CONFLICT', 'x', { details: { current_revision: 6, current_content_hash: 'h', current_updated_at: '2026-12-12T00:00:00Z', base_revision: 5 } }) },
      }),
    )
    renderApp({ path: `/posts/${PID}/versions` })
    await user.click(await screen.findByRole('button', { name: '이 버전으로 복원 수정본 2' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '복원하기' }))
    expect(await screen.findByText(/다른 곳에서 이 글이 먼저 수정되어 현재 수정본이 바뀌었습니다/)).toBeInTheDocument()
    revision = 6
    await user.click(screen.getByRole('button', { name: '최신 내용 불러오기' })) 
    await screen.findByText(/현재 수정본 6/)
  })

  it('A05-R03 trashed posts cannot preserve or restore (409 is prevented in the UI)', async () => {
    installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: { body: post({ trashed: true }) },
        [`GET /posts/${PID}/versions`]: { body: { items: [version(2)], next_cursor: null } },
      }),
    )
    renderApp({ path: `/posts/${PID}/versions` })
    await screen.findByText(/휴지통에 있는 글은 버전을 보존하거나 복원할 수 없습니다/)
    expect(screen.getByRole('button', { name: '수정본 5 보존하기' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '이 버전으로 복원 수정본 2' })).toBeDisabled()
  })

  it('A05-R01 another user\'s post is a 404 with a clear message', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: `/posts/${PID}/versions` })
    expect(await screen.findByText('글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '게시글 목록으로' })).toBeInTheDocument()
  })

  it('A05-R03 "더 보기" loads the next page of versions', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: { body: post() },
        [`GET /posts/${PID}/versions`]: ({ url }) =>
          url.includes('cursor=n2') ? { body: { items: [version(1)], next_cursor: null } } : { body: { items: [version(4)], next_cursor: 'n2' } },
      }),
    )
    renderApp({ path: `/posts/${PID}/versions` })
    await screen.findByRole('heading', { name: '수정본 4' })
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    await screen.findByRole('heading', { name: '수정본 1' })
  })
})

describe('A05 post Drive state and remote comparison', () => {
  const review = status({
    state: 'REVIEW_REQUIRED',
    post_id: PID,
    current_revision: 5,
    synced_revision: 4,
    job_id: '30000000-0000-4000-8000-000000000009',
    counts: undefined,
  })

  it('A05-R01 per-post state is shown in Korean with revisions', async () => {
    installFakeApi(loggedInApi({ [`GET /posts/${PID}`]: { body: post() }, 'GET /storage/drive/status': { body: review } }))
    renderApp({ path: `/posts/${PID}/drive` })
    await screen.findByText('확인 필요', { selector: '.st span' })
    expect(screen.getByText(/덮어쓰기 전에 확인이 필요합니다/)).toBeInTheDocument()
    expect(screen.getByText('Drive에 저장된 수정본').nextSibling).toHaveTextContent('4')
  })

  it('A05-R02 compare view shows both bodies side by side for a modified remote file', async () => {
    const user = userEvent.setup()
    const fake = installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: { body: post() },
        'GET /storage/drive/status': { body: review },
        [`GET /posts/${PID}/document`]: { body: { post_id: PID, revision: 5, content_hash: 'h', document: doc('서비스 쪽 본문'), saved_at: '2026-12-12T00:00:00Z', source: 'DB' } },
        [`GET /posts/${PID}/drive/remote`]: {
          body: {
            post_id: PID,
            state: 'PRESENT',
            file_id: 'file1',
            modified_at: '2026-12-12T00:30:00Z',
            size_bytes: 1500,
            matches_synced: false,
            revision: 4,
            content_hash: 'r',
            title: 'Drive 제목',
            document: doc('Drive 쪽 본문'),
            drive_revisions: [{ id: 'r1', modified_at: '2026-12-12T00:30:00Z', size_bytes: 1500 }],
            fetched_at: '2026-12-12T00:31:00Z',
          },
        },
      }),
    )
    renderApp({ path: `/posts/${PID}/drive` })
    await user.click(await screen.findByRole('button', { name: 'Drive 원본과 비교' }))
    const compare = await screen.findByRole('region', { name: 'Drive 원본 비교' })
    await within(compare).findByText('서비스 쪽 본문')
    await within(compare).findByText('Drive 쪽 본문')
    expect(within(compare).getByText(/이 서비스에 저장된 최신 내용/)).toBeInTheDocument()
    expect(within(compare).getByText(/마지막으로 저장한 내용과 다름/)).toBeInTheDocument()
    expect(within(compare).getByText(/Drive 자체 변경 기록 \(참고용/)).toBeInTheDocument()
    expect(fake.count(`GET /posts/${PID}/drive/remote`)).toBe(1)
    expect(document.body.textContent).not.toMatch(/\b(PRESENT|DB|VERIFIED_CACHE)\b/)
  })

  it('A05-R02 a missing remote file is explained instead of showing an empty column', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: { body: post() },
        'GET /storage/drive/status': { body: review },
        [`GET /posts/${PID}/document`]: { body: { post_id: PID, revision: 5, content_hash: 'h', document: doc('서비스 쪽 본문'), saved_at: '2026-12-12T00:00:00Z', source: 'VERIFIED_CACHE' } },
        [`GET /posts/${PID}/drive/remote`]: {
          body: { post_id: PID, state: 'MISSING', file_id: 'file1', modified_at: null, size_bytes: null, matches_synced: false, revision: null, content_hash: null, title: null, drive_revisions: [], fetched_at: '2026-12-12T00:31:00Z' },
        },
      }),
    )
    renderApp({ path: `/posts/${PID}/drive` })
    await user.click(await screen.findByRole('button', { name: 'Drive 원본과 비교' }))
    await screen.findByText('Drive에서 찾을 수 없음')
    expect(screen.getByText('비교할 수 있는 본문이 없습니다.')).toBeInTheDocument()
    expect(screen.getByText(/Drive 저장이 확인된 내용/)).toBeInTheDocument()
  })

  it('A05-R02 remote read failure shows a Korean error with retry', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        [`GET /posts/${PID}`]: { body: post() },
        'GET /storage/drive/status': { body: status({ state: 'SYNCED', post_id: PID, current_revision: 5, synced_revision: 5, counts: undefined }) },
        [`GET /posts/${PID}/document`]: { body: { post_id: PID, revision: 5, content_hash: 'h', document: doc('본문'), saved_at: '2026-12-12T00:00:00Z', source: 'DB' } },
        [`GET /posts/${PID}/drive/remote`]: { status: 502, body: errorBody('EXTERNAL_SERVICE_ERROR', 'x') },
      }),
    )
    renderApp({ path: `/posts/${PID}/drive` })
    await user.click(await screen.findByRole('button', { name: 'Drive 원본과 비교' }))
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0))
    expect(screen.getByText('외부 서비스에 일시적인 문제가 있습니다. 잠시 후 다시 시도해 주세요.')).toBeInTheDocument()
  })

  it('A05-R01 other user post (404) shows the not-found message', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: `/posts/${PID}/drive` })
    expect(await screen.findByText('글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.')).toBeInTheDocument()
  })
})

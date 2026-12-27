import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { registerModule } from '../../app/registry/registry'
import { modules as realModules } from '../../app/registry/modules'
import { category, ids, page, post, tag } from './fixtures'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())


const lookups = () => ({
  'GET /categories': page([category({ id: ids.c1, name: '개발' }), category({ id: ids.c2, name: '프론트엔드', parent_id: ids.c1 })]),
  'GET /tags': page([tag({ id: ids.t1, name: 'react' }), tag({ id: ids.t2, name: '테스트' })]),
})

describe('A03 post list', () => {
  it('A03-R02 lists posts with Korean labels and no raw enum values', async () => {
    installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': page([
          post({ title: '리액트 정리', category_id: ids.c2, tag_ids: [ids.t1], favorite: true, editing_state: 'DRAFT', synced_revision: 1, revision: 3, published_revision: 2 }),
          post({ id: ids.p2, title: '', editing_state: 'ACTIVE', synced_revision: 3, published_revision: 3 }),
        ]),
      }),
    )
    renderApp({ path: '/posts' })
    await screen.findByText('리액트 정리')
    expect(screen.getByText('개발 › 프론트엔드', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('제목 없음')).toBeInTheDocument()
    const [first, second] = within(screen.getByRole('list', { name: '게시글 목록' })).getAllByRole('listitem')
    expect(within(first).getByText('작성 중')).toBeInTheDocument()
    expect(within(first).getByRole('button', { name: '즐겨찾기 리액트 정리' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(first).getByTitle('Drive 저장 대기 중 (최근 변경 있음)')).toHaveTextContent('Drive 저장 대기')
    expect(within(first).getByText('다시 발행 필요')).toBeInTheDocument()
    expect(within(second).getByText('작성 완료')).toBeInTheDocument()
    expect(within(second).getByText('발행됨')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(DRAFT|ACTIVE|SYNCED|UPDATED_DESC|trashed)\b/)
  })

  it('UX-10 each row offers the one next step for its state', async () => {
    const base = { revision: 3, synced_revision: 3 }
    installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': page([
          post({ ...base, id: ids.p1, title: '초안', editing_state: 'DRAFT' }),
          post({ ...base, id: ids.p2, title: '다 쓴 글', editing_state: 'ACTIVE' }),
          post({ ...base, id: ids.p3, title: '고친 글', editing_state: 'ACTIVE', published_revision: 2 }),
          post({ ...base, id: ids.c1, title: '올린 글', editing_state: 'ACTIVE', published_revision: 3 }),
        ]),
      }),
    )
    renderApp({ path: '/posts' })
    expect(await screen.findByRole('link', { name: '이어 쓰기, 초안' })).toHaveAttribute('href', `/posts/${ids.p1}/edit`)
    expect(screen.getByRole('link', { name: '발행하기, 다 쓴 글' })).toHaveAttribute('href', `/publish/github?post_id=${ids.p2}`)
    expect(screen.getByRole('link', { name: '다시 발행, 고친 글' })).toHaveAttribute('href', `/publish/github?post_id=${ids.p3}`)
    expect(screen.getByRole('link', { name: '편집, 올린 글' })).toHaveAttribute('href', `/posts/${ids.c1}/edit`)
  })

  it('A03-R02 search sends q, highlights matches as marks and never renders HTML', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': ({ url }) => {
          if (!url.includes('q=')) return page([post({ title: '전체' })])
          return page([
            post({
              title: '<b>검색</b> 글',
              match: {
                fields: ['TITLE', 'BODY'],
                title: [
                  { text: '<b>', hit: false },
                  { text: '검색', hit: true },
                  { text: '</b> 글', hit: false },
                ],
                snippet: [
                  { text: '본문 중 ', hit: false },
                  { text: '검색', hit: true },
                  { text: '어가 나오는 <img src=x onerror=alert(1)> 부분', hit: false },
                ],
              },
            }),
          ])
        },
      }),
    )
    renderApp({ path: '/posts' })
    await screen.findByRole('searchbox', { name: '제목·본문·태그 검색' })
    await user.type(screen.getByRole('searchbox', { name: '제목·본문·태그 검색' }), '검색')
    await user.click(screen.getByRole('button', { name: '검색' }))
    await waitFor(() => expect(document.querySelectorAll('mark.a03-hit').length).toBe(2))
    expect(api.last('GET /posts')?.url).toContain('q=%EA%B2%80%EC%83%89')
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('b')).toBeNull()
    expect(screen.getByText(/onerror=alert\(1\)/)).toBeInTheDocument()
    // search offers relevance sorting
    expect(screen.getByRole('option', { name: '관련도순' })).toBeInTheDocument()
  })

  it('A03-R02 filters (category, tag, favorite, state) and sort go to the query string', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([post()]) }))
    renderApp({ path: '/posts' })
    await screen.findByText('첫 번째 글')
    await user.selectOptions(screen.getByLabelText('분류'), ids.c2)
    await user.selectOptions(screen.getByLabelText('태그'), ids.t1)
    await user.selectOptions(screen.getByLabelText('상태'), 'ACTIVE')
    await user.selectOptions(screen.getByLabelText('정렬'), 'TITLE_ASC')
    await user.click(screen.getByLabelText('즐겨찾기만 보기'))
    await waitFor(() => {
      const url = api.last('GET /posts')?.url ?? ''
      expect(url).toContain(`category_id=${ids.c2}`)
      expect(url).toContain(`tag_id=${ids.t1}`)
      expect(url).toContain('editing_state=ACTIVE')
      expect(url).toContain('sort=TITLE_ASC')
      expect(url).toContain('favorite=true')
    })
  })

  it('A03-R02 "더 보기" loads the next cursor page and appends', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': ({ url }) =>
          url.includes('cursor=c2') ? page([post({ id: ids.p2, title: '둘째 쪽 글' })]) : page([post({ title: '첫째 쪽 글' })], 'c2'),
      }),
    )
    renderApp({ path: '/posts' })
    await screen.findByText('첫째 쪽 글')
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    await screen.findByText('둘째 쪽 글')
    expect(screen.getByText('첫째 쪽 글')).toBeInTheDocument()
    expect(api.count('GET /posts')).toBe(2)
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument()
  })

  it('a search offers to ask once, also when the next page does not come', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': ({ url }) =>
          url.includes('cursor=c2') ? { status: 500, body: errorBody('INTERNAL_ERROR', '서버 오류') } : page([post({ title: '첫째 쪽 글' })], 'c2'),
      }),
    )
    renderApp({ path: `/posts?q=${encodeURIComponent('쪽')}` })
    await user.click(await screen.findByRole('button', { name: '더 보기' }))
    expect(await screen.findAllByRole('button', { name: '다시 시도' })).not.toHaveLength(0)
    expect(screen.getByRole('link', { name: '내 글에 물어보기: ‘쪽’' })).toBeInTheDocument()
  })

  it('A03-R02 empty state offers a way out; filtered empty offers a reset', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': ({ url }) => (url.includes('favorite=true') ? page([]) : page([post({ title: '있는 글' })])),
      }),
    )
    renderApp({ path: '/posts' })
    await screen.findByText('있는 글')
    await user.click(screen.getByLabelText('즐겨찾기만 보기'))
    await screen.findByText('조건에 맞는 글이 없습니다.')
    await user.click(screen.getAllByRole('button', { name: '검색·필터 초기화' })[0])
    await screen.findByText('있는 글')
  })

  it('A03-R02 completely empty list shows a create action', async () => {
    installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([]) }))
    renderApp({ path: '/posts' })
    await screen.findByText('아직 글이 없습니다.')
    expect(screen.getAllByRole('button', { name: /새 글 쓰기/ }).length).toBeGreaterThan(0)
  })

  it('A03-R02 error state shows a Korean message with retry and an exit link', async () => {
    const user = userEvent.setup()
    let fail = true
    const api = installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': () => (fail ? { status: 500, body: errorBody('INTERNAL_ERROR', '서버 오류') } : page([post({ title: '복구된 글' })])),
      }),
    )
    renderApp({ path: '/posts' })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')).toBeInTheDocument()
    expect(within(alert).getByRole('link', { name: '홈으로 이동' })).toBeInTheDocument()
    fail = false
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }))
    await screen.findByText('복구된 글')
    expect(api.count('GET /posts')).toBe(2)
  })

  it('A03-R03 trash cards link to the permanent delete screen only when A09 is registered', async () => {
    installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([post({ title: '버려진 글', trashed: true })]) }))
    const { unmount } = renderApp({ path: '/posts/trash' })
    const link = await screen.findByRole('link', { name: /영구 삭제 버려진 글/ })
    expect(link).toHaveAttribute('href', `/posts/${ids.p1}/delete`)
    unmount()
    renderApp({ path: '/posts/trash', modules: realModules.filter((m) => m.id !== 'a09') })
    await screen.findByRole('button', { name: /복원 버려진 글/ })
    expect(screen.queryByRole('link', { name: /영구 삭제/ })).toBeNull()
  })

  it('A03-R03 drafts page asks only for DRAFT posts; trash page asks for trashed posts', async () => {
    const api = installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([post({ trashed: true })]) }))
    const { unmount } = renderApp({ path: '/posts/drafts' })
    await screen.findByRole('heading', { name: '작성 중인 글' })
    await waitFor(() => expect(api.last('GET /posts')?.url).toContain('editing_state=DRAFT'))
    unmount()
    renderApp({ path: '/posts/trash' })
    await screen.findByRole('heading', { name: '휴지통' })
    await waitFor(() => expect(api.last('GET /posts')?.url).toContain('trashed=true'))
  })
})

// The real A02 editor is registered; these tests replace it to check both navigation targets.
const withoutEditor = realModules.filter((m) => m.id !== 'a02')

describe('A03 create, delete, restore, duplicate', () => {
  it('A03-R03 create sends an idempotency key, then opens the detail page when no editor is registered', async () => {
    const user = userEvent.setup()
    const created = post({ id: ids.p2, title: '새로 만든 글', revision: 0, synced_revision: null })
    const api = installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': page([]),
        'POST /posts': { status: 201, body: created },
        [`GET /posts/${ids.p2}`]: { body: created },
      }),
    )
    renderApp({ path: '/posts', modules: withoutEditor })
    await user.click((await screen.findAllByRole('button', { name: '새 글 쓰기' }))[0])
    const dialog = screen.getByRole('dialog', { name: '새 글 쓰기' })
    await user.type(within(dialog).getByLabelText(/제목/), '새로 만든 글')
    await user.click(within(dialog).getByRole('button', { name: '글 만들기' }))
    await screen.findByRole('heading', { name: '새로 만든 글', level: 1 })
    const sent = api.last('POST /posts')?.body as { title: string; idempotency_key: string }
    expect(sent.title).toBe('새로 만든 글')
    expect(sent.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
    expect(api.last('POST /posts')?.headers.get('X-CSRFToken')).toBe('tok-1')
  })

  it('A03-R03 create navigates to the editor route once A02 registered it', async () => {
    const user = userEvent.setup()
    const a02 = registerModule({
      id: 'a02',
      routes: [{ id: 'a02.editor', path: '/posts/:postId/edit', load: async () => ({ default: () => <p>편집기 화면</p> }), layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true }],
    })
    installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([]), 'POST /posts': { status: 201, body: post({ id: ids.p2, revision: 0 }) } }))
    renderApp({ path: '/posts', modules: [...withoutEditor, a02] })
    await user.click((await screen.findAllByRole('button', { name: '새 글 쓰기' }))[0])
    await user.click(screen.getByRole('button', { name: '글 만들기' }))
    await screen.findByText('편집기 화면')
  })

  it('A03-R03 delete asks for confirmation, then moves to trash (DELETE) and says so', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([post({ title: '지울 글' })]), [`DELETE /posts/${ids.p1}`]: { status: 204 } }))
    renderApp({ path: '/posts' })
    await user.click(await screen.findByRole('button', { name: '더 보기 지울 글' }))
    await user.click(screen.getByRole('menuitem', { name: '휴지통으로 이동' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/휴지통에서 언제든 복원/)).toBeInTheDocument()
    expect(api.count(`DELETE /posts/${ids.p1}`)).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '휴지통으로 이동' }))
    await screen.findByText(/휴지통으로 옮겼습니다/)
    expect(api.count(`DELETE /posts/${ids.p1}`)).toBe(1)
  })

  it('A03-R03 cancelling the delete dialog does not call the API', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([post({ title: '남길 글' })]) }))
    renderApp({ path: '/posts' })
    await user.click(await screen.findByRole('button', { name: '더 보기 남길 글' }))
    await user.click(screen.getByRole('menuitem', { name: '휴지통으로 이동' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.count(`DELETE /posts/${ids.p1}`)).toBe(0)
  })

  it('A03-R03 restore from the trash view calls POST restore', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /posts': page([post({ title: '버려진 글', trashed: true, trashed_at: '2026-12-11T00:00:00Z' })]),
        [`POST /posts/${ids.p1}/restore`]: { body: post({ title: '버려진 글' }) },
      }),
    )
    renderApp({ path: '/posts/trash' })
    await user.click(await screen.findByRole('button', { name: /복원 버려진 글/ }))
    await screen.findByText(/복원했습니다/)
    expect(api.count(`POST /posts/${ids.p1}/restore`)).toBe(1)
  })

  it('A03-R03 duplicate posts an idempotency key and opens the copy', async () => {
    const user = userEvent.setup()
    const copy = post({ id: ids.p3, title: '첫 번째 글 (복사본)', revision: 1 })
    const api = installFakeApi(
      loggedInApi({
        ...lookups(),
        [`GET /posts/${ids.p1}`]: { body: post() },
        [`POST /posts/${ids.p1}/duplicate`]: { status: 201, body: copy },
        [`GET /posts/${ids.p3}`]: { body: copy },
      }),
    )
    renderApp({ path: `/posts/${ids.p1}` })
    await user.click(await screen.findByRole('button', { name: '복제하기' }))
    await screen.findByRole('heading', { name: '첫 번째 글 (복사본)', level: 1 })
    const dupBody = api.last(`POST /posts/${ids.p1}/duplicate`)?.body as { idempotency_key: string } | undefined
    expect(dupBody?.idempotency_key).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('A03-R03 favorite toggle is a flag change without base_revision', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({ ...lookups(), 'GET /posts': page([post({ title: '별표 글' })]), [`PATCH /posts/${ids.p1}`]: { body: post({ favorite: true }) } }),
    )
    renderApp({ path: '/posts' })
    await user.click(await screen.findByRole('button', { name: /즐겨찾기 별표 글/ }))
    await waitFor(() => expect(api.count(`PATCH /posts/${ids.p1}`)).toBe(1))
    expect(api.last(`PATCH /posts/${ids.p1}`)?.body).toEqual({ favorite: true })
  })
})

describe('A03 post detail', () => {
  it('UX-14 says where the post stands and puts the matching next step first', async () => {
    const api = (p: object) => installFakeApi(loggedInApi({ ...lookups(), [`GET /posts/${ids.p1}`]: { body: post(p) } }))
    api({ editing_state: 'ACTIVE', revision: 3, published_revision: 2 })
    const first = renderApp({ path: `/posts/${ids.p1}` })
    const stale = await screen.findByRole('region', { name: '발행한 뒤 내용을 고쳤습니다' })
    expect(within(stale).getByRole('link', { name: '발행' })).not.toHaveClass('btn-quiet')
    expect(within(stale).getByRole('link', { name: '편집' })).toHaveClass('btn-quiet')
    first.unmount()
    api({ editing_state: 'DRAFT', published_revision: null })
    renderApp({ path: `/posts/${ids.p1}` })
    const draft = await screen.findByRole('region', { name: '아직 쓰고 있는 글입니다' })
    expect(within(draft).getByRole('link', { name: '편집' })).not.toHaveClass('btn-quiet')
    // Descriptions are not part of the names.
    expect(screen.getByRole('button', { name: '보관하기' })).toHaveAccessibleDescription('기본 목록에서 숨깁니다')
  })

  it('UX-14 the list opens with the category of the address already chosen', async () => {
    const api = installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([post()]) }))
    renderApp({ path: `/posts?category_id=${ids.c2}` })
    await screen.findByRole('list', { name: '게시글 목록' })
    await waitFor(() => expect(screen.getByLabelText('분류')).toHaveValue(ids.c2))
    expect(api.last('GET /posts')?.url ?? '').toContain(`category_id=${ids.c2}`)
  })

  it('A03-R03 links to the versions, Drive and reference pages of the registered modules', async () => {
    installFakeApi(loggedInApi({ ...lookups(), [`GET /posts/${ids.p1}`]: { body: post() } }))
    renderApp({ path: `/posts/${ids.p1}` })
    // The side menu also has a "참고 자료" entry (/references); the post's own link points to its references.
    await screen.findByRole('link', { name: '버전 기록' })
    const refs = screen.getAllByRole('link', { name: '참고 자료' }).map((l) => l.getAttribute('href'))
    expect(refs).toContain(`/posts/${ids.p1}/references`)
    expect(screen.getByRole('link', { name: '버전 기록' })).toHaveAttribute('href', `/posts/${ids.p1}/versions`)
    expect(screen.getByRole('link', { name: 'Drive 저장 상태' })).toHaveAttribute('href', `/posts/${ids.p1}/drive`)
    // The side menu also has a "발행" entry (/publish/github); the post's own action carries the post id.
    expect(within(screen.getByRole('main')).getByRole('link', { name: '발행' })).toHaveAttribute('href', `/publish/github?post_id=${ids.p1}`)
  })

  it('A03-R03 shows meta in Korean: slug, category, tags, editing/sync/publish status', async () => {
    installFakeApi(
      loggedInApi({
        ...lookups(),
        [`GET /posts/${ids.p1}`]: { body: post({ category_id: ids.c2, tag_ids: [ids.t1, ids.t2], slug: 'my-slug', synced_revision: 2, revision: 3, published_revision: 3, editing_state: 'ACTIVE' }) },
      }),
    )
    renderApp({ path: `/posts/${ids.p1}` })
    await screen.findByRole('heading', { name: '첫 번째 글', level: 1 })
    expect(screen.getByText('my-slug')).toBeInTheDocument()
    expect(screen.getByText('개발 › 프론트엔드')).toBeInTheDocument()
    expect(screen.getByText('react, 테스트')).toBeInTheDocument()
    expect(screen.getByText('Drive 저장 대기 중 (최근 변경 있음)')).toBeInTheDocument()
    expect(screen.getByText('현재 내용 발행됨')).toBeInTheDocument()
    expect(screen.getByText('작성 완료', { selector: '.st span' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(ACTIVE|DRAFT)\b/)
  })

  it('A03-R03 another user\'s post is a 404 with a clear message and an exit', async () => {
    installFakeApi(loggedInApi({ ...lookups() }))
    renderApp({ path: '/posts/99999999-9999-4999-8999-999999999999' })
    expect(await screen.findByText('글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '게시글 목록으로' })).toBeInTheDocument()
  })

  it('A03-R03 409 REVISION_CONFLICT on meta edit shows a Korean message and reload fetches the latest', async () => {
    const user = userEvent.setup()
    let title = '옛 제목'
    let revision = 3
    const api = installFakeApi(
      loggedInApi({
        ...lookups(),
        [`GET /posts/${ids.p1}`]: () => ({ body: post({ title, revision, synced_revision: revision }) }),
        [`PATCH /posts/${ids.p1}`]: () => ({
          status: 409,
          body: errorBody('REVISION_CONFLICT', 'conflict', { details: { current_revision: 5, current_content_hash: 'x', current_updated_at: '2026-12-12T00:00:00Z', base_revision: 3 } }),
        }),
      }),
    )
    renderApp({ path: `/posts/${ids.p1}` })
    await user.click(await screen.findByRole('button', { name: '글 정보 수정' }))
    const title_ = screen.getByLabelText('제목')
    await user.clear(title_)
    await user.type(title_, '내가 바꾼 제목')
    await user.click(screen.getByRole('button', { name: '저장' }))
    const alert = await screen.findByText(/다른 곳에서 이 글이 먼저 수정되었습니다 \(현재 수정본 5\)/)
    expect(alert).toBeInTheDocument()
    expect(api.last(`PATCH /posts/${ids.p1}`)?.body).toEqual({ base_revision: 3, title: '내가 바꾼 제목' })
    title = '다른 곳에서 바꾼 제목'
    revision = 5
    await user.click(screen.getByRole('button', { name: '최신 내용 불러오기' }))
    await screen.findByRole('heading', { name: '다른 곳에서 바꾼 제목', level: 1 })
    expect(screen.queryByText(/다른 곳에서 이 글이 먼저 수정되었습니다/)).not.toBeInTheDocument()
  })

  it('A03-R03 trashed posts show a notice and cannot be edited, only restored', async () => {
    installFakeApi(loggedInApi({ ...lookups(), [`GET /posts/${ids.p1}`]: { body: post({ trashed: true, trashed_at: '2026-12-11T00:00:00Z' }) } }))
    renderApp({ path: `/posts/${ids.p1}` })
    await screen.findByText(/이 글은 휴지통에 있습니다/)
    expect(screen.getByRole('button', { name: '휴지통에서 복원' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '글 정보 수정' })).not.toBeInTheDocument()
  })

  it('A03-R03 delete from detail confirms first', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({ ...lookups(), [`GET /posts/${ids.p1}`]: { body: post() }, [`DELETE /posts/${ids.p1}`]: { status: 204 } }),
    )
    renderApp({ path: `/posts/${ids.p1}` })
    await user.click(await screen.findByRole('button', { name: '휴지통으로 이동' }))
    expect(api.count(`DELETE /posts/${ids.p1}`)).toBe(0)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '휴지통으로 이동' }))
    await waitFor(() => expect(api.count(`DELETE /posts/${ids.p1}`)).toBe(1))
  })
})

describe('A03 dashboard', () => {
  it('A03-R05 shows the counts, the last draft first, and every post once', async () => {
    const many = Array.from({ length: 7 }, (_, i) => post({ id: `00000000-0000-4000-8000-00000000010${i}`, title: `최근 글 ${i + 1}` }))
    installFakeApi(
      loggedInApi({
        ...lookups(),
        'GET /dashboard': { body: { total: 12, draft: 4, published_current: 2, recent: many, drafts: many.slice(0, 2) } },
      }),
    )
    renderApp({ path: '/dashboard' })
    await screen.findByText('12')
    expect(screen.getByText('전체 글')).toBeInTheDocument()
    expect(screen.getByText('현재 내용 발행됨')).toBeInTheDocument()
    const hero = screen.getByRole('region', { name: '마지막으로 쓰던 글' })
    expect(within(hero).getByRole('heading', { name: '최근 글 1' })).toBeInTheDocument()
    expect(within(hero).getByRole('link', { name: '이어 쓰기' })).toHaveAttribute('href', `/posts/${many[0].id}/edit`)
    const drafts = screen.getByRole('region', { name: '작성 중인 다른 글' })
    expect(within(drafts).getAllByRole('listitem')).toHaveLength(1)
    const recent = screen.getByRole('region', { name: '최근 수정한 글' })
    expect(within(recent).getAllByRole('listitem')).toHaveLength(5)
    expect(within(recent).queryByText('최근 글 1')).not.toBeInTheDocument()
  })

  it('A03-R05 empty dashboard has a first-post action; error has retry', async () => {
    const api = installFakeApi(loggedInApi({ ...lookups(), 'GET /dashboard': { body: { total: 0, draft: 0, published_current: 0, recent: [], drafts: [] } } }))
    const { unmount } = renderApp({ path: '/dashboard' })
    await screen.findByText('아직 글이 없습니다.')
    expect(screen.getByRole('button', { name: '첫 글 쓰기' })).toBeInTheDocument()
    unmount()
    api.set('GET /dashboard', { status: 503, body: errorBody('SERVICE_UNAVAILABLE', 'x') })
    renderApp({ path: '/dashboard' })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
  })
})

describe('A01-R03 header search', () => {
  it('Ctrl+K focuses the header search and submitting opens the post list searched by q', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ ...lookups(), 'GET /posts': page([post({ title: '리액트 정리' })]) }))
    const { router } = renderApp({ path: '/dashboard' })
    const box = await screen.findByRole('searchbox', { name: '글 검색' })
    await user.keyboard('{Control>}k{/Control}')
    // The header search takes focus on the next animation frame (the phone row is shown first), so wait for it.
    await waitFor(() => expect(box).toHaveFocus())
    await user.type(box, '리액트{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toBe('/posts'))
    expect(router.state.location.search).toBe('?q=%EB%A6%AC%EC%95%A1%ED%8A%B8')
    await waitFor(() => expect(api.last('GET /posts')?.url).toContain('q=%EB%A6%AC%EC%95%A1%ED%8A%B8'))
    expect(screen.getByRole('searchbox', { name: '제목·본문·태그 검색' })).toHaveValue('리액트')
  })
})

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, loggedInApi, renderApp, SIDEBAR_RECENT_KEY } from '../../test/harness'
import { MemoryRecoveryStore, setRecoveryStoreOverride } from './recovery'
import { clickMenuItem, installDraftApi, openMoreMenu, POST_ID, postFixture, snapshotFixture } from './testkit'

const CAT_A = '50000000-0000-4000-8000-00000000000a'
const TAG_A = '60000000-0000-4000-8000-00000000000a'
const TAG_NEW = '60000000-0000-4000-8000-00000000000b'
const cat = (id: string, name: string) => ({ id, name, parent_id: null, post_count: 0, created_at: '2026-12-01T00:00:00Z' })
const tag = (id: string, name: string) => ({ id, name, post_count: 0, created_at: '2026-12-01T00:00:00Z' })

beforeAll(async () => {
  await import('./EditorPage')
  await import('./SidePanel')
}, 30_000)
beforeEach(() => {
  const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  window.sessionStorage.clear()
  window.localStorage.clear()
  setRecoveryStoreOverride(new MemoryRecoveryStore())
})
afterEach(() => {
  setRecoveryStoreOverride(null)
  vi.unstubAllGlobals()
})

function api(extra: Record<string, unknown> = {}) {
  return installDraftApi(
    loggedInApi({
      [`GET /posts/${POST_ID}`]: { body: postFixture() },
      [`GET /posts/${POST_ID}/document`]: { body: snapshotFixture() },
      'GET /storage/drive/status': { body: { connected: false, connection_status: 'NOT_CONNECTED', state: 'NOT_SYNCED' } },
      'GET /categories': { body: { items: [cat(CAT_A, '일상')], next_cursor: null } },
      'GET /tags': { body: { items: [tag(TAG_A, '여행')], next_cursor: null } },
      ...(extra as Record<string, never>),
    }),
  )
}

describe('A02 editor UX phase 1', () => {
  it('has exactly one h1 on the new-post and the edit page', async () => {
    installDraftApi(loggedInApi())
    const first = renderApp({ path: '/posts/new' })
    await screen.findByLabelText('제목')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('글 쓰기')
    first.unmount()

    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    await screen.findByLabelText('제목')
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('글 편집')
  })

  it('a new post has a disabled 발행 with a visible reason and no category/tag controls', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    await screen.findByLabelText('제목')
    const publish = screen.getByRole('button', { name: '발행' })
    expect(publish).toHaveAttribute('aria-disabled', 'true')
    const reason = screen.getByText('본문을 쓰고 저장하면 발행할 수 있습니다.')
    expect(publish.getAttribute('aria-describedby')).toBe(reason.id)
    expect(screen.queryByLabelText('분류')).toBeNull()
    expect(screen.queryByRole('button', { name: '태그 추가' })).toBeNull()
  })

  it('pressing the disabled 발행 says why in the message banner', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    await screen.findByLabelText('제목')
    await userEvent.setup().click(screen.getByRole('button', { name: '발행' }))
    expect(screen.getAllByText('본문을 쓰고 저장하면 발행할 수 있습니다.').length).toBeGreaterThanOrEqual(2)
  })

  it('a saved clean post navigates to the publish screen with its id; unsaved changes disable it', async () => {
    api({ [`PATCH /posts/${POST_ID}`]: ({ body }: { body: { title: string } }) => ({ body: postFixture({ title: body.title, revision: 4 }) }) })
    const { router } = renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    const publish = screen.getByRole('button', { name: '발행' })
    expect(publish).toHaveAttribute('aria-disabled', 'false')
    await user.type(screen.getByLabelText('제목'), '!')
    await waitFor(() => expect(screen.getByRole('button', { name: '발행' })).toHaveAttribute('aria-disabled', 'true'))
    await user.click(screen.getByRole('button', { name: '발행' }))
    expect(router.state.location.pathname).toBe(`/posts/${POST_ID}/edit`)
    // Saving by hand finishes the pending change: the button works again.
    await clickMenuItem(user, '지금 저장')
    await waitFor(() => expect(screen.getByRole('button', { name: '발행' })).toHaveAttribute('aria-disabled', 'false'), { timeout: 5000 })
    await user.click(screen.getByRole('button', { name: '발행' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/publish/github'))
    expect(router.state.location.search).toBe(`?post_id=${POST_ID}`)
  })

  it('the save status reads 저장됨 with Drive as secondary text', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    await screen.findByLabelText('제목')
    expect(await screen.findByTestId('a02-drive-status')).toHaveTextContent('Drive 연결 안 됨')
    const text = screen.getByTestId('a02-save-status').textContent ?? ''
    expect(text).toContain('저장됨')
    expect(text).not.toMatch(/수정본|revision/)
  })

  it('changing the category PATCHes only category_id, without base_revision', async () => {
    const d = api({ [`PATCH /posts/${POST_ID}`]: ({ body }: { body: { category_id?: string | null } }) => ({ body: postFixture({ category_id: body.category_id ?? null }) }) })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    // Under the title, without opening anything.
    const select = await screen.findByLabelText('분류')
    await waitFor(() => expect(select).not.toBeDisabled())
    expect(screen.getByRole('option', { name: '분류 없음' })).toBeInTheDocument()
    await user.selectOptions(select, CAT_A)
    await waitFor(() => expect(d.api.count(`PATCH /posts/${POST_ID}`)).toBe(1))
    expect(d.api.last(`PATCH /posts/${POST_ID}`)?.body).toEqual({ category_id: CAT_A })
    expect(await screen.findByText('분류를 저장했습니다.')).toBeInTheDocument()
    await user.selectOptions(select, '')
    await waitFor(() => expect(d.api.count(`PATCH /posts/${POST_ID}`)).toBe(2))
    expect(d.api.last(`PATCH /posts/${POST_ID}`)?.body).toEqual({ category_id: null })
  })

  it('toggling a tag PATCHes tag_ids; a failure shows an inline alert and restores the box', async () => {
    const d = api({ [`PATCH /posts/${POST_ID}`]: { status: 500, body: errorBody('INTERNAL', '서버 오류') } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await user.click(screen.getByRole('button', { name: '태그 추가' }))
    const box = await screen.findByRole('checkbox', { name: '여행' })
    await user.click(box)
    await waitFor(() => expect(d.api.count(`PATCH /posts/${POST_ID}`)).toBeGreaterThanOrEqual(1))
    expect(d.api.last(`PATCH /posts/${POST_ID}`)?.body).toEqual({ tag_ids: [TAG_A] })
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '여행' })).not.toBeChecked())
  })

  it('creates a tag inline (POST /tags) and selects it with a PATCH', async () => {
    const d = api({
      'POST /tags': ({ body }: { body: { name: string } }) => ({ status: 201, body: tag(TAG_NEW, body.name) }),
      [`PATCH /posts/${POST_ID}`]: ({ body }: { body: { tag_ids: string[] } }) => ({ body: postFixture({ tag_ids: body.tag_ids }) }),
    })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await user.click(screen.getByRole('button', { name: '태그 추가' }))
    await screen.findByRole('checkbox', { name: '여행' })
    await user.type(screen.getByLabelText('새 태그'), '맛집')
    await user.click(screen.getByRole('button', { name: '새 태그 만들기' }))
    await waitFor(() => expect(d.api.count('POST /tags')).toBe(1))
    expect(d.api.last('POST /tags')?.body).toEqual({ name: '맛집' })
    await waitFor(() => expect(d.api.count(`PATCH /posts/${POST_ID}`)).toBe(1))
    expect(d.api.last(`PATCH /posts/${POST_ID}`)?.body).toEqual({ tag_ids: [TAG_NEW] })
    expect(await screen.findByText(/태그 '맛집'를 만들고 골랐습니다/)).toBeInTheDocument()
  })
})

describe('A02 composer replaces the toolbar', () => {
  it('has no formatting toolbar; the composer with its attach and send buttons is there', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    await screen.findByLabelText('제목')
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.getByRole('button', { name: '더 보기' })).toHaveAttribute('aria-haspopup', 'menu')
    expect(screen.getByRole('combobox', { name: '블록 입력' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '파일 첨부' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '블록 추가' })).toBeInTheDocument()
  })
})

describe('사이드바 "새 글"', () => {
  it('is drawn as the one filled primary button in the menu', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    await screen.findByLabelText('제목')
    const link = screen.getByRole('link', { name: '새 글' })
    expect(link).toHaveClass('ws-link-cta')
    expect(link).toHaveAttribute('href', '/posts/new')
    expect(document.querySelectorAll('.ws-link-cta')).toHaveLength(1)
  })
})

describe('편집 화면 상단 바의 ⋯ 메뉴', () => {
  it('opens with every item, Esc closes it and focus returns to the button', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    const button = screen.getByRole('button', { name: '더 보기' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await openMoreMenu(user)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    const names = screen.getAllByRole('menuitem').map((el) => el.textContent)
    expect(names).toEqual(['Markdown 원문', '중요 버전으로 지정', 'Markdown 내보내기', '지금 저장', '글 상세 보기'])
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()
  })

  it('closes on an outside press', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await openMoreMenu(user)
    await user.click(screen.getByLabelText('제목'))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('"Markdown 원문" switches the view; 미리보기 then offers 편집으로', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await clickMenuItem(user, 'Markdown 원문')
    expect(await screen.findByLabelText('Markdown 원문')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '미리보기' }))
    expect(screen.getByRole('button', { name: '편집으로' })).toBeInTheDocument()
  })

  it('the 글 정보 button opens and closes the shell panel (closed at first, no generic open row)', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    expect(screen.queryByRole('button', { name: '글 정보 열기' })).toBeNull()
    expect(screen.queryByRole('complementary')).toBeNull()
    const button = screen.getByRole('button', { name: '글 정보' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await user.click(button)
    const panel = await screen.findByRole('complementary')
    expect(button).toHaveAttribute('aria-expanded', 'true')
    // What the ⋯ menu does is offered here by name too.
    await user.click(await within(panel).findByRole('button', { name: 'Markdown 원문 보기' }))
    expect(await screen.findByLabelText('Markdown 원문')).toBeInTheDocument()
    await user.click(await within(panel).findByRole('button', { name: '블록 편집으로 돌아가기' }))
    await user.click(within(panel).getByRole('button', { name: '중요 버전으로 지정' }))
    expect(screen.getByRole('dialog', { name: '중요 버전으로 지정' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(button)
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('a locked post keeps the old unavailable rules (aria-disabled, focusable, inert)', async () => {
    installDraftApi(loggedInApi({ [`GET /posts/${POST_ID}`]: { body: postFixture({ trashed: true }) }, [`GET /posts/${POST_ID}/document`]: { body: snapshotFixture() } }))
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByText(/휴지통에 있어 읽기만 할 수 있습니다/)
    await openMoreMenu(user)
    expect(screen.getByRole('menuitem', { name: '지금 저장' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitem', { name: '중요 버전으로 지정' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitem', { name: 'Markdown 내보내기' })).not.toHaveAttribute('aria-disabled')
    // Pressing an unavailable item does nothing and keeps the menu open.
    await user.click(screen.getByRole('menuitem', { name: '중요 버전으로 지정' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('a new post cannot be marked as an important version yet', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    await screen.findByLabelText('제목')
    await openMoreMenu(userEvent.setup())
    expect(screen.getByRole('menuitem', { name: '중요 버전으로 지정' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitem', { name: '지금 저장' })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('menuitem', { name: '게시글 목록' })).toBeInTheDocument()
  })

  it('arrow keys, Home and End move through the items; Tab closes the menu and returns focus to the button', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    const button = await openMoreMenu(user)
    const items = screen.getAllByRole('menuitem')
    expect(items[0]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(items[items.length - 1]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(items[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(items[items.length - 1]).toHaveFocus()
    await user.keyboard('{Tab}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button).toHaveFocus()
  })

  it('the link item opens with Space too', async () => {
    api()
    const { router } = renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await openMoreMenu(user)
    screen.getByRole('menuitem', { name: '글 상세 보기' }).focus()
    await user.keyboard(' ')
    await waitFor(() => expect(router.state.location.pathname).toBe(`/posts/${POST_ID}`))
  })

  it('chosen tags show under the title and can be taken off there; Esc closes the tag list', async () => {
    const d = api({ [`GET /posts/${POST_ID}`]: { body: postFixture({ tag_ids: [TAG_A] }) }, [`PATCH /posts/${POST_ID}`]: { body: postFixture({ tag_ids: [] }) } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    const add = await screen.findByRole('button', { name: '태그 추가' })
    await user.click(add)
    await user.click(await screen.findByLabelText('새 태그'))
    await user.keyboard('{Escape}')
    expect(screen.queryByLabelText('새 태그')).toBeNull()
    expect(add).toHaveFocus()
    await user.click(await screen.findByRole('button', { name: '여행 태그 빼기' }))
    await waitFor(() => expect(d.api.last(`PATCH /posts/${POST_ID}`)?.body).toEqual({ tag_ids: [] }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '여행 태그 빼기' })).toBeNull())
  })

  it('a category is shown with its parents', async () => {
    api({ 'GET /categories': { body: { items: [cat(CAT_A, 'RAG 연구'), { ...cat(TAG_A, '임베딩'), parent_id: CAT_A }], next_cursor: null } } })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    expect(await screen.findByRole('option', { name: 'RAG 연구 › 임베딩' })).toBeInTheDocument()
  })

  it('the view pill: 미리보기 in blocks and Markdown, 편집으로 goes back to the mode it came from', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await clickMenuItem(user, 'Markdown 원문')
    expect(await screen.findByLabelText('Markdown 원문')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '미리보기' }))
    await user.click(await screen.findByRole('button', { name: '편집으로' }))
    expect(await screen.findByLabelText('Markdown 원문')).toBeInTheDocument()
    await clickMenuItem(user, '블록 편집으로')
    expect(await screen.findByRole('combobox', { name: '블록 입력' })).toBeVisible()
  })
})

describe('사이드바 최근 글과 저장', () => {
  it('the recent list is read again after a save, not after every title keystroke', async () => {
    const d = api({ [`PATCH /posts/${POST_ID}`]: ({ body }: { body: { title: string } }) => ({ body: postFixture({ title: body.title, revision: 4 }) }) })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const user = userEvent.setup()
    await screen.findByLabelText('제목')
    await waitFor(() => expect(d.api.count(SIDEBAR_RECENT_KEY)).toBeGreaterThanOrEqual(1))
    const before = d.api.count(SIDEBAR_RECENT_KEY)
    await user.type(screen.getByLabelText('제목'), '가나다')
    expect(d.api.count(SIDEBAR_RECENT_KEY)).toBe(before)
    await clickMenuItem(user, '지금 저장')
    await waitFor(() => expect(d.api.count(SIDEBAR_RECENT_KEY)).toBeGreaterThan(before), { timeout: 5000 })
  })
})

describe('빈 새 글 화면', () => {
  it('asks what to write, puts the caret in the composer and offers other ways to start', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    const box = await screen.findByRole('combobox', { name: '블록 입력' })
    expect(screen.getByTestId('a02-empty-guide')).toHaveTextContent('무엇을 쓸까요?')
    expect(screen.getByTestId('a02-empty-guide')).toHaveTextContent('한 문단씩 쓰고 Enter를 누르세요.')
    await waitFor(() => expect(box).toHaveFocus())
    const starts = within(screen.getByRole('group', { name: '다른 방법으로 시작' }))
    expect(starts.getByRole('link', { name: 'Markdown 파일 가져오기' })).toHaveAttribute('href', '/posts/import')
    expect(starts.getByRole('link', { name: '쓰던 글 보기' })).toHaveAttribute('href', '/posts/drafts')
  })

  it('파일 opens the file picker', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    await screen.findByRole('combobox', { name: '블록 입력' })
    const click = vi.spyOn(screen.getByTestId('a02-file-input'), 'click')
    await userEvent.setup().click(screen.getByRole('button', { name: '파일 첨부' }))
    expect(click).toHaveBeenCalled()
  })

  it('the guide goes away with the first block, and the composer is the same element', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    const box = await screen.findByRole('combobox', { name: '블록 입력' })
    const user = userEvent.setup()
    await user.type(box, '첫 블록{Enter}')
    await waitFor(() => expect(screen.queryByTestId('a02-empty-guide')).toBeNull())
    expect(screen.queryByRole('group', { name: '다른 방법으로 시작' })).toBeNull()
    expect(screen.getByRole('combobox', { name: '블록 입력' })).toBe(box)
  })

  it('Enter in the title goes on to the composer and never writes a line break', async () => {
    api()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const title = await screen.findByLabelText('제목')
    const user = userEvent.setup()
    await user.click(title)
    await user.keyboard('{Enter}')
    expect(title).toHaveValue('첫 글')
    expect(screen.getByRole('combobox', { name: '블록 입력' })).toHaveFocus()
  })
})

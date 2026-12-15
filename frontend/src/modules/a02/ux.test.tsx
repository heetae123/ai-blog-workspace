import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, loggedInApi, renderApp } from '../../test/harness'
import { MemoryRecoveryStore, setRecoveryStoreOverride } from './recovery'
import { installDraftApi, POST_ID, postFixture, snapshotFixture } from './testkit'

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
    expect(screen.getByText('저장하면 분류와 태그를 정할 수 있습니다.')).toBeInTheDocument()
    expect(screen.queryByLabelText('분류')).toBeNull()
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
    await user.click(screen.getByRole('button', { name: '지금 저장' }))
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
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull()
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

describe('새 글 화면: 좁은 화면에서는 글 정보가 접힌다', () => {
  it('folds category/tags and less used actions under one summary at phone width', async () => {
    const original = window.matchMedia
    window.matchMedia = ((q: string) => ({ matches: q.includes('640px'), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
    try {
      api()
      renderApp({ path: `/posts/${POST_ID}/edit` })
      const summary = await screen.findByText('분류·태그·더 보기')
      const fold = summary.closest('details')
      expect(fold).not.toBeNull()
      expect(fold).not.toHaveAttribute('open')
      expect(fold!.querySelector('[data-testid="a02-meta"], [data-testid="a02-meta-unsaved"]')).not.toBeNull()
      expect(screen.getByRole('button', { name: '지금 저장' }).closest('details')).toBeNull()
    } finally {
      window.matchMedia = original
    }
  })
})

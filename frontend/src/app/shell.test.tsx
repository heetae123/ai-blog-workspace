import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { account, errorBody, installFakeApi, loggedInApi, loggedOutApi, renderApp, SIDEBAR_RECENT_KEY } from '../test/harness'
import { a01 } from '../modules/a01/register'
import { a10 } from '../modules/a10/register'
import type { ModuleRegistration, NavigationGuard, RightPanelProps, RouteRegistration } from './registry/types'
import { useWorkspace } from './shell/contexts'

function Page({ title }: { title: string }) {
  return <h1>{title}</h1>
}
const page = (title: string) => () => Promise.resolve({ default: () => <Page title={title} /> })

function testRoute(id: string, path: string, title: string, extra: Partial<RouteRegistration> = {}): RouteRegistration {
  return { id, path, load: page(title), layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true, ...extra }
}

const guardState: { guard: NavigationGuard | null; saveDraft: ReturnType<typeof vi.fn>; discard: ReturnType<typeof vi.fn> } = {
  guard: null,
  saveDraft: vi.fn(),
  discard: vi.fn(),
}

function EditorPage() {
  const ws = useWorkspace()
  const { setNavigationGuard } = ws
  const { setPayload } = ws.rightPanel
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    setNavigationGuard({ dirty, saveDraft: guardState.saveDraft as NavigationGuard['saveDraft'], discard: guardState.discard as NavigationGuard['discard'] })
    return () => setNavigationGuard(null)
  }, [setNavigationGuard, dirty])
  useEffect(() => {
    setPayload({ words: 42 })
  }, [setPayload])
  return (
    <div>
      <h1>편집기</h1>
      <button type="button" onClick={() => setDirty(true)}>
        내용 바꾸기
      </button>
    </div>
  )
}

function SidePanel({ payload, close }: RightPanelProps) {
  return (
    <div>
      <p>글자 수 {(payload as { words?: number } | undefined)?.words ?? 0}</p>
      <button type="button" onClick={close}>
        패널 내부 닫기
      </button>
    </div>
  )
}

function Boom(): never {
  throw new Error('boom')
}

const menu = (group: 'quick' | 'learning' | 'system', order: number, label: string, icon: 'posts' | 'jobs' | 'graph' | 'drafts' = 'posts') => ({
  group,
  label,
  order,
  icon,
})

const testModules: ModuleRegistration[] = [
  a01,
  a10,
  {
    id: 'a03',
    routes: [
      testRoute('a03.posts', '/posts', '전체 게시글 화면', { menu: menu('learning', 10, '전체 게시글') }),
      testRoute('a03.drafts', '/posts/drafts', '작성 중 화면', { menu: menu('learning', 20, '작성 중인 게시글', 'drafts') }),
      testRoute('a03.broken', '/broken', '', { load: () => Promise.resolve({ default: Boom }) }),
    ],
  },
  {
    id: 'a02',
    routes: [
      testRoute('a02.editor', '/posts/:postId/edit', '', {
        load: () => Promise.resolve({ default: EditorPage }),
        rightPanel: { title: '편집 정보', defaultOpen: true, load: () => Promise.resolve({ default: SidePanel }) },
      }),
    ],
  },
  {
    id: 'a09',
    routes: [testRoute('a09.jobs', '/jobs', '작업 목록 화면', { menu: { ...menu('system', 20, '작업 모니터링', 'jobs'), badge: 'jobs.failed' } })],
  },
  {
    id: 'a11',
    routes: [testRoute('a11.logs', '/admin/logs', '시스템 로그 화면', { roles: ['ADMIN'], menu: menu('system', 30, '시스템 로그') })],
  },
]

const nav = () => screen.getByRole('navigation', { name: '주 메뉴' })

beforeEach(() => {
  window.localStorage.clear()
  guardState.saveDraft = vi.fn().mockResolvedValue({ ok: true, revision: 3 })
  guardState.discard = vi.fn()
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.style.removeProperty('font-size')
})

describe('A01 auth gate and routing', () => {
  it('A01-R07 a logged-out visitor is redirected to /login and the original path is kept for after login', async () => {
    installFakeApi(loggedOutApi())
    const { router } = renderApp({ path: '/jobs', modules: testModules })
    expect(await screen.findByRole('form', { name: '이메일 로그인' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.search).toBe('?next=%2Fjobs')
  })

  it('A01-R07 GET /auth/csrf is called once at start', async () => {
    const api = installFakeApi(loggedOutApi())
    renderApp({ path: '/', modules: testModules })
    await screen.findByRole('form', { name: '이메일 로그인' })
    expect(api.count('GET /auth/csrf')).toBe(1)
  })

  it('A01-R07 a logged-in visitor of /login goes home', async () => {
    installFakeApi(loggedInApi())
    const { router } = renderApp({ path: '/login', modules: testModules })
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/')
  })

  it('A01-R07 a server failure on /auth/me shows a retry, not the login page', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /auth/me': { status: 500, body: errorBody('INTERNAL_ERROR', '서버 오류') } }))
    renderApp({ path: '/', modules: testModules })
    expect(await screen.findByText('로그인 상태를 확인하지 못했습니다.')).toBeInTheDocument()
    api.set('GET /auth/me', { body: account })
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
  })

  it('A01-R07 an unknown path shows the 404 page inside the shell with an exit', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/no/such/page', modules: testModules })
    expect(await screen.findByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: '홈으로 이동' }))
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
  })

  it('A01-R07 a route the role may not open shows a Korean permission screen', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/me': { body: { ...account, role: 'USER' } } }))
    renderApp({ path: '/admin/logs', modules: testModules })
    expect(await screen.findByText('이 화면을 볼 권한이 없습니다.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '시스템 로그' })).not.toBeInTheDocument()
  })

  it('A01-R04 an error in one page is contained to the page and clears when the user navigates', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    installFakeApi(loggedInApi())
    renderApp({ path: '/broken', modules: testModules })
    expect(await screen.findByText('화면을 표시하지 못했습니다.')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: '전체 게시글' }))
    expect(await screen.findByRole('heading', { name: '전체 게시글 화면' })).toBeInTheDocument()
    spy.mockRestore()
  })

  it('A01-R04 a page whose code fails to download can be retried', async () => {
    let attempts = 0
    const flaky: ModuleRegistration = {
      id: 'a06',
      routes: [
        testRoute('a06.assets', '/assets', '', {
          load: () => {
            attempts += 1
            return attempts === 1 ? Promise.reject(new Error('chunk failed')) : Promise.resolve({ default: () => <Page title="자산 화면" /> })
          },
        }),
      ],
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    installFakeApi(loggedInApi())
    renderApp({ path: '/assets', modules: [a01, a10, flaky] })
    expect(await screen.findByText('화면을 표시하지 못했습니다.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '다시 불러오기' }))
    expect(await screen.findByRole('heading', { name: '자산 화면' })).toBeInTheDocument()
    spy.mockRestore()
  })
})

describe('A01 layout and menu', () => {
  it('A01-R02 menu shows groups in order with ordered items, the active entry is marked, and the home screen lists them', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts', modules: testModules })
    const nav = await screen.findByRole('navigation', { name: '주 메뉴' })
    const text = nav.textContent ?? ''
    expect(text.indexOf('홈')).toBeLessThan(text.indexOf('학습 관리'))
    expect(text.indexOf('학습 관리')).toBeLessThan(text.indexOf('시스템'))
    expect(text.indexOf('전체 게시글')).toBeLessThan(text.indexOf('작성 중인 게시글'))
    expect(within(nav).getByRole('link', { name: '전체 게시글' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: '홈' })).not.toHaveAttribute('aria-current')
    // not-yet-built features have no entries
    expect(within(nav).queryByRole('link', { name: '지식 그래프' })).not.toBeInTheDocument()
    await userEvent.click(within(nav).getByRole('link', { name: '홈' }))
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
    const main = screen.getByRole('main')
    expect(within(main).getByRole('link', { name: '작성 중인 게시글' })).toHaveAttribute('href', '/posts/drafts')
  })

  it('A01-R02 a group can be folded and the state is stored per account', async () => {
    installFakeApi(loggedInApi())
    const first = renderApp({ path: '/', modules: testModules })
    const toggle = await screen.findByRole('button', { name: /학습 관리/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav()).queryByRole('link', { name: '전체 게시글' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem(`aibw.ui.v1.${account.id}`)).toContain('"learning":true')
    first.unmount()
    renderApp({ path: '/', modules: testModules })
    expect(await screen.findByRole('button', { name: /학습 관리/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it('A01-R01 the sidebar collapses to icons, keeps accessible names, and the choice is restored', async () => {
    installFakeApi(loggedInApi())
    const first = renderApp({ path: '/', modules: testModules })
    await userEvent.click(await screen.findByRole('button', { name: '메뉴 접기' }))
    const link = within(nav()).getByRole('link', { name: '전체 게시글' })
    expect(link).toHaveAttribute('title', '전체 게시글')
    expect(document.querySelector('.ws')).toHaveClass('ws--collapsed')
    first.unmount()
    renderApp({ path: '/', modules: testModules })
    await screen.findByRole('button', { name: '메뉴 펼치기' })
    expect(document.querySelector('.ws')).toHaveClass('ws--collapsed')
  })

  it('A01-R09 on small screens the menu opens and closes as a drawer (button, backdrop, Escape, navigation)', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/', modules: testModules })
    const opener = await screen.findByRole('button', { name: '메뉴 열기' })
    expect(opener).toHaveAttribute('aria-expanded', 'false')
    const shell = document.querySelector('.ws')
    expect(shell).not.toHaveClass('ws--drawer-open')

    await userEvent.click(opener)
    expect(shell).toHaveClass('ws--drawer-open')
    expect(screen.getAllByRole('button', { name: '메뉴 닫기' }).length).toBeGreaterThan(0)
    await userEvent.keyboard('{Escape}')
    expect(shell).not.toHaveClass('ws--drawer-open')

    await userEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
    await userEvent.click(document.querySelector('.ws-backdrop') as HTMLElement)
    expect(shell).not.toHaveClass('ws--drawer-open')

    await userEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
    await userEvent.click(within(nav()).getByRole('link', { name: '전체 게시글' }))
    expect(await screen.findByRole('heading', { name: '전체 게시글 화면' })).toBeInTheDocument()
    expect(shell).not.toHaveClass('ws--drawer-open')
  })

  it('A01-R10 the account theme and font size are applied to the document; failure falls back to defaults', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/preferences': { body: { theme: 'dark', language: 'ko', font_scale: 1.2, notifications: true } } }))
    renderApp({ path: '/', modules: testModules })
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'))
    expect(document.documentElement.style.fontSize).toBe('120%')
  })

  it('A01-R10 a failing preferences request leaves the defaults without an error banner', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/preferences': { status: 500, body: errorBody('INTERNAL_ERROR', '서버 오류') } }))
    renderApp({ path: '/', modules: testModules })
    await screen.findByRole('heading', { name: '작업 공간' })
    expect(document.documentElement.dataset.theme).toBeUndefined()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('A01 badges', () => {
  it('A01-R03 jobs and notification counts appear when the endpoints answer', async () => {
    installFakeApi(
      loggedInApi({
        'GET /jobs/summary': { body: { active: 1, failed: 3, review_required: 0, generated_at: '2026-12-12T00:00:00Z' } },
        'GET /notifications': { body: { items: [], next_cursor: null, unread_count: 5 } },
      }),
    )
    renderApp({ path: '/', modules: testModules })
    expect(await screen.findByRole('link', { name: '작업 모니터링 (3)' })).toBeInTheDocument()
    expect(await screen.findByLabelText('읽지 않은 알림 5개')).toBeInTheDocument()
  })

  it('A01-R03 the header unread count links to the notifications screen when it is registered', async () => {
    installFakeApi(loggedInApi({ 'GET /notifications': { body: { items: [], next_cursor: null, unread_count: 2 } } }))
    const notifications: ModuleRegistration = {
      id: 'a11',
      routes: [
        {
          id: 'a11.notifications',
          path: '/notifications',
          load: () => Promise.resolve({ default: () => <h1>알림 화면</h1> }),
          layout: 'workspace',
          access: 'authenticated',
          roles: ['ADMIN', 'USER'],
          enabled: true,
        },
      ],
    }
    renderApp({ path: '/', modules: [...testModules.filter((m) => m.id !== 'a11'), notifications] })
    expect(await screen.findByRole('link', { name: '읽지 않은 알림 2개, 알림 보기' })).toHaveAttribute('href', '/notifications')
  })

  it('A01-R03 a 404 from /notifications and /jobs/summary shows nothing and no error banner', async () => {
    const api = installFakeApi(loggedInApi()) // unmatched endpoints answer 404
    renderApp({ path: '/', modules: testModules })
    await screen.findByRole('heading', { name: '작업 공간' })
    await waitFor(() => expect(api.count('GET /notifications')).toBe(1))
    await waitFor(() => expect(api.count('GET /jobs/summary')).toBe(1))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/읽지 않은 알림/)).not.toBeInTheDocument()
    expect(within(nav()).getByRole('link', { name: '작업 모니터링' })).toBeInTheDocument()
    // not logged out by a 404
    expect(screen.getByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
  })
})

describe('A01 right panel', () => {
  it('A01-R05 on a narrow screen (overlay panel) the panel starts closed until the user opens it', async () => {
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query === '(max-width: 1024px)',
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    )
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts/7/edit', modules: testModules })
    expect(await screen.findByRole('button', { name: '편집 정보 열기' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: '편집 정보' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '편집 정보 열기' }))
    expect(await screen.findByRole('complementary', { name: '편집 정보' })).toBeInTheDocument()
  })

  it('A01-R05 the panel opens by default on its page, gets the payload, closes, reopens, resizes, and is restored', async () => {
    installFakeApi(loggedInApi())
    const first = renderApp({ path: '/posts/7/edit', modules: testModules })
    const panel = await screen.findByRole('complementary', { name: '편집 정보' })
    expect(await within(panel).findByText('글자 수 42')).toBeInTheDocument()
    expect(panel.style.getPropertyValue('--panel-width')).toBe('320px')

    await userEvent.click(within(panel).getByRole('button', { name: '패널 넓게' }))
    expect(screen.getByRole('complementary', { name: '편집 정보' }).style.getPropertyValue('--panel-width')).toBe('360px')

    await userEvent.click(within(panel).getByRole('button', { name: '패널 내부 닫기' }))
    expect(screen.queryByRole('complementary', { name: '편집 정보' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '편집 정보 열기' }))
    expect(await screen.findByRole('complementary', { name: '편집 정보' })).toBeInTheDocument()

    first.unmount()
    renderApp({ path: '/posts/7/edit', modules: testModules })
    expect((await screen.findByRole('complementary', { name: '편집 정보' })).style.getPropertyValue('--panel-width')).toBe('360px')
  })

  it('A01-R05 a closed state is restored and the width stays within the allowed range', async () => {
    installFakeApi(loggedInApi())
    window.localStorage.setItem(`aibw.ui.v1.${account.id}`, JSON.stringify({ panels: { 'a02.editor': { open: false, width: 9999 } } }))
    renderApp({ path: '/posts/7/edit', modules: testModules })
    await userEvent.click(await screen.findByRole('button', { name: '편집 정보 열기' }))
    const panel = await screen.findByRole('complementary', { name: '편집 정보' })
    expect(panel.style.getPropertyValue('--panel-width')).toBe('560px')
    expect(within(panel).getByRole('button', { name: '패널 넓게' })).toBeDisabled()
  })

  it('A01-R05 pages without a registered panel show no panel and no open button', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts', modules: testModules })
    await screen.findByRole('heading', { name: '전체 게시글 화면' })
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '편집 정보 열기' })).not.toBeInTheDocument()
  })

  it('A01-R10 corrupt stored UI state falls back to defaults', async () => {
    installFakeApi(loggedInApi())
    window.localStorage.setItem(`aibw.ui.v1.${account.id}`, '{not json')
    renderApp({ path: '/', modules: testModules })
    expect(await screen.findByRole('button', { name: '메뉴 접기' })).toBeInTheDocument()
  })
})

describe('A01 unsaved-change guard', () => {
  async function openDirtyEditor() {
    const user = userEvent.setup()
    installFakeApi(loggedInApi({ 'POST /auth/logout': { status: 204 } }))
    const view = renderApp({ path: '/posts/7/edit', modules: testModules })
    await user.click(await screen.findByRole('button', { name: '내용 바꾸기' }))
    return { user, view }
  }

  it('A01-R07 a clean page leaves without a prompt', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts/7/edit', modules: testModules })
    await screen.findByRole('heading', { name: '편집기' })
    await userEvent.click(screen.getByRole('link', { name: '전체 게시글' }))
    expect(await screen.findByRole('heading', { name: '전체 게시글 화면' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('A01-R07 leaving a dirty page asks first; "계속 편집" stays', async () => {
    const { user, view } = await openDirtyEditor()
    await user.click(screen.getByRole('link', { name: '전체 게시글' }))
    const dialog = await screen.findByRole('dialog', { name: '저장하지 않은 변경 사항이 있습니다' })
    await user.click(within(dialog).getByRole('button', { name: '계속 편집' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(view.router.state.location.pathname).toBe('/posts/7/edit')
    expect(guardState.saveDraft).not.toHaveBeenCalled()
  })

  it('A01-R07 "저장 후 이동" navigates only after the save was acknowledged', async () => {
    const { user, view } = await openDirtyEditor()
    await user.click(screen.getByRole('link', { name: '전체 게시글' }))
    await user.click(await screen.findByRole('button', { name: '저장 후 이동' }))
    expect(await screen.findByRole('heading', { name: '전체 게시글 화면' })).toBeInTheDocument()
    expect(guardState.saveDraft).toHaveBeenCalledTimes(1)
    expect(view.router.state.location.pathname).toBe('/posts')
  })

  it('A01-R07 a failed save keeps the user on the page with the content and says so', async () => {
    guardState.saveDraft = vi.fn().mockResolvedValue({ ok: false })
    const { user, view } = await openDirtyEditor()
    await user.click(screen.getByRole('link', { name: '전체 게시글' }))
    await user.click(await screen.findByRole('button', { name: '저장 후 이동' }))
    expect(await screen.findByText(/저장하지 못했습니다/)).toBeInTheDocument()
    expect(view.router.state.location.pathname).toBe('/posts/7/edit')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('A01-R07 "저장하지 않고 이동" discards and navigates', async () => {
    const { user } = await openDirtyEditor()
    await user.click(screen.getByRole('link', { name: '전체 게시글' }))
    await user.click(await screen.findByRole('button', { name: '저장하지 않고 이동' }))
    expect(await screen.findByRole('heading', { name: '전체 게시글 화면' })).toBeInTheDocument()
    expect(guardState.discard).toHaveBeenCalledTimes(1)
  })

  it('A01-R07 Escape in the prompt keeps editing', async () => {
    const { user, view } = await openDirtyEditor()
    await user.click(screen.getByRole('link', { name: '전체 게시글' }))
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(view.router.state.location.pathname).toBe('/posts/7/edit')
  })

  it('A01-R07 logout of a dirty page is guarded too, and runs after "저장 후 이동"', async () => {
    const { user } = await openDirtyEditor()
    const api = installFakeApi(loggedInApi({ 'POST /auth/logout': { status: 204 } }))
    await user.click(screen.getByRole('button', { name: '로그아웃' }))
    expect(api.count('POST /auth/logout')).toBe(0)
    await user.click(await screen.findByRole('button', { name: '저장 후 이동' }))
    await waitFor(() => expect(api.count('POST /auth/logout')).toBe(1))
  })

  it('A01-R07 a dirty page registers beforeunload and a clean page does not', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const { user } = await openDirtyEditor()
    expect(add.mock.calls.some(([type]) => type === 'beforeunload')).toBe(true)
    const handler = add.mock.calls.find(([type]) => type === 'beforeunload')?.[1] as (e: BeforeUnloadEvent) => void
    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
    handler(event)
    expect(event.defaultPrevented).toBe(true)
    await user.click(screen.getByRole('link', { name: '전체 게시글' }))
    add.mockRestore()
  })

  it('A01-R07 when the session expires with unsaved changes the redirect to /login is guarded', async () => {
    const { user, view } = await openDirtyEditor()
    const api = installFakeApi(loggedInApi())
    api.set('GET /auth/me', { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    // any other request that finds the session gone re-checks /auth/me
    api.set('GET /auth/preferences', { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    await act(async () => {
      await view.queryClient.refetchQueries({ queryKey: ['auth', 'preferences'] }).catch(() => undefined)
    })
    const dialog = await screen.findByRole('dialog', { name: '저장하지 않은 변경 사항이 있습니다' })
    expect(view.router.state.location.pathname).toBe('/posts/7/edit')
    await user.click(within(dialog).getByRole('button', { name: '저장하지 않고 이동' }))
    expect(await screen.findByRole('form', { name: '이메일 로그인' })).toBeInTheDocument()
  })

  it('A01-R07 session expiry on a clean page goes straight to /login', async () => {
    const api = installFakeApi(loggedInApi())
    const view = renderApp({ path: '/posts', modules: testModules })
    await screen.findByRole('heading', { name: '전체 게시글 화면' })
    api.set('GET /auth/me', { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: ['auth', 'me'] })
    })
    expect(await screen.findByRole('form', { name: '이메일 로그인' })).toBeInTheDocument()
  })
})

describe('A01 header and logout', () => {
  it('A01-R03 the header shows the account and role, and logout returns to the login screen', async () => {
    const api = installFakeApi(loggedInApi({ 'POST /auth/logout': { status: 204 } }))
    renderApp({ path: '/', modules: testModules })
    expect(await screen.findByText('me@example.com')).toBeInTheDocument()
    expect(screen.getByText('관리자')).toBeInTheDocument()
    api.set('GET /auth/me', { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    await userEvent.click(screen.getByRole('button', { name: '로그아웃' }))
    expect(await screen.findByRole('form', { name: '이메일 로그인' })).toBeInTheDocument()
    expect(api.last('POST /auth/logout')?.headers.get('X-CSRFToken')).toBe('tok-1')
  })

  it('A01-R03 a failed logout keeps the user in the workspace and says so', async () => {
    installFakeApi(loggedInApi({ 'POST /auth/logout': { status: 500, body: errorBody('INTERNAL_ERROR', '서버에서 오류가 발생했습니다.') } }))
    renderApp({ path: '/', modules: testModules })
    await userEvent.click(await screen.findByRole('button', { name: '로그아웃' }))
    expect(await screen.findByText(/로그아웃하지 못했습니다/)).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '주 메뉴' })).toBeInTheDocument()
  })

  it('A01-R03 the settings link in the header opens the account settings', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/preferences': { body: { theme: 'system', language: 'ko', font_scale: 1, notifications: true } } }))
    renderApp({ path: '/', modules: testModules })
    await userEvent.click(await screen.findByRole('link', { name: '설정' }))
    expect(await screen.findByRole('heading', { name: '계정 정보' })).toBeInTheDocument()
  })
})

describe('A01 S1 review fixes', () => {
  it('L-8 /settings opens the account settings instead of the 404 page', async () => {
    installFakeApi(loggedInApi({ 'GET /auth/preferences': { body: { theme: 'system', language: 'ko', font_scale: 1, notifications: true } } }))
    renderApp({ path: '/settings', modules: testModules })
    expect(await screen.findByRole('heading', { name: '계정 정보' })).toBeInTheDocument()
  })

  it('L-9 logging out with an already expired session still ends at the login screen', async () => {
    const api = installFakeApi(loggedInApi({ 'POST /auth/logout': { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') } }))
    renderApp({ path: '/', modules: testModules })
    const button = await screen.findByRole('button', { name: '로그아웃' })
    api.set('GET /auth/me', { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    await userEvent.click(button)
    // The cache is cleared one tick after the redirect and the login page may re-render: look the form
    // up again until it holds, instead of asserting on a node that can be replaced in between.
    await waitFor(() => expect(screen.getByRole('form', { name: '이메일 로그인' })).toBeInTheDocument())
    expect(screen.queryByText(/로그아웃하지 못했습니다/)).not.toBeInTheDocument()
  })

  it('L-9 session expiry clears the query cache when the shell is left', async () => {
    const api = installFakeApi(loggedInApi())
    const view = renderApp({ path: '/posts', modules: testModules })
    await screen.findByRole('heading', { name: '전체 게시글 화면' })
    view.queryClient.setQueryData(['connections'], [{ provider: 'GITHUB' }])
    api.set('GET /auth/me', { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    await act(async () => {
      await view.queryClient.invalidateQueries({ queryKey: ['auth', 'me'] })
    })
    await screen.findByRole('form', { name: '이메일 로그인' })
    await waitFor(() => expect(view.queryClient.getQueryData(['connections'])).toBeUndefined())
  })
})


describe('A01 sidebar: default-collapsed groups', () => {
  it('starts every group but the current page\'s collapsed, and an explicit choice wins', async () => {
    installFakeApi(loggedInApi())
    const first = renderApp({ path: '/posts/drafts', modules: testModules, groupsOpen: false })
    expect(await screen.findByRole('button', { name: /학습 관리/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /시스템/ })).toHaveAttribute('aria-expanded', 'false')
    expect(within(nav()).queryByRole('link', { name: '작업 모니터링' })).not.toBeInTheDocument()
    // Opening a collapsed group records the choice for the account.
    await userEvent.click(screen.getByRole('button', { name: /시스템/ }))
    expect(screen.getByRole('button', { name: /시스템/ })).toHaveAttribute('aria-expanded', 'true')
    expect(window.localStorage.getItem(`aibw.ui.v1.${account.id}`)).toContain('"system":false')
    // Closing the current group is an explicit choice too and is kept on the next visit.
    await userEvent.click(screen.getByRole('button', { name: /학습 관리/ }))
    first.unmount()
    renderApp({ path: '/posts/drafts', modules: testModules, groupsOpen: false })
    expect(await screen.findByRole('button', { name: /학습 관리/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: /시스템/ })).toHaveAttribute('aria-expanded', 'true')
  })

  it('a page outside every menu group leaves all groups collapsed', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts/7/edit', modules: testModules, groupsOpen: false })
    expect(await screen.findByRole('button', { name: /학습 관리/ })).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('A01 sidebar: 최근 글', () => {
  const item = (id: string, title: string) => ({ id, title, slug: id, trashed: false, updated_at: '2026-12-10T01:00:00Z' })

  it('lists recent posts as editor links and marks the open one', async () => {
    const api = installFakeApi(
      loggedInApi({ [SIDEBAR_RECENT_KEY]: { body: { items: [item('p1', '첫 글'), item('p2', ''), { ...item('p3', '버린 글'), trashed: true }], next_cursor: null } } }),
    )
    renderApp({ path: '/posts/p1/edit', modules: testModules })
    const list = await screen.findByRole('list', { name: '최근 글' })
    const first = within(list).getByRole('link', { name: '첫 글' })
    expect(first).toHaveAttribute('href', '/posts/p1/edit')
    expect(first).toHaveAttribute('aria-current', 'page')
    expect(first).toHaveClass('active')
    const second = within(list).getByRole('link', { name: '제목 없음' })
    expect(second).toHaveAttribute('href', '/posts/p2/edit')
    expect(second).not.toHaveAttribute('aria-current')
    expect(within(list).queryByRole('link', { name: '버린 글' })).not.toBeInTheDocument()
    expect(api.last(SIDEBAR_RECENT_KEY)?.url).toContain('sort=UPDATED_DESC&limit=10')
  })

  it('says so quietly when there are no posts, and never breaks the shell on an error', async () => {
    installFakeApi(loggedInApi())
    const first = renderApp({ path: '/', modules: testModules })
    expect(await screen.findByText('아직 글이 없습니다.')).toBeInTheDocument()
    first.unmount()
    installFakeApi(loggedInApi({ [SIDEBAR_RECENT_KEY]: { status: 500, body: errorBody('INTERNAL', '서버 오류') } }))
    renderApp({ path: '/', modules: testModules })
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
    expect(await screen.findByText('최근 글을 불러오지 못했습니다.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('A01 right panel: openFromPage', () => {
  it('a panel the page opens itself starts closed and gets no generic open row', async () => {
    installFakeApi(loggedInApi())
    const modules = testModules.map((m) =>
      m.id !== 'a02'
        ? m
        : {
            ...m,
            routes: m.routes.map((r) => (r.rightPanel ? { ...r, rightPanel: { ...r.rightPanel, defaultOpen: false, openFromPage: true } } : r)),
          },
    )
    renderApp({ path: '/posts/7/edit', modules })
    await screen.findByRole('heading', { name: '편집기' })
    expect(screen.queryByRole('complementary', { name: '편집 정보' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '편집 정보 열기' })).not.toBeInTheDocument()
  })
})

describe('A01 notification preference', () => {
  it('"작업 알림 받기" off hides the unread count in the header and menu (notifications are still stored)', async () => {
    installFakeApi(
      loggedInApi({
        'GET /auth/preferences': { body: { theme: 'system', language: 'ko', font_scale: 1, notifications: false } },
        'GET /notifications': { body: { items: [], next_cursor: null, unread_count: 4 } },
        'GET /jobs/summary': { body: { active: 0, failed: 3, review_required: 0, generated_at: '2026-12-12T00:00:00Z' } },
      }),
    )
    renderApp({ path: '/', modules: testModules })
    // other counts still show, so the badges have loaded
    expect(await screen.findByRole('link', { name: '작업 모니터링 (3)' })).toBeInTheDocument()
    expect(screen.queryByLabelText(/읽지 않은 알림/)).not.toBeInTheDocument()
  })
})

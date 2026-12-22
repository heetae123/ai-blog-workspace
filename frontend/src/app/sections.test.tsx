import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeApi, loggedInApi, renderApp } from '../test/harness'
import { a01 } from '../modules/a01/register'
import { a10 } from '../modules/a10/register'
import type { ModuleRegistration, RouteRegistration } from './registry/types'
import { SECTIONS, sectionMenuPath, sectionTabsFor } from '../shared/sections'

const route = (id: string, path: string, title: string, extra: Partial<RouteRegistration> = {}): RouteRegistration => ({
  id,
  path,
  load: () => Promise.resolve({ default: () => <h1>{title}</h1> }),
  layout: 'workspace',
  access: 'authenticated',
  roles: ['ADMIN', 'USER'],
  enabled: true,
  ...extra,
})
const modules: ModuleRegistration[] = [
  a01,
  a10,
  {
    id: 'a03',
    routes: [
      route('a03.posts', '/posts', '전체 화면', { menu: { group: 'main', label: '글', order: 20, icon: 'posts' } }),
      route('a03.drafts', '/posts/drafts', '작성 중 화면'),
      route('a03.post', '/posts/:postId', '글 상세 화면'),
    ],
  },
  {
    id: 'a09',
    routes: [route('a09.jobs', '/jobs', '작업 화면'), route('a09.job', '/jobs/:jobId', '작업 상세 화면')],
  },
  { id: 'a11', routes: [route('a11.notifications', '/notifications', '알림 화면', { menu: { group: 'personal', label: '알림·작업', order: 10, icon: 'bell' } })] },
]
const nav = () => screen.getByRole('navigation', { name: '주 메뉴' })
const tabBar = () => screen.queryByRole('navigation', { name: '글 구역' })

beforeEach(() => window.localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('section tabs (MODULE_CONTRACTS 11.4)', () => {
  it('shows the 글 tabs on /posts/drafts with 작성 중 current, in contract order', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts/drafts', modules })
    await screen.findByRole('heading', { name: '작성 중 화면' })
    const tabs = screen.getByRole('navigation', { name: '글 구역' })
    const links = within(tabs).getAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual(['전체', '작성 중', '분류', '태그', '휴지통'])
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/posts', '/posts/drafts', '/categories', '/tags', '/posts/trash'])
    expect(tabs.querySelectorAll('[aria-current]')).toHaveLength(1)
    expect(within(tabs).getByRole('link', { name: '작성 중' })).toHaveAttribute('aria-current', 'page')
    // the tab bar sits above the page content
    expect(tabs.compareDocumentPosition(screen.getByRole('heading', { name: '작성 중 화면' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is absent on a path that is not a tab (post detail) and on pages outside every section', async () => {
    installFakeApi(loggedInApi())
    const detail = renderApp({ path: '/posts/7', modules })
    await screen.findByRole('heading', { name: '글 상세 화면' })
    expect(tabBar()).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: /구역/ })).not.toBeInTheDocument()
    detail.unmount()
    renderApp({ path: '/', modules })
    await screen.findByRole('heading', { name: '작업 공간' })
    expect(screen.queryByRole('navigation', { name: /구역/ })).not.toBeInTheDocument()
  })

  it('a tab click moves the current tab and the menu keeps the one section entry current', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts', modules })
    await screen.findByRole('heading', { name: '전체 화면' })
    expect(within(tabBar()!).getByRole('link', { name: '전체' })).toHaveAttribute('aria-current', 'page')
    await userEvent.click(within(tabBar()!).getByRole('link', { name: '작성 중' }))
    await screen.findByRole('heading', { name: '작성 중 화면' })
    expect(within(tabBar()!).getByRole('link', { name: '작성 중' })).toHaveAttribute('aria-current', 'page')
    expect(within(tabBar()!).getByRole('link', { name: '전체' })).not.toHaveAttribute('aria-current')
    expect(nav().querySelectorAll('[aria-current]')).toHaveLength(1)
  })

  it('on /posts/drafts the single current menu entry is 글', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/posts/drafts', modules })
    await screen.findByRole('heading', { name: '작성 중 화면' })
    expect(nav().querySelectorAll('[aria-current]')).toHaveLength(1)
    expect(within(nav()).getByRole('link', { name: '글' })).toHaveAttribute('aria-current', 'true')
  })

  it('on /jobs the single current menu entry is 알림·작업, and the tab bar belongs to that section', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/jobs', modules })
    await screen.findByRole('heading', { name: '작업 화면' })
    expect(nav().querySelectorAll('[aria-current]')).toHaveLength(1)
    expect(within(nav()).getByRole('link', { name: '알림·작업' })).toHaveAttribute('aria-current', 'true')
    const tabs = screen.getByRole('navigation', { name: '알림·작업 구역' })
    expect(within(tabs).getByRole('link', { name: '작업 현황' })).toHaveAttribute('aria-current', 'page')
    expect(within(tabs).getByRole('link', { name: '알림' })).toHaveAttribute('href', '/notifications')
  })

  it('below a tab (/jobs/12) the menu entry stays current but there is no tab bar', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/jobs/12', modules })
    await screen.findByRole('heading', { name: '작업 상세 화면' })
    expect(screen.queryByRole('navigation', { name: /구역/ })).not.toBeInTheDocument()
    expect(within(nav()).getByRole('link', { name: '알림·작업' })).toHaveAttribute('aria-current', 'true')
  })
})

describe('shared/sections.ts', () => {
  it('every section starts with its menu entry and has unique tab paths', () => {
    const all = SECTIONS.flatMap((s) => s.tabs.map((t) => t.path))
    expect(new Set(all).size).toBe(all.length)
    for (const s of SECTIONS) expect(s.tabs[0].path).toBe(s.menuPath)
  })

  it('sectionTabsFor matches exact tab paths only; sectionMenuPath also maps descendants, longest tab first', () => {
    expect(sectionTabsFor('/posts/drafts')?.current.label).toBe('작성 중')
    expect(sectionTabsFor('/posts/drafts/')?.current.label).toBe('작성 중')
    expect(sectionTabsFor('/posts/7')).toBeNull()
    expect(sectionTabsFor('/jobs/12')).toBeNull()
    expect(sectionMenuPath('/jobs/12')).toBe('/notifications')
    expect(sectionMenuPath('/posts/drafts')).toBe('/posts')
    expect(sectionMenuPath('/storage/sync')).toBe('/settings/connections')
    expect(sectionMenuPath('/posts/7')).toBe('/posts')
    expect(sectionMenuPath('/graph')).toBeNull()
    expect(sectionMenuPath('/')).toBeNull()
  })
})

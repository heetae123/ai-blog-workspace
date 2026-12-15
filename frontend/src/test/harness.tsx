import { render } from '@testing-library/react'
import { QueryClient } from '@tanstack/react-query'
import { vi } from 'vitest'
import { App } from '../app/App'
import { createRegistry } from '../app/registry/registry'
import type { ModuleRegistration } from '../app/registry/types'
import { modules as realModules } from '../app/registry/modules'
import { createTestRouter } from '../app/router/createAppRouter'
import { createQueryClient } from '../shared/api/queries'
import { rememberCsrfToken } from '../shared/api/csrf'

export interface FakeReply {
  status?: number
  body?: unknown
  headers?: Record<string, string>
}
export type Handler = FakeReply | ((req: { body: unknown; url: string; headers: Headers }) => FakeReply | Promise<FakeReply>)
export interface Call {
  method: string
  path: string
  url: string
  body: unknown
  headers: Headers
}

export const account = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'me@example.com',
  role: 'ADMIN' as const,
  active: true,
  created_at: '2026-12-01T00:00:00Z',
  last_login_at: '2026-12-10T01:00:00Z',
  has_password: true,
  google_login_linked: false,
}

export const defaultPreferences = { theme: 'system', language: 'ko', font_scale: 1, notifications: true }

export function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { code, message, trace_id: 'trace-test-1', retryable: false, ...extra }
}

/** The sidebar's 최근 글 request. It is recorded under this key (never under "GET /posts", so it does not disturb those tests); without a handler it answers an empty page. */
export const SIDEBAR_RECENT_KEY = 'GET /posts?recent'

/** Fake fetch keyed by "METHOD /path" (no /api/v1 prefix, no query). Unmatched calls are 404 Error bodies. */
export function installFakeApi(handlers: Record<string, Handler>) {
  const calls: Call[] = []
  const table = new Map(Object.entries(handlers))
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    const isSidebarRecent = method === 'GET' && /\/posts\?sort=UPDATED_DESC&limit=10$/.test(url)
    const path = isSidebarRecent ? '/posts?recent' : url.replace(/^\/api\/v1/, '').split('?')[0]
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
    calls.push({ method, path, url, body, headers })
    if (isSidebarRecent && !table.has(SIDEBAR_RECENT_KEY)) return jsonResponse({ body: { items: [], next_cursor: null } })
    const handler = table.get(`${method} ${path}`)
    if (!handler) {
      return jsonResponse({ status: 404, body: errorBody('NOT_FOUND', '요청한 대상을 찾을 수 없습니다.') })
    }
    const reply = typeof handler === 'function' ? await handler({ body, url, headers }) : handler
    return jsonResponse(reply)
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    calls,
    set(key: string, handler: Handler) {
      table.set(key, handler)
    },
    count: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key).length,
    last: (key: string) => [...calls].reverse().find((c) => `${c.method} ${c.path}` === key),
  }
}

function jsonResponse(reply: FakeReply): Response {
  const status = reply.status ?? 200
  if (status === 204) return new Response(null, { status })
  return new Response(JSON.stringify(reply.body ?? {}), {
    status,
    headers: { 'Content-Type': 'application/json', ...reply.headers },
  })
}

/** Handlers for a logged-in session. Individual tests override entries. */
export function loggedInApi(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'GET /auth/csrf': { body: { csrf_token: 'tok-1', header_name: 'X-CSRFToken' } },
    'GET /auth/me': { body: account },
    'GET /auth/preferences': { body: defaultPreferences },
    ...extra,
  }
}

export function loggedOutApi(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'GET /auth/csrf': { body: { csrf_token: 'tok-1', header_name: 'X-CSRFToken' } },
    'GET /auth/me': { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') },
    ...extra,
  }
}

export interface RenderOptions {
  path?: string
  modules?: readonly ModuleRegistration[]
  queryClient?: QueryClient
  /** Account whose per-account UI state is seeded (default: `account`). */
  accountId?: string
  /**
   * The sidebar starts with every menu group collapsed except the current page's. Tests that click menu links
   * would all need to expand groups first, so the groups start open here; pass false to see the real default.
   */
  groupsOpen?: boolean
}

/** Marks every menu group as expanded in the account's stored UI state (explicit choices already stored stay). */
function seedOpenGroups(accountId: string): void {
  const key = `aibw.ui.v1.${accountId}`
  let state: Record<string, unknown> = {}
  try {
    state = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Record<string, unknown>
  } catch {
    state = {}
  }
  const groups = { ...((state.collapsedGroups as Record<string, boolean> | undefined) ?? {}) }
  for (const g of ['learning', 'assets', 'publish', 'storage', 'system']) if (groups[g] === undefined) groups[g] = false
  window.localStorage.setItem(key, JSON.stringify({ ...state, collapsedGroups: groups }))
}

export function renderApp(options: RenderOptions = {}) {
  rememberCsrfToken(null)
  if (options.groupsOpen !== false) seedOpenGroups(options.accountId ?? account.id)
  const registry = createRegistry(options.modules ?? realModules)
  const router = createTestRouter(registry, [options.path ?? '/'])
  const queryClient = options.queryClient ?? createQueryClient()
  const utils = render(<App registry={registry} router={router} queryClient={queryClient} />)
  return { ...utils, router, queryClient, registry }
}

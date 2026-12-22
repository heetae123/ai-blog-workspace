import { MutationCache, QueryCache, QueryClient, useQuery } from '@tanstack/react-query'
import { ApiError, apiFetch } from './client'
import { fetchConnections, fetchJobSummary, fetchMe, fetchNotifications, fetchPreferences } from './auth'
import type { Account } from './models'
import type { components } from './schema'

export const queryKeys = {
  me: ['auth', 'me'] as const,
  preferences: ['auth', 'preferences'] as const,
  connections: ['auth', 'connections'] as const,
  jobSummary: ['jobs', 'summary'] as const,
  notifications: ['notifications', 'unread'] as const,
  // Under the A03 root so every A03 post mutation (which invalidates ['a03']) refreshes the sidebar list too.
  recentPosts: ['a03', 'posts', 'recent'] as const,
  dashboard: ['a03', 'dashboard'] as const,
  categories: ['a03', 'categories'] as const,
}

export function isAuthRequired(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401 && err.code === 'AUTH_REQUIRED'
}

/**
 * Client with one global rule: any other request that fails with 401 AUTH_REQUIRED means the session
 * ended, so the "me" query is re-checked. The auth gate then moves to /login (through the leave guard).
 */
export function createQueryClient(): QueryClient {
  const onError = (err: unknown) => {
    if (isAuthRequired(err)) void client.invalidateQueries({ queryKey: queryKeys.me })
  }
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (err, query) => {
        if (query.queryKey[0] === 'auth' && query.queryKey[1] === 'me') return
        onError(err)
      },
    }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } },
  })
  return client
}

export function useMe() {
  return useQuery<Account>({ queryKey: queryKeys.me, queryFn: ({ signal }) => fetchMe(signal), staleTime: 60_000 })
}

export function usePreferences(enabled = true) {
  return useQuery({ queryKey: queryKeys.preferences, queryFn: ({ signal }) => fetchPreferences(signal), enabled })
}

export function useConnections() {
  return useQuery({ queryKey: queryKeys.connections, queryFn: ({ signal }) => fetchConnections(signal), staleTime: 0 })
}

/**
 * Badge counts for menu entries and the header. Every failure (404 before A11 exists, offline, 5xx) is
 * swallowed: the count is simply unknown and nothing is shown, never an error banner.
 */
export interface BadgeCounts {
  'jobs.active'?: number
  'jobs.failed'?: number
  'jobs.review'?: number
  'notifications.unread'?: number
}

export function useBadgeCounts(enabled: boolean): BadgeCounts {
  const jobs = useQuery({
    queryKey: queryKeys.jobSummary,
    queryFn: ({ signal }) => fetchJobSummary(signal),
    enabled,
    refetchInterval: (q) => (q.state.status === 'error' ? false : 60_000),
  })
  const notifications = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: ({ signal }) => fetchNotifications(signal),
    enabled,
    refetchInterval: (q) => (q.state.status === 'error' ? false : 60_000),
  })
  const counts: BadgeCounts = {}
  if (jobs.data) {
    counts['jobs.active'] = jobs.data.active
    counts['jobs.failed'] = jobs.data.failed
    counts['jobs.review'] = jobs.data.review_required
  }
  if (notifications.data) counts['notifications.unread'] = notifications.data.unread_count
  return counts
}

/** Post counts and the newest posts of the home page (A03 draws them, A01 needs them for the first setup). */
export function useDashboard() {
  return useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: async ({ signal }) => (await apiFetch<components['schemas']['Dashboard']>('/dashboard', { signal })).data,
  })
}

type CategoryPage = components['schemas']['CategoryPage']

/** Every category (cursor pages of 100, at most 30 pages). */
export function useCategories() {
  return useQuery({
    queryKey: queryKeys.categories,
    queryFn: async ({ signal }) => {
      const items: CategoryPage['items'] = []
      let cursor: string | null = null
      for (let i = 0; i < 30; i += 1) {
        const page: CategoryPage = (await apiFetch<CategoryPage>(`/categories?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { signal })).data
        items.push(...page.items)
        cursor = page.next_cursor
        if (!cursor) break
      }
      return items
    },
  })
}

export type RecentPost = Pick<components['schemas']['Post'], 'id' | 'title' | 'trashed'>

/** The sidebar's "최근 글" list: the ten most recently updated posts, trashed ones left out. Failure leaves the list unknown, never an error. */
export function useRecentPosts(enabled = true) {
  return useQuery<RecentPost[]>({
    queryKey: queryKeys.recentPosts,
    queryFn: async ({ signal }) => {
      const page = (await apiFetch<components['schemas']['PostPage']>('/posts?sort=UPDATED_DESC&limit=10', { signal })).data
      return page.items.filter((p) => !p.trashed).slice(0, 10)
    },
    enabled,
    staleTime: 15_000,
  })
}

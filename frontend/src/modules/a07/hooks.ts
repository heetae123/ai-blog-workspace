import { useQuery } from '@tanstack/react-query'
import { useRegistry } from '../../app/shell/contexts'
import { getSettings, getStatus, getSummary } from './api'

export const a07Keys = {
  root: ['a07'] as const,
  settings: ['a07', 'settings'] as const,
  summary: ['a07', 'summary'] as const,
  status: (postId: string) => ['a07', 'status', postId] as const,
  post: (postId: string) => ['a07', 'post', postId] as const,
  posts: (q: string) => ['a07', 'posts', q] as const,
  history: (postId?: string) => ['a07', 'history', postId ?? 'all'] as const,
}

export function useSettings() {
  return useQuery({ queryKey: a07Keys.settings, queryFn: ({ signal }) => getSettings(signal), staleTime: 0 })
}

export function useSummary() {
  return useQuery({ queryKey: a07Keys.summary, queryFn: ({ signal }) => getSummary(signal), staleTime: 0 })
}

/** While a publish/unpublish job is running the status is polled slowly (database only on the server). */
export function usePublishStatus(postId: string) {
  return useQuery({
    queryKey: a07Keys.status(postId),
    queryFn: ({ signal }) => getStatus(postId, signal),
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.state === 'PUBLISHING' ? 5000 : false),
  })
}

export function useHasRoute(routeId: string): boolean {
  return useRegistry().routeById.has(routeId)
}

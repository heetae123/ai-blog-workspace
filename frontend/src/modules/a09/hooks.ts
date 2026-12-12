import { useQuery } from '@tanstack/react-query'
import { useRegistry } from '../../app/shell/contexts'
import { getJob } from './api'
import { isActive, pollInterval } from './util'

export const a09Keys = {
  root: ['a09'] as const,
  job: (id: string) => ['a09', 'job', id] as const,
  list: ['a09', 'list'] as const,
}

export function useHasRoute(routeId: string): boolean {
  return useRegistry().routeById.has(routeId)
}

/** One job. Polls every 3 s (15 s in a hidden tab) while it is active or a cancel is pending; stops at a resting state. */
export function useJob(id: string) {
  return useQuery({
    queryKey: a09Keys.job(id),
    queryFn: ({ signal }) => getJob(id, signal),
    staleTime: 0,
    refetchInterval: (q) => {
      const job = q.state.data
      if (q.state.status === 'error' || !job) return false
      return isActive(job) || job.cancel_requested ? pollInterval() : false
    },
  })
}

/** Where a job's post lives: the editor if A02 is present, else the detail page. */
export function usePostLink(): (postId: string) => string {
  const hasEditor = useHasRoute('a02.editor')
  return (postId) => (hasEditor ? `/posts/${postId}/edit` : `/posts/${postId}`)
}

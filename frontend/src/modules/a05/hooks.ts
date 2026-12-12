import { useQuery } from '@tanstack/react-query'
import { useRegistry } from '../../app/shell/contexts'
import { getDriveStatus } from './api'

export const a05Keys = {
  root: ['a05'] as const,
  status: (postId?: string) => ['a05', 'status', postId ?? 'all'] as const,
}

export function useDriveStatus(postId?: string) {
  return useQuery({ queryKey: a05Keys.status(postId), queryFn: ({ signal }) => getDriveStatus({ postId }, signal), staleTime: 0 })
}

export function useHasRoute(routeId: string): boolean {
  return useRegistry().routeById.has(routeId)
}

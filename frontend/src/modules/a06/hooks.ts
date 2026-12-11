import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useRegistry } from '../../app/shell/contexts'
import {
  getAsset,
  getAssetUsage,
  getPostTitle,
  getReference,
  listAssets,
  listPostReferences,
  listReferences,
  type AssetFilters,
  type ReferenceFilters,
} from './api'

export const a06Keys = {
  root: ['a06'] as const,
  assets: (f: AssetFilters) => ['a06', 'assets', f] as const,
  asset: (id: string) => ['a06', 'asset', id] as const,
  usage: (id: string) => ['a06', 'usage', id] as const,
  references: (f: ReferenceFilters) => ['a06', 'references', f] as const,
  reference: (id: string) => ['a06', 'reference', id] as const,
  postRefs: (postId: string) => ['a06', 'post-refs', postId] as const,
  post: (postId: string) => ['a06', 'post', postId] as const,
}

export function useAssetList(filters: AssetFilters) {
  return useInfiniteQuery({
    queryKey: a06Keys.assets(filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => listAssets(filters, pageParam, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
}

export function useAsset(id: string) {
  return useQuery({ queryKey: a06Keys.asset(id), queryFn: ({ signal }) => getAsset(id, signal), retry: false })
}

export function useAssetUsage(id: string) {
  return useQuery({ queryKey: a06Keys.usage(id), queryFn: ({ signal }) => getAssetUsage(id, signal), retry: false })
}

export function useReferenceList(filters: ReferenceFilters, enabled = true) {
  return useInfiniteQuery({
    queryKey: a06Keys.references(filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => listReferences(filters, pageParam, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled,
  })
}

export function useReference(id: string) {
  return useQuery({ queryKey: a06Keys.reference(id), queryFn: ({ signal }) => getReference(id, signal), retry: false })
}

export function usePostReferences(postId: string) {
  return useInfiniteQuery({
    queryKey: a06Keys.postRefs(postId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => listPostReferences(postId, pageParam, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    retry: false,
  })
}

export function usePostInfo(postId: string) {
  return useQuery({ queryKey: a06Keys.post(postId), queryFn: ({ signal }) => getPostTitle(postId, signal), retry: false })
}

/** True when another module registered a route with this id. */
export function useHasRoute(routeId: string): boolean {
  return useRegistry().routeById.has(routeId)
}

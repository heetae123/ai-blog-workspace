import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getGraph, listPostRelations, type GraphParams } from './api'

export const a08Keys = {
  root: ['a08'] as const,
  graph: (params: GraphParams) => ['a08', 'graph', params] as const,
  relations: (postId: string) => ['a08', 'relations', postId] as const,
}

export function useGraph(params: GraphParams, enabled: boolean) {
  return useQuery({ queryKey: a08Keys.graph(params), queryFn: ({ signal }) => getGraph(params, signal), enabled })
}

export function usePostRelations(postId: string) {
  return useQuery({ queryKey: a08Keys.relations(postId), queryFn: ({ signal }) => listPostRelations(postId, signal) })
}

/** True when the viewport is at most `px` wide. Without matchMedia (tests) it reports false. */
export function useNarrowViewport(px = 600): boolean {
  const query = `(max-width: ${px}px)`
  const [narrow, setNarrow] = useState(() => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false))
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(query)
    const onChange = () => setNarrow(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])
  return narrow
}

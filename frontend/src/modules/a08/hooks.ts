import { useQuery } from '@tanstack/react-query'
import { useRegistry } from '../../app/shell/contexts'
import { getGraph, listPostRelations, type GraphParams } from './api'

export { useCategories } from '../../shared/api/queries'

export const a08Keys = {
  root: ['a08'] as const,
  graph: (params: GraphParams) => ['a08', 'graph', params] as const,
  relations: (postId: string) => ['a08', 'relations', postId] as const,
}

export function useGraph(params: GraphParams, enabled: boolean) {
  return useQuery({ queryKey: a08Keys.graph(params), queryFn: ({ signal }) => getGraph(params, signal), enabled })
}

/** Editor route when A02 registered it, otherwise the post detail page (registry lookup only, no module import). */
export function usePostPath(): (id: string) => string {
  const hasEditor = useRegistry().routeById.has('a02.editor')
  return (id: string) => (hasEditor ? `/posts/${id}/edit` : `/posts/${id}`)
}

export function usePostRelations(postId: string) {
  return useQuery({ queryKey: a08Keys.relations(postId), queryFn: ({ signal }) => listPostRelations(postId, signal) })
}

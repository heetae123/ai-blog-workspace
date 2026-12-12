import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { useRegistry } from '../../app/shell/contexts'
import { listCategories, listTags } from './api'

export const a03Keys = {
  root: ['a03'] as const,
  categories: ['a03', 'categories'] as const,
  tags: ['a03', 'tags'] as const,
}

export function useCategories() {
  return useQuery({ queryKey: a03Keys.categories, queryFn: ({ signal }) => listCategories(signal) })
}

export function useTags() {
  return useQuery({ queryKey: a03Keys.tags, queryFn: ({ signal }) => listTags(signal) })
}

/** True when another module registered a route with this id (the menu and links only show what exists). */
export function useHasRoute(routeId: string): boolean {
  return useRegistry().routeById.has(routeId)
}

/** Editor route when A02 registered it, otherwise the detail page (no placeholder editor). */
export function usePostPath(): (id: string) => string {
  const hasEditor = useHasRoute('a02.editor')
  return (id: string) => (hasEditor ? `/posts/${id}/edit` : `/posts/${id}`)
}

export function useOpenPost(): (id: string) => void {
  const navigate = useNavigate()
  const path = usePostPath()
  return (id) => void navigate(path(id))
}

import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'

export { categoryLabel } from '../../shared/posts'

type S = components['schemas']

export type Graph = S['Graph']
export type GraphNode = S['GraphNode']
export type Relation = S['Relation']
export type RelationWrite = S['RelationWrite']
export type RelationPatch = S['RelationPatch']
export type RelationPage = S['RelationPage']
export type RelationType = Relation['type']
export type Post = S['Post']
export type Category = S['Category']

/** First page of the caller's posts matching `q` (the relation picker; A08 never imports A03). */
export async function listPosts(filters: { q?: string }, signal?: AbortSignal): Promise<S['PostPage']> {
  const qs = query({ ...filters, limit: 20 })
  return (await apiFetch<S['PostPage']>(`/posts${qs}`, { signal })).data
}

export interface GraphParams {
  post_id?: string
  depth?: number
  category_id?: string
  types?: readonly RelationType[]
  include_isolated?: boolean
  include_archived?: boolean
  limit?: number
}

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export async function getGraph(params: GraphParams, signal?: AbortSignal): Promise<Graph> {
  const { types, ...rest } = params
  const qs = query({ ...rest, types: types && types.length > 0 ? types.join(',') : undefined })
  return (await apiFetch<Graph>(`/graph${qs}`, { signal })).data
}

export async function listRelations(
  filters: { post_id?: string; type?: RelationType },
  cursor?: string | null,
  signal?: AbortSignal,
): Promise<RelationPage> {
  const qs = query({ ...filters, cursor, limit: 100 })
  return (await apiFetch<RelationPage>(`/graph/relations${qs}`, { signal })).data
}

/** All relations of one post (at most 200 per post, so three pages cover it). */
export async function listPostRelations(postId: string, signal?: AbortSignal): Promise<Relation[]> {
  const items: Relation[] = []
  let cursor: string | null = null
  for (let i = 0; i < 3; i += 1) {
    const page: RelationPage = await listRelations({ post_id: postId }, cursor, signal)
    items.push(...page.items)
    cursor = page.next_cursor
    if (!cursor) break
  }
  return items
}

export async function createRelation(body: RelationWrite): Promise<Relation> {
  return (await apiFetch<Relation>('/graph/relations', { method: 'POST', body })).data
}

export async function patchRelation(id: string, body: RelationPatch): Promise<Relation> {
  return (await apiFetch<Relation>(`/graph/relations/${encodeURIComponent(id)}`, { method: 'PATCH', body })).data
}

export async function deleteRelation(id: string): Promise<void> {
  await apiFetch(`/graph/relations/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

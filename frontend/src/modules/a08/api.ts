import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'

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

/** All categories (cursor pages of 100, at most 30 pages). */
export async function listCategories(signal?: AbortSignal): Promise<Category[]> {
  const items: Category[] = []
  let cursor: string | null = null
  for (let i = 0; i < 30; i += 1) {
    const qs: string = query({ limit: 100, cursor })
    const res: { data: { items: Category[]; next_cursor: string | null } } = await apiFetch(`/categories${qs}`, { signal })
    items.push(...res.data.items)
    cursor = res.data.next_cursor
    if (!cursor) break
  }
  return items
}

/** "대분류 › 소분류" for display; empty or unknown id is "분류 없음". */
export function categoryLabel(id: string | null, categories: readonly Category[]): string {
  if (!id) return '분류 없음'
  const c = categories.find((x) => x.id === id)
  if (!c) return '분류 없음'
  const parent = c.parent_id ? categories.find((x) => x.id === c.parent_id) : undefined
  return parent ? `${parent.name} › ${c.name}` : c.name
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

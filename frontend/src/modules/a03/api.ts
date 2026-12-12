import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'

type S = components['schemas']

export type Post = S['Post']
export type PostPage = S['PostPage']
export type PostMatch = S['PostMatch']
export type Category = S['Category']
export type Tag = S['Tag']
export type Dashboard = S['Dashboard']
export type ImportResult = S['ImportResult']
export type Warning = S['Warning']
export type EditingState = Post['editing_state']
export type PostSort = 'UPDATED_DESC' | 'CREATED_DESC' | 'TITLE_ASC' | 'RELEVANCE'

/** Body of PATCH /posts/{id}: content fields need base_revision, flag fields do not. */
export interface PostPatchBody {
  title?: string
  slug?: string
  category_id?: string | null
  tag_ids?: string[]
  editing_state?: EditingState
  favorite?: boolean
  archived?: boolean
  base_revision?: number
}

export interface PostFilters {
  q?: string
  category_id?: string
  tag_id?: string
  favorite?: boolean
  archived?: boolean
  trashed?: boolean
  editing_state?: EditingState
  sort?: PostSort
}

function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export async function listPosts(filters: PostFilters, cursor?: string, signal?: AbortSignal): Promise<PostPage> {
  const qs = query({ ...filters, cursor, limit: 20 })
  return (await apiFetch<PostPage>(`/posts${qs}`, { signal })).data
}

export async function getPost(id: string, signal?: AbortSignal): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${encodeURIComponent(id)}`, { signal })).data
}

export async function createPost(body: { title: string; idempotency_key: string }): Promise<Post> {
  return (await apiFetch<Post>('/posts', { method: 'POST', body })).data
}

export async function patchPost(id: string, body: PostPatchBody): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${encodeURIComponent(id)}`, { method: 'PATCH', body })).data
}

export async function trashPost(id: string): Promise<void> {
  await apiFetch(`/posts/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function restorePost(id: string): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${encodeURIComponent(id)}/restore`, { method: 'POST' })).data
}

export async function duplicatePost(id: string, idempotency_key: string): Promise<Post> {
  return (await apiFetch<Post>(`/posts/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: { idempotency_key } })).data
}

export async function getDashboard(signal?: AbortSignal): Promise<Dashboard> {
  return (await apiFetch<Dashboard>('/dashboard', { signal })).data
}

async function fetchAll<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = []
  let cursor: string | null = null
  for (let i = 0; i < 30; i += 1) {
    const qs: string = query({ limit: 100, cursor })
    const res: { data: { items: T[]; next_cursor: string | null } } = await apiFetch(`${path}${qs}`, { signal })
    items.push(...res.data.items)
    cursor = res.data.next_cursor
    if (!cursor) break
  }
  return items
}

export const listCategories = (signal?: AbortSignal) => fetchAll<Category>('/categories', signal)
export const listTags = (signal?: AbortSignal) => fetchAll<Tag>('/tags', signal)

export async function createCategory(body: { name: string; parent_id?: string | null }): Promise<Category> {
  return (await apiFetch<Category>('/categories', { method: 'POST', body })).data
}
export async function patchCategory(id: string, body: { name?: string; parent_id?: string | null }): Promise<Category> {
  return (await apiFetch<Category>(`/categories/${encodeURIComponent(id)}`, { method: 'PATCH', body })).data
}
export async function deleteCategory(id: string): Promise<void> {
  await apiFetch(`/categories/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function createTag(name: string): Promise<Tag> {
  return (await apiFetch<Tag>('/tags', { method: 'POST', body: { name } })).data
}
export async function patchTag(id: string, name: string): Promise<Tag> {
  return (await apiFetch<Tag>(`/tags/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } })).data
}
export async function deleteTag(id: string): Promise<void> {
  await apiFetch(`/tags/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export interface MarkdownImportBody {
  filename: string
  markdown: string
  title?: string
  approved_source_hash?: string
  idempotency_key: string
}
export async function importMarkdown(body: MarkdownImportBody): Promise<ImportResult> {
  return (await apiFetch<ImportResult>('/imports/markdown', { method: 'POST', body })).data
}

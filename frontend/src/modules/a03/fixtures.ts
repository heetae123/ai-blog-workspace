import type { Category, Post, Tag } from './api'

export const ids = {
  p1: '00000000-0000-4000-8000-000000000001',
  p2: '00000000-0000-4000-8000-000000000002',
  p3: '00000000-0000-4000-8000-000000000003',
  c1: '10000000-0000-4000-8000-000000000001',
  c2: '10000000-0000-4000-8000-000000000002',
  t1: '20000000-0000-4000-8000-000000000001',
  t2: '20000000-0000-4000-8000-000000000002',
}

export function post(over: Partial<Post> = {}): Post {
  return {
    id: ids.p1,
    title: '첫 번째 글',
    slug: 'first',
    category_id: null,
    tag_ids: [],
    revision: 3,
    content_hash: 'h',
    synced_revision: 3,
    published_revision: null,
    editing_state: 'DRAFT',
    favorite: false,
    archived: false,
    trashed: false,
    trashed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-10T01:00:00Z',
    ...over,
  }
}

export function category(over: Partial<Category> = {}): Category {
  return { id: ids.c1, name: '개발', parent_id: null, post_count: 0, created_at: '2026-12-01T00:00:00Z', ...over }
}

export function tag(over: Partial<Tag> = {}): Tag {
  return { id: ids.t1, name: 'react', post_count: 0, created_at: '2026-12-01T00:00:00Z', ...over }
}

export const page = <T,>(items: T[], next_cursor: string | null = null) => ({ body: { items, next_cursor } })

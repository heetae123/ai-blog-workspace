import type { components } from '../../shared/api/schema'
import type { Graph, GraphNode, Relation } from './api'

type S = components['schemas']

export const ids = {
  a: '00000000-0000-4000-8000-0000000000a1',
  b: '00000000-0000-4000-8000-0000000000b2',
  c: '00000000-0000-4000-8000-0000000000c3',
  r1: '30000000-0000-4000-8000-000000000001',
  r2: '30000000-0000-4000-8000-000000000002',
  r3: '30000000-0000-4000-8000-000000000003',
}

export function node(over: Partial<GraphNode> = {}): GraphNode {
  return {
    id: ids.a,
    title: '리액트 기초',
    slug: 'react-basics',
    category_id: null,
    editing_state: 'ACTIVE',
    archived: false,
    published_current: false,
    degree: 1,
    depth: null,
    updated_at: '2026-12-10T01:00:00Z',
    ...over,
  }
}

export function relation(over: Partial<Relation> = {}): Relation {
  return {
    id: ids.r1,
    source_id: ids.a,
    target_id: ids.b,
    type: 'PRE_REQUISITE',
    directed: true,
    label: null,
    note: null,
    source_title: '리액트 기초',
    target_title: '상태 관리',
    created_at: '2026-12-10T01:00:00Z',
    updated_at: '2026-12-10T01:00:00Z',
    ...over,
  }
}

export function graph(over: Partial<Graph> = {}): Graph {
  return {
    nodes: [node(), node({ id: ids.b, title: '상태 관리', slug: 'state' })],
    edges: [relation()],
    truncated: false,
    total_nodes: 2,
    total_edges: 1,
    center_id: null,
    depth: null,
    ...over,
  }
}

// Local copies of the post and category shapes the A08 screens read (A08 does not import A03's fixtures).
export function post(over: Partial<S['Post']> = {}): S['Post'] {
  return {
    id: '00000000-0000-4000-8000-000000000001',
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

export function category(over: Partial<S['Category']> = {}): S['Category'] {
  return { id: '10000000-0000-4000-8000-000000000001', name: '개발', parent_id: null, post_count: 0, created_at: '2026-12-01T00:00:00Z', ...over }
}

export const page = <T,>(items: T[], next_cursor: string | null = null) => ({ body: { items, next_cursor } })

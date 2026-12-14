import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { Category, Graph, GraphNode, Relation, RelationType } from './api'

export const TYPES: readonly RelationType[] = ['PRE_REQUISITE', 'SUBCONCEPT', 'TOOL', 'RELATED']

/** Korean name of each type; never show the enum value. */
export const TYPE_LABEL: Record<RelationType, string> = {
  PRE_REQUISITE: '선행 지식',
  SUBCONCEPT: '하위 개념',
  TOOL: '구현 도구',
  RELATED: '관련 글',
}

/** How to read "source → target" (MODULE_CONTRACTS 18.1). */
export const TYPE_READING: Record<RelationType, string> = {
  PRE_REQUISITE: '시작 글은 도착 글의 선행 지식입니다 (시작 글을 먼저 읽습니다).',
  SUBCONCEPT: '시작 글은 도착 글의 하위 개념입니다.',
  TOOL: '시작 글은 도착 글을 구현하거나 실습할 때 쓰는 도구입니다.',
  RELATED: '두 글이 서로 관련 있습니다 (방향 없음).',
}

/** Line style per type so type is never conveyed by colour alone. */
export const TYPE_DASH: Record<RelationType, string | undefined> = {
  PRE_REQUISITE: undefined,
  SUBCONCEPT: '8 5',
  TOOL: '2 5',
  RELATED: undefined,
}
export const TYPE_LINE_NAME: Record<RelationType, string> = {
  PRE_REQUISITE: '실선 화살표',
  SUBCONCEPT: '긴 점선 화살표',
  TOOL: '짧은 점선 화살표',
  RELATED: '가는 실선 (화살표 없음)',
}

export const isDirected = (type: RelationType): boolean => type !== 'RELATED'

export const EDITING_LABEL: Record<GraphNode['editing_state'], string> = { DRAFT: '작성 중', ACTIVE: '작성 완료' }

export function nodeTitle(title: string): string {
  return title.trim() === '' ? '제목 없음' : title
}

export function relationText(type: RelationType, label: string | null): string {
  return label ? `${TYPE_LABEL[type]} · ${label}` : TYPE_LABEL[type]
}

/** Server `message` is shown as-is for 409/422 (A08 codes); everything else goes through the common map. */
export function a08Error(err: unknown): string {
  if (err instanceof ApiError && (err.status === 409 || err.status === 422) && err.message) return err.message
  return errorMessage(err)
}

/** One PRE_REQUISITE cycle (post ids in order) found in the received edges, or null. The server does not block cycles. */
export function findPrerequisiteCycle(edges: readonly Relation[]): string[] | null {
  const next = new Map<string, string[]>()
  for (const e of edges) {
    if (e.type !== 'PRE_REQUISITE') continue
    next.set(e.source_id, [...(next.get(e.source_id) ?? []), e.target_id])
  }
  const state = new Map<string, 1 | 2>()
  const stack: string[] = []
  const visit = (id: string): string[] | null => {
    state.set(id, 1)
    stack.push(id)
    for (const to of next.get(id) ?? []) {
      if (state.get(to) === 1) return [...stack.slice(stack.indexOf(to)), to]
      if (!state.has(to)) {
        const found = visit(to)
        if (found) return found
      }
    }
    stack.pop()
    state.set(id, 2)
    return null
  }
  for (const id of next.keys()) {
    if (!state.has(id)) {
      const found = visit(id)
      if (found) return found
    }
  }
  return null
}

export interface Point {
  x: number
  y: number
}

const RING = 210
const NODE_SPACING = 200
const CELL_W = 230
const CELL_H = 100
const GROUP_GAP = 80
const MAX_ROW_WIDTH = 1500

/** Center mode: concentric rings by depth (deterministic, input order). */
export function radialLayout(nodes: readonly GraphNode[]): Map<string, Point> {
  const rings = new Map<number, GraphNode[]>()
  for (const n of nodes) rings.set(n.depth ?? 0, [...(rings.get(n.depth ?? 0) ?? []), n])
  const out = new Map<string, Point>()
  for (const [depth, members] of [...rings.entries()].sort((a, b) => a[0] - b[0])) {
    if (depth === 0) {
      members.forEach((n, i) => out.set(n.id, { x: i * CELL_W, y: 0 }))
      continue
    }
    const radius = Math.max(depth * RING, (members.length * NODE_SPACING) / (2 * Math.PI))
    members.forEach((n, i) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / members.length
      out.set(n.id, { x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius) })
    })
  }
  return out
}

/** Whole and category modes: one grid block per category, blocks wrapped left to right. */
export function groupedGridLayout(nodes: readonly GraphNode[]): Map<string, Point> {
  const groups = new Map<string, GraphNode[]>()
  for (const n of nodes) groups.set(n.category_id ?? '', [...(groups.get(n.category_id ?? '') ?? []), n])
  const out = new Map<string, Point>()
  let x = 0
  let y = 0
  let rowHeight = 0
  for (const members of groups.values()) {
    const cols = Math.max(1, Math.ceil(Math.sqrt(members.length)))
    const rows = Math.ceil(members.length / cols)
    const width = cols * CELL_W
    if (x > 0 && x + width > MAX_ROW_WIDTH) {
      x = 0
      y += rowHeight + GROUP_GAP
      rowHeight = 0
    }
    members.forEach((n, i) => out.set(n.id, { x: x + (i % cols) * CELL_W, y: y + Math.floor(i / cols) * CELL_H }))
    x += width + GROUP_GAP
    rowHeight = Math.max(rowHeight, rows * CELL_H)
  }
  return out
}

/**
 * Whole and category modes: a compact network instead of a wide strip. Few posts sit on one ring; more posts put
 * the most connected one in the middle and fill rings outward. Deterministic: degree (desc), then title, then id.
 * Categories are listed in the left tree, so the canvas does not need to group by category.
 */
export function networkLayout(nodes: readonly GraphNode[]): Map<string, Point> {
  const sorted = [...nodes].sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title, 'ko') || a.id.localeCompare(b.id))
  const out = new Map<string, Point>()
  let rest = sorted
  if (sorted.length > 7) {
    out.set(sorted[0].id, { x: 0, y: 0 })
    rest = sorted.slice(1)
  }
  let ring = 1
  while (rest.length > 0) {
    const radius = ring * RING
    const capacity = Math.max(6, Math.floor((2 * Math.PI * radius) / NODE_SPACING))
    const members = rest.slice(0, capacity)
    rest = rest.slice(capacity)
    const r = ring === 1 && out.size === 0 ? Math.max(RING, (members.length * NODE_SPACING) / (2 * Math.PI)) : radius
    members.forEach((n, i) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / members.length
      out.set(n.id, { x: Math.round(Math.cos(angle) * r), y: Math.round(Math.sin(angle) * r) })
    })
    ring += 1
  }
  return out
}

export function layoutGraph(graph: Pick<Graph, 'nodes' | 'center_id'>): Map<string, Point> {
  return graph.center_id ? radialLayout(graph.nodes) : networkLayout(graph.nodes)
}

// ---- saved positions (UI placement only: LocalStorage, per user and per view scope) ----

export function positionsKey(env: string, userId: string): string {
  return `aibw:${env}:${userId}:a08:positions:v1`
}

type Saved = Record<string, Record<string, Point>>

function readAll(key: string): Saved {
  try {
    const raw = window.localStorage.getItem(key)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Saved) : {}
  } catch {
    return {}
  }
}

export function loadPositions(key: string, scope: string): Record<string, Point> {
  return readAll(key)[scope] ?? {}
}

export function savePosition(key: string, scope: string, id: string, point: Point): void {
  try {
    const all = readAll(key)
    all[scope] = { ...(all[scope] ?? {}), [id]: { x: Math.round(point.x), y: Math.round(point.y) } }
    window.localStorage.setItem(key, JSON.stringify(all))
  } catch {
    // storage full or blocked: placement just is not remembered
  }
}

export function resetPositions(key: string, scope: string): void {
  try {
    const all = readAll(key)
    delete all[scope]
    window.localStorage.setItem(key, JSON.stringify(all))
  } catch {
    // ignore
  }
}

export const APP_ENV: string = (import.meta.env as Record<string, string | undefined>).VITE_APP_ENV ?? 'local'

export interface TreeCat {
  id: string
  name: string
  children: TreeCat[]
  posts: GraphNode[]
  total: number
}

/** 분류 계층(최대 2단계)에 그래프에 표시된 글을 담는다. 글이 하나도 없는 분류는 뺀다. */
export function buildCategoryTree(categories: readonly Category[], nodes: readonly GraphNode[]): { roots: TreeCat[]; uncategorized: GraphNode[] } {
  const known = new Set(categories.map((c) => c.id))
  const byCat = new Map<string, GraphNode[]>()
  const uncategorized: GraphNode[] = []
  for (const n of nodes) {
    if (n.category_id && known.has(n.category_id)) byCat.set(n.category_id, [...(byCat.get(n.category_id) ?? []), n])
    else uncategorized.push(n)
  }
  const make = (c: Category): TreeCat => {
    const children = categories.filter((x) => x.parent_id === c.id).map(make).filter((x) => x.total > 0)
    const posts = byCat.get(c.id) ?? []
    return { id: c.id, name: c.name, children, posts, total: posts.length + children.reduce((s, x) => s + x.total, 0) }
  }
  const roots = categories.filter((c) => !c.parent_id || !known.has(c.parent_id)).map(make).filter((x) => x.total > 0)
  return { roots, uncategorized }
}

/** 분류 색: 대분류마다 하나씩 돌려 쓰고 소분류는 대분류 색을 따른다. 트리 점과 그래프 노드가 같은 색을 쓴다. */
export const CATEGORY_PALETTE = ['#3b82f6', '#16a34a', '#db2777', '#d97706', '#7c3aed', '#0d9488'] as const
export const NO_CATEGORY_COLOR = '#7b8394'

export function categoryColors(categories: readonly Category[]): Map<string, string> {
  const known = new Set(categories.map((c) => c.id))
  const out = new Map<string, string>()
  const roots = categories.filter((c) => !c.parent_id || !known.has(c.parent_id))
  roots.forEach((r, i) => out.set(r.id, CATEGORY_PALETTE[i % CATEGORY_PALETTE.length]))
  for (const c of categories) if (!out.has(c.id)) out.set(c.id, (c.parent_id && out.get(c.parent_id)) || NO_CATEGORY_COLOR)
  return out
}

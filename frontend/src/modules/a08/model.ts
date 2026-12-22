import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { Category, Graph, GraphNode, Relation, RelationType } from './api'

export const TYPES: readonly RelationType[] = ['PRE_REQUISITE', 'SUBCONCEPT', 'TOOL', 'RELATED']

/** Korean name of each type; never show the enum value. */
export const TYPE_LABEL: Record<RelationType, string> = {
  PRE_REQUISITE: '먼저 읽기',
  SUBCONCEPT: '하위 개념',
  TOOL: '구현 도구',
  RELATED: '관련 글',
}

/** What a line means, in words (MODULE_CONTRACTS 18.1). */
export const TYPE_READING: Record<RelationType, string> = {
  PRE_REQUISITE: '화살표가 시작되는 글을 먼저 읽고, 가리키는 글을 나중에 읽습니다.',
  SUBCONCEPT: '화살표가 시작되는 글은 가리키는 글의 더 작은 주제입니다.',
  TOOL: '화살표가 시작되는 글은 가리키는 글을 직접 해 볼 때 쓰는 도구입니다.',
  RELATED: '함께 보면 좋은 글입니다. 순서는 없습니다.',
}

/** What a directed relation says about the post it is shown for: [it is the start, it is the end] of the arrow. */
export const WHICH_WAY: Partial<Record<RelationType, readonly [string, string]>> = {
  PRE_REQUISITE: ['다음에 읽을 글', '먼저 읽을 글'],
  SUBCONCEPT: ['이 글이 하위 개념', '상대 글이 하위 개념'],
  TOOL: ['이 글이 도구', '상대 글이 도구'],
}

/** The two directions of a new relation, in words: [this post is the start, the picked post is the start]. */
export const DIRECTION: Partial<Record<RelationType, readonly [string, string]>> = {
  PRE_REQUISITE: ['이 글을 먼저 읽고, 고른 글을 나중에', '고른 글을 먼저 읽고, 이 글을 나중에'],
  SUBCONCEPT: ['이 글이 고른 글의 하위 개념', '고른 글이 이 글의 하위 개념'],
  TOOL: ['이 글이 고른 글의 구현 도구', '고른 글이 이 글의 구현 도구'],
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

export const NODE_W = 210
/** Room kept for a card: a title of three lines and the category line. */
export const NODE_H = 104
const COLUMN = 276
const GAP = 30
/** Height of the free lane an edge gets where it passes a column of cards. */
const LANE_H = 18
const BLOCK_GAP = 64
/** A connected group larger than this is laid out in parts, or it becomes one endless strip. */
const PART_LIMIT = 16

export interface GraphLayout {
  points: Map<string, Point>
  /** Edge id -> top-left corners of the lanes it passes between its two cards, from the left card to the right one. */
  lanes: Map<string, Point[]>
}

interface Slot {
  id: string
  card: boolean
}

/** Column of every post of one connected group. "먼저 읽기" runs left to right; other relations do not claim an order. */
function columnsOf(ids: readonly string[], edges: readonly Relation[]): Map<string, number> {
  const column = new Map<string, number>()
  const next = new Map<string, string[]>()
  const near = new Map<string, string[]>()
  const push = (m: Map<string, string[]>, k: string, v: string) => {
    const list = m.get(k)
    if (list) list.push(v)
    else m.set(k, [v])
  }
  for (const e of edges) {
    push(near, e.source_id, e.target_id)
    push(near, e.target_id, e.source_id)
    if (e.type === 'PRE_REQUISITE') push(next, e.source_id, e.target_id)
  }

  // Topological order of the reading order; an edge that would close a cycle is left out.
  const state = new Map<string, 1 | 2>()
  const done: string[] = []
  const forward = new Map<string, string[]>()
  const visit = (id: string) => {
    state.set(id, 1)
    for (const to of next.get(id) ?? []) {
      if (state.get(to) === 1) continue
      push(forward, id, to)
      if (!state.has(to)) visit(to)
    }
    state.set(id, 2)
    done.push(id)
  }
  const ordered = new Set(edges.filter((e) => e.type === 'PRE_REQUISITE').flatMap((e) => [e.source_id, e.target_id]))
  for (const id of ids) if (ordered.has(id) && !state.has(id)) visit(id)
  const topo = done.reverse()
  const hasBefore = new Set<string>()
  for (const id of topo) {
    const at = column.get(id) ?? 0
    column.set(id, at)
    for (const to of forward.get(id) ?? []) {
      hasBefore.add(to)
      column.set(to, Math.max(column.get(to) ?? 0, at + 1))
    }
  }
  // A first post sits right before the post it leads to, not far away at the left edge.
  for (const id of topo) {
    const after = forward.get(id)
    if (!hasBefore.has(id) && after) column.set(id, Math.min(...after.map((x) => column.get(x) ?? 0)) - 1)
  }

  // The rest: beside the post it belongs to; without any reading order, step by step away from the most connected post.
  const step = column.size === 0 ? 1 : 0
  if (column.size === 0) column.set([...ids].sort((x, y) => (near.get(y)?.length ?? 0) - (near.get(x)?.length ?? 0))[0], 0)
  const queue = ids.filter((id) => column.has(id))
  for (let i = 0; i < queue.length; i += 1) {
    for (const to of near.get(queue[i]) ?? []) {
      if (column.has(to)) continue
      column.set(to, (column.get(queue[i]) ?? 0) + step)
      queue.push(to)
    }
  }
  const min = Math.min(...column.values())
  if (min !== 0) for (const [id, c] of column) column.set(id, c - min)
  return column
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** One connected group placed at the origin. */
function placeGroup(ids: readonly string[], edges: readonly Relation[]): GraphLayout & { width: number; height: number } {
  const column = columnsOf(ids, edges)
  const columns: Slot[][] = Array.from({ length: Math.max(...column.values()) + 1 }, () => [])
  for (const id of ids) columns[column.get(id) ?? 0].push({ id, card: true })

  const left = new Map<string, string[]>()
  const right = new Map<string, string[]>()
  const same = new Map<string, string[]>()
  const add = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v])
  const laneIds = new Map<string, string[]>()
  for (const e of edges) {
    const cs = column.get(e.source_id) ?? 0
    const ct = column.get(e.target_id) ?? 0
    if (cs === ct) {
      add(same, e.source_id, e.target_id)
      add(same, e.target_id, e.source_id)
      continue
    }
    const [from, to] = cs < ct ? [e.source_id, e.target_id] : [e.target_id, e.source_id]
    let prev = from
    for (let c = Math.min(cs, ct) + 1; c < Math.max(cs, ct); c += 1) {
      const lane = `${e.id}#${c}`
      columns[c].push({ id: lane, card: false })
      add(laneIds, e.id, lane)
      add(right, prev, lane)
      add(left, lane, prev)
      prev = lane
    }
    add(right, prev, to)
    add(left, to, prev)
  }

  // Order inside the columns: each card near the middle of its neighbours, a few sweeps in both directions.
  const rank = new Map<string, number>()
  const number = (col: Slot[]) => col.forEach((s, i) => rank.set(s.id, i))
  columns.forEach(number)
  const reorder = (col: Slot[], side: Map<string, string[]>) => {
    const key = new Map<string, number>()
    for (const s of col) {
      const n = side.get(s.id)
      if (n) key.set(s.id, median(n.map((x) => rank.get(x) ?? 0)))
    }
    for (const s of col) {
      if (key.has(s.id)) continue
      const anchor = same.get(s.id)?.find((x) => key.has(x))
      key.set(s.id, anchor ? (key.get(anchor) ?? 0) + 0.25 : (rank.get(s.id) ?? 0))
    }
    col.sort((a, b) => (key.get(a.id) ?? 0) - (key.get(b.id) ?? 0) || (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
    number(col)
  }
  for (let i = 0; i < 3; i += 1) {
    for (let c = 1; c < columns.length; c += 1) reorder(columns[c], left)
    for (let c = columns.length - 2; c >= 0; c -= 1) reorder(columns[c], right)
  }

  // Heights: level with the neighbour on the left where there is room, so a chain is one straight line.
  const middle = new Map<string, number>()
  const half = (s: Slot) => (s.card ? NODE_H : LANE_H) / 2
  /** Heights to be level with: the cards next to it, the lanes only when there is no card. */
  const levels = (ids: string[] = []): number[] => {
    const cards = ids.filter((x) => column.has(x))
    return (cards.length > 0 ? cards : ids).map((x) => middle.get(x) ?? 0)
  }
  columns.forEach((col) => {
    let bottom = -Infinity
    for (const s of col) {
      const n = levels(left.get(s.id))
      const free = bottom === -Infinity ? 0 : bottom + GAP + half(s)
      const at = Math.max(n.length > 0 ? median(n) : free, bottom === -Infinity ? -Infinity : free)
      middle.set(s.id, at)
      bottom = at + half(s)
    }
  })
  for (let c = columns.length - 2; c >= 0; c -= 1) {
    const col = columns[c]
    for (let i = col.length - 1; i >= 0; i -= 1) {
      const n = levels(right.get(col[i].id))
      const now = middle.get(col[i].id) ?? 0
      if (n.length === 0) continue
      const below = i + 1 < col.length ? (middle.get(col[i + 1].id) ?? 0) - half(col[i + 1]) - GAP - half(col[i]) : Infinity
      middle.set(col[i].id, Math.max(now, Math.min(median(n), below)))
    }
  }

  let top = Infinity
  let bottom = -Infinity
  for (const s of columns.flat()) {
    top = Math.min(top, (middle.get(s.id) ?? 0) - half(s))
    bottom = Math.max(bottom, (middle.get(s.id) ?? 0) + half(s))
  }
  const points = new Map<string, Point>()
  const lanePoint = new Map<string, Point>()
  columns.forEach((col, c) => {
    for (const s of col) {
      const y = Math.round((middle.get(s.id) ?? 0) - top)
      if (s.card) points.set(s.id, { x: c * COLUMN, y: y - NODE_H / 2 })
      else lanePoint.set(s.id, { x: c * COLUMN, y })
    }
  })
  const lanes = new Map<string, Point[]>()
  for (const [edge, list] of laneIds) lanes.set(edge, list.map((x) => lanePoint.get(x) ?? { x: 0, y: 0 }))
  return { points, lanes, width: (columns.length - 1) * COLUMN + NODE_W, height: bottom - top }
}

/** Splits posts into groups that are connected by the given relations; the order of the ids is kept. */
function connected(ids: readonly string[], edges: readonly Relation[]): { ids: string[]; edges: Relation[] }[] {
  const parent = new Map(ids.map((id) => [id, id]))
  const root = (id: string): string => {
    let at = id
    while (parent.get(at) !== at) {
      parent.set(at, parent.get(parent.get(at) ?? at) ?? at)
      at = parent.get(at) ?? at
    }
    return at
  }
  for (const e of edges) parent.set(root(e.source_id), root(e.target_id))
  const groups = new Map<string, { ids: string[]; edges: Relation[] }>()
  for (const id of ids) {
    const g = groups.get(root(id))
    if (g) g.ids.push(id)
    else groups.set(root(id), { ids: [id], edges: [] })
  }
  for (const e of edges) groups.get(root(e.source_id))?.edges.push(e)
  return [...groups.values()]
}

/**
 * Posts in reading order: "먼저 읽기" goes from left to right, and each connected group is a block of its own.
 * Lines that skip a column get a lane between the cards. Deterministic: title, then id.
 */
export function layoutGraph(graph: Pick<Graph, 'nodes' | 'edges'>): GraphLayout {
  const nodes = [...graph.nodes].sort((a, b) => a.title.localeCompare(b.title, 'ko') || a.id.localeCompare(b.id))
  const shown = new Set(nodes.map((n) => n.id))
  const edges = graph.edges.filter((e) => shown.has(e.source_id) && shown.has(e.target_id)).sort((a, b) => a.id.localeCompare(b.id))

  const groups = connected(nodes.map((n) => n.id), edges).flatMap((g) => {
    if (g.ids.length <= PART_LIMIT) return [g]
    // The reading orders are the parts; a post outside them joins the first part it has a relation with.
    const reading = g.edges.filter((e) => e.type === 'PRE_REQUISITE')
    const parts = connected(g.ids, reading)
    const cores = parts.filter((p) => p.ids.length > 1)
    const partOf = new Map(cores.flatMap((p) => p.ids.map((id) => [id, p] as const)))
    const singles: string[] = []
    for (const { ids } of parts.filter((p) => p.ids.length === 1)) {
      const link = g.edges.find((e) => (e.source_id === ids[0] && partOf.has(e.target_id)) || (e.target_id === ids[0] && partOf.has(e.source_id)))
      const home = link && partOf.get(link.source_id === ids[0] ? link.target_id : link.source_id)
      if (home) home.ids.push(ids[0])
      else singles.push(ids[0])
    }
    const inside = (ids: string[]) => {
      const set = new Set(ids)
      return { ids, edges: g.edges.filter((e) => set.has(e.source_id) && set.has(e.target_id)) }
    }
    return [...cores.map((p) => inside(p.ids)), ...connected(singles, inside(singles).edges)]
  })

  // Biggest group first; the blocks fill rows of about a screen's shape.
  const blocks = groups.map((g) => ({ size: g.ids.length, ...placeGroup(g.ids, g.edges) })).sort((a, b) => b.size - a.size)
  const area = blocks.reduce((sum, b) => sum + (b.width + BLOCK_GAP) * (b.height + BLOCK_GAP), 0)
  const rowWidth = Math.max(...blocks.map((b) => b.width), Math.sqrt(area * 1.8))
  const out: GraphLayout = { points: new Map(), lanes: new Map() }
  let x = 0
  let y = 0
  let rowHeight = 0
  for (const b of blocks) {
    if (x > 0 && x + b.width > rowWidth) {
      x = 0
      y += rowHeight + BLOCK_GAP
      rowHeight = 0
    }
    const move = (p: Point): Point => ({ x: p.x + x, y: p.y + y })
    for (const [id, p] of b.points) out.points.set(id, move(p))
    for (const [id, list] of b.lanes) out.lanes.set(id, list.map(move))
    x += b.width + COLUMN - NODE_W
    rowHeight = Math.max(rowHeight, b.height)
  }
  return out
}

// ---- saved positions (UI placement only: LocalStorage, per user and per view scope) ----

export function positionsKey(env: string, userId: string): string {
  return `aibw:${env}:${userId}:a08:positions:v2`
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

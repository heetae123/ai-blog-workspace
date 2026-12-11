import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { Graph, GraphNode, Relation, RelationType } from './api'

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

export function layoutGraph(graph: Pick<Graph, 'nodes' | 'center_id'>): Map<string, Point> {
  return graph.center_id ? radialLayout(graph.nodes) : groupedGridLayout(graph.nodes)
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

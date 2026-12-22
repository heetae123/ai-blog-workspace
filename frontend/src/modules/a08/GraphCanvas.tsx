import { useEffect, useMemo, useRef, useState } from 'react'
import { EdgeText, Handle, Position, ReactFlow, ReactFlowProvider, useInternalNode, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeChange, type NodeProps } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { Category, Graph, GraphNode } from './api'
import {
  APP_ENV,
  isDirected,
  layoutGraph,
  loadPositions,
  NO_CATEGORY_COLOR,
  NODE_H,
  NODE_W,
  nodeTitle,
  positionsKey,
  relationText,
  savePosition,
  TYPE_DASH,
  type Point,
} from './model'

interface Props {
  graph: Graph
  /** Stable key of the view (mode, scope, filters); saved positions are kept per scope. */
  scope: string
  userId: string
  selectedId: string | null
  onSelect: (id: string | null) => void
  onOpen: (id: string) => void
  categories?: readonly Category[]
  colors?: ReadonlyMap<string, string>
}

type PostNode = Node<{ post: GraphNode; category: string; color: string }, 'post'>
type LineEdge = Edge<{ lanes: Point[]; shift: number; type: Graph['edges'][number]['type']; text: string | null }, 'line'>

const nodeTypes = { post: PostCard }
const edgeTypes = { line: Line }
const MARGIN = 24
/** Below this the titles cannot be read, so a big map starts at its beginning instead of showing everything. */
const READABLE = 0.75

type Flow = ReturnType<typeof useReactFlow>

/** The whole map if it stays readable, otherwise its top left part. */
function showStart(flow: Flow, width: number, height: number): void {
  const places = flow.getNodes().map((n) => n.position)
  if (width === 0 || height === 0 || places.length === 0) return
  const x = Math.min(...places.map((p) => p.x))
  const y = Math.min(...places.map((p) => p.y))
  const b = { x, y, width: Math.max(...places.map((p) => p.x)) + NODE_W - x, height: Math.max(...places.map((p) => p.y)) + NODE_H - y }
  const all = Math.min((width - 2 * MARGIN) / b.width, (height - 2 * MARGIN) / b.height, 1.1)
  const zoom = Math.max(all, READABLE)
  const at = (room: number, size: number, start: number) => (size * zoom + 2 * MARGIN <= room ? (room - size * zoom) / 2 : MARGIN) - start * zoom
  void flow.setViewport({ x: at(width, b.width, b.x), y: at(height, b.height, b.y), zoom })
}

/** The map is a visual aid; the list view is the accessible equivalent. */
export default function GraphCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  )
}

function Canvas({ graph, scope, userId, selectedId, onSelect, onOpen, categories = [], colors }: Props) {
  const storageKey = positionsKey(APP_ENV, userId)
  const [moved, setMoved] = useState<Record<string, Point>>(() => loadPositions(storageKey, scope))
  const [touched, setTouched] = useState(false)
  const layout = useMemo(() => layoutGraph(graph), [graph])
  /** The selected post and the posts it is connected to; the others step back. */
  const near = useMemo(() => {
    if (!selectedId || !graph.nodes.some((n) => n.id === selectedId)) return null
    const ids = new Set([selectedId])
    for (const e of graph.edges) {
      if (e.source_id === selectedId) ids.add(e.target_id)
      if (e.target_id === selectedId) ids.add(e.source_id)
    }
    return ids
  }, [graph, selectedId])

  const nodes = useMemo<PostNode[]>(
    () =>
      graph.nodes.map((n) => ({
        id: n.id,
        type: 'post',
        position: moved[n.id] ?? layout.points.get(n.id) ?? { x: 0, y: 0 },
        data: {
          post: n,
          category: categories.find((x) => x.id === n.category_id)?.name ?? '분류 없음',
          color: (n.category_id && colors?.get(n.category_id)) || NO_CATEGORY_COLOR,
        },
        selected: n.id === selectedId,
        className: `a08-node${n.depth === 0 ? ' is-center' : ''}${n.archived ? ' is-archived' : ''}${near && !near.has(n.id) ? ' is-far' : ''}`,
        ariaLabel: `${nodeTitle(n.title)}, 관계 ${n.degree}개${n.archived ? ', 보관됨' : ''}`,
      })),
    [graph, layout, moved, selectedId, near, categories, colors],
  )

  const edges = useMemo<LineEdge[]>(() => {
    const pairs = new Map<string, number>()
    return graph.edges.map((e) => {
      // Two relations between the same two posts run beside each other.
      const pair = [e.source_id, e.target_id].sort().join()
      const nth = pairs.get(pair) ?? 0
      pairs.set(pair, nth + 1)
      const on = selectedId !== null && (e.source_id === selectedId || e.target_id === selectedId)
      const lanes = moved[e.source_id] || moved[e.target_id] ? [] : (layout.lanes.get(e.id) ?? [])
      const leftToRight = (layout.points.get(e.source_id)?.x ?? 0) <= (layout.points.get(e.target_id)?.x ?? 0)
      return {
        id: e.id,
        type: 'line',
        source: e.source_id,
        target: e.target_id,
        className: `a08-line${on ? ' is-on' : near ? ' is-far' : ''}`,
        zIndex: on ? 1 : 0,
        interactionWidth: 20,
        data: {
          lanes: leftToRight ? lanes : [...lanes].reverse(),
          shift: nth * 16,
          type: e.type,
          // A solid arrow already means "read first", so only the other lines are named.
          text: (e.type !== 'PRE_REQUISITE' || e.label) && (on || !near) ? relationText(e.type, e.label) : null,
        },
        ariaLabel: `${nodeTitle(e.source_title)} → ${nodeTitle(e.target_title)}, ${relationText(e.type, e.label)}`,
      }
    })
  }, [graph.edges, layout, moved, selectedId, near])

  const onNodesChange = (changes: NodeChange<PostNode>[]) => {
    for (const c of changes) {
      // Enter or Space on a focused card.
      if (c.type === 'select' && c.selected) onSelect(c.id)
      if (c.type === 'position' && c.position) {
        const position = c.position
        setMoved((prev) => ({ ...prev, [c.id]: position }))
        if (c.dragging === false) savePosition(storageKey, scope, c.id, position)
      }
    }
  }

  return (
    <div className="a08-canvas" data-testid="a08-canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        minZoom={0.1}
        nodesConnectable={false}
        edgesFocusable={false}
        deleteKeyCode={null}
        onNodesChange={onNodesChange}
        onMoveStart={(event) => {
          if (event) setTouched(true)
        }}
        // Dragging only moves the card: selecting it would open the detail card and resize the map under the pointer.
        selectNodesOnDrag={false}
        onNodeDragStart={() => setTouched(true)}
        onNodeClick={(_, node) => onSelect(node.id)}
        onNodeDoubleClick={(_, node) => onOpen(node.id)}
        onPaneClick={() => onSelect(null)}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={{ 'node.a11yDescription.default': '이 글을 선택하려면 Enter를 누르세요.' }}
      />
      <Follow selectedId={selectedId} touched={touched} />
      <Zoom onZoom={() => setTouched(true)} onFit={() => setTouched(false)} />
    </div>
  )
}

/** Keeps the map in view when its room changes (the detail card opens): all of it, or the selected post once the user has moved the map. */
function Follow({ selectedId, touched }: { selectedId: string | null; touched: boolean }) {
  const flow = useReactFlow()
  const width = useStore((s) => s.width)
  const height = useStore((s) => s.height)
  const latest = useRef({ touched, selectedId })
  useEffect(() => {
    latest.current = { touched, selectedId }
  })
  useEffect(() => {
    if (!latest.current.touched) showStart(flow, width, height)
  }, [flow, width, height])
  useEffect(() => {
    if (!selectedId || width === 0) return
    const node = flow.getNode(selectedId)
    if (!node) return
    const { x, y, zoom } = flow.getViewport()
    const left = node.position.x * zoom + x
    const top = node.position.y * zoom + y
    if (left < 0 || top < 0 || left + NODE_W * zoom > width || top + NODE_H * zoom > height) {
      void flow.setCenter(node.position.x + NODE_W / 2, node.position.y + NODE_H / 2, { zoom })
    }
  }, [flow, selectedId, width, height])
  return null
}

function Zoom({ onZoom, onFit }: { onZoom: () => void; onFit: () => void }) {
  const flow = useReactFlow()
  return (
    <div className="a08-zoom" role="group" aria-label="지도 크기">
      <button
        type="button"
        aria-label="작게"
        onClick={() => {
          onZoom()
          void flow.zoomOut()
        }}
      >
        −
      </button>
      <button
        type="button"
        aria-label="크게"
        onClick={() => {
          onZoom()
          void flow.zoomIn()
        }}
      >
        +
      </button>
      <button
        type="button"
        onClick={() => {
          onFit()
          void flow.fitView({ padding: 0.06, maxZoom: 1.1 })
        }}
      >
        한눈에 보기
      </button>
    </div>
  )
}

function PostCard({ data }: NodeProps<PostNode>) {
  return (
    <div className="a08-card" style={{ borderLeftColor: data.color }}>
      <strong>{nodeTitle(data.post.title)}</strong>
      <small>
        {data.category} · 관계 {data.post.degree}개{data.post.archived ? ' · 보관됨' : ''}
      </small>
      {/* The library needs handles to draw a line; the lines themselves choose their side of the card. */}
      <Handle type="source" position={Position.Right} isConnectable={false} />
      <Handle type="target" position={Position.Left} isConnectable={false} />
    </div>
  )
}

interface Box extends Point {
  w: number
  h: number
}

const ARROW = 11

/** The way of one line from card to card: side to side through its lanes, or straight down to the card right below. */
function linePath(a: Box, b: Box, lanes: readonly Point[], shift: number, arrow: boolean): { d: string; tip: string; label: Point } {
  const tipOf = (p: Point, dx: number, dy: number) =>
    `M${p.x} ${p.y}L${p.x - dx * ARROW - dy * 5.5} ${p.y - dy * ARROW - dx * 5.5}L${p.x - dx * ARROW + dy * 5.5} ${p.y - dy * ARROW + dx * 5.5}Z`
  const inset = arrow ? ARROW - 1 : 0
  if (Math.abs(a.x - b.x) < NODE_W * 0.75) {
    const down = a.y < b.y
    const from = down ? a.y + a.h : a.y
    const to = down ? b.y : b.y + b.h
    if (Math.abs(to - from) < NODE_H) {
      const x = (Math.max(a.x, b.x) + Math.min(a.x + a.w, b.x + b.w)) / 2 + shift
      const dir = down ? 1 : -1
      return { d: `M${x} ${from}V${to - dir * inset}`, tip: tipOf({ x, y: to }, 0, dir), label: { x, y: (from + to) / 2 } }
    }
    // Cards in between: around them on the right.
    const sx = a.x + a.w
    const ex = b.x + b.w
    const sy = a.y + a.h / 2 + shift
    const ey = b.y + b.h / 2 + shift
    const out = Math.max(sx, ex) + 46 + shift
    return { d: `M${sx} ${sy}C${out} ${sy} ${out} ${ey} ${ex + inset} ${ey}`, tip: tipOf({ x: ex, y: ey }, -1, 0), label: { x: out - 14, y: (sy + ey) / 2 } }
  }
  const dir = a.x < b.x ? 1 : -1
  const start = { x: dir > 0 ? a.x + a.w : a.x, y: a.y + a.h / 2 + shift }
  const end = { x: dir > 0 ? b.x : b.x + b.w, y: b.y + b.h / 2 + shift }
  let at: Point = start
  let d = `M${start.x} ${start.y}`
  const curve = (to: Point) => {
    const mid = (at.x + to.x) / 2
    d += `C${mid} ${at.y} ${mid} ${to.y} ${to.x} ${to.y}`
    at = to
  }
  for (const lane of lanes) {
    const y = lane.y + shift
    curve({ x: dir > 0 ? lane.x : lane.x + NODE_W, y })
    at = { x: dir > 0 ? lane.x + NODE_W : lane.x, y }
    d += `H${at.x}`
  }
  curve({ x: end.x - dir * inset, y: end.y })
  const lane = lanes[lanes.length >> 1]
  const label = lane ? { x: lane.x + NODE_W / 2, y: lane.y + shift } : { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
  return { d, tip: tipOf(end, dir, 0), label }
}

function Line({ source, target, data }: EdgeProps<LineEdge>) {
  const a = useInternalNode(source)
  const b = useInternalNode(target)
  if (!a || !b || !data) return null
  const box = (n: typeof a): Box => ({ ...n.internals.positionAbsolute, w: n.measured.width ?? NODE_W, h: n.measured.height ?? NODE_H })
  const arrow = isDirected(data.type)
  const { d, tip, label } = linePath(box(a), box(b), data.lanes, data.shift, arrow)
  return (
    <>
      <path className="a08-line-path" d={d} fill="none" strokeWidth={arrow ? 2.5 : 1.5} strokeDasharray={TYPE_DASH[data.type]} />
      {arrow && <path className="a08-line-tip" d={tip} />}
      {data.text && <EdgeText x={label.x} y={label.y} label={data.text} labelBgPadding={[6, 3]} labelBgBorderRadius={4} />}
    </>
  )
}

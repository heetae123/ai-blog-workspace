import { useMemo, useState } from 'react'
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node, type NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { Category, Graph } from './api'
import {
  APP_ENV,
  isDirected,
  layoutGraph,
  loadPositions,
  NO_CATEGORY_COLOR,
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
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  categories?: readonly Category[]
  colors?: ReadonlyMap<string, string>
}

/** 밝은·어두운 배경 모두에서 3:1 안팎으로 보이는 중간 회색 */
const EDGE_COLOR = '#7b8394'

/** The canvas is a visual aid only; the list view is the accessible equivalent. */
export default function GraphCanvas({ graph, scope, userId, selectedId, onSelect, onOpen, categories = [], colors }: Props) {
  const storageKey = positionsKey(APP_ENV, userId)
  const [moved, setMoved] = useState<Record<string, Point>>(() => loadPositions(storageKey, scope))

  const nodes = useMemo<Node[]>(() => {
    const base = layoutGraph(graph)
    return graph.nodes.map((n) => ({
      id: n.id,
      position: moved[n.id] ?? base.get(n.id) ?? { x: 0, y: 0 },
      data: {
        label: (
          <span className="a08-node-label">
            <strong>{nodeTitle(n.title)}</strong>
            <small>
              <i style={{ background: (n.category_id && colors?.get(n.category_id)) || NO_CATEGORY_COLOR }} />
              {categories.find((x) => x.id === n.category_id)?.name ?? '분류 없음'} · 관계 {n.degree}개
            </small>
          </span>
        ),
      },
      style: { borderColor: (n.category_id && colors?.get(n.category_id)) || NO_CATEGORY_COLOR },
      selected: n.id === selectedId,
      className: `a08-node${n.depth === 0 ? ' a08-node-center' : ''}${n.archived ? ' a08-node-archived' : ''}`,
      ariaLabel: `${nodeTitle(n.title)}, 관계 ${n.degree}개${n.archived ? ', 보관됨' : ''}`,
    }))
  }, [graph, moved, selectedId, categories, colors])

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((e) => ({
        id: e.id,
        source: e.source_id,
        target: e.target_id,
        label: relationText(e.type, e.label),
        markerEnd: isDirected(e.type) ? { type: MarkerType.ArrowClosed, width: 18, height: 18, color: EDGE_COLOR } : undefined,
        style: { strokeDasharray: TYPE_DASH[e.type], strokeWidth: e.type === 'RELATED' ? 1.5 : 2.5, stroke: EDGE_COLOR },
        labelBgPadding: [6, 3],
        interactionWidth: 20,
        ariaLabel: `${e.source_title} → ${e.target_title}, ${relationText(e.type, e.label)}`,
      })),
    [graph.edges],
  )

  const onNodesChange = (changes: NodeChange[]) => {
    for (const c of changes) {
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
        fitView
        fitViewOptions={{ padding: 0.04, maxZoom: 1.1 }}
        minZoom={0.2}
        nodesConnectable={false}
        elementsSelectable
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => onSelect(node.id)}
        onNodeDoubleClick={(_, node) => onOpen(node.id)}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={{ 'node.a11yDescription.default': '이 글을 선택하려면 Enter를 누르세요.' }}
      >
        <Background />
        <Controls showInteractive={false} position="bottom-right" orientation="horizontal" />
      </ReactFlow>
    </div>
  )
}

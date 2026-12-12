import { useMemo, useState } from 'react'
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node, type NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { Graph } from './api'
import {
  APP_ENV,
  isDirected,
  layoutGraph,
  loadPositions,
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
}

const ARIA_LABELS = {
  'node.a11yDescription.default': '이 글을 선택하려면 Enter를 누르세요.',
  'controls.ariaLabel': '그래프 조작',
  'controls.zoomIn.ariaLabel': '확대',
  'controls.zoomOut.ariaLabel': '축소',
  'controls.fitView.ariaLabel': '전체 보기',
  'controls.interactive.ariaLabel': '끌어서 옮기기 켜기/끄기',
}

/** The canvas is a visual aid only; the list view is the accessible equivalent. */
export default function GraphCanvas({ graph, scope, userId, selectedId, onSelect, onOpen }: Props) {
  const storageKey = positionsKey(APP_ENV, userId)
  const [moved, setMoved] = useState<Record<string, Point>>(() => loadPositions(storageKey, scope))

  const nodes = useMemo<Node[]>(() => {
    const base = layoutGraph(graph)
    return graph.nodes.map((n) => ({
      id: n.id,
      position: moved[n.id] ?? base.get(n.id) ?? { x: 0, y: 0 },
      data: { label: nodeTitle(n.title) },
      selected: n.id === selectedId,
      className: `a08-node${n.depth === 0 ? ' a08-node-center' : ''}${n.archived ? ' a08-node-archived' : ''}`,
      ariaLabel: `${nodeTitle(n.title)}, 관계 ${n.degree}개${n.archived ? ', 보관됨' : ''}`,
    }))
  }, [graph, moved, selectedId])

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((e) => ({
        id: e.id,
        source: e.source_id,
        target: e.target_id,
        label: relationText(e.type, e.label),
        markerEnd: isDirected(e.type) ? { type: MarkerType.ArrowClosed, width: 18, height: 18 } : undefined,
        style: { strokeDasharray: TYPE_DASH[e.type], strokeWidth: e.type === 'RELATED' ? 1.5 : 2.5 },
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
        minZoom={0.2}
        nodesConnectable={false}
        elementsSelectable
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => onSelect(node.id)}
        onNodeDoubleClick={(_, node) => onOpen(node.id)}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={ARIA_LABELS}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  )
}

import { lazy, Suspense, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useAuth } from '../../app/shell/contexts'
import { BottomSheet } from '../../shared/ui/BottomSheet'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { useMediaQuery } from '../../shared/ui/useMediaQuery'
import type { Graph, GraphNode, GraphParams, RelationType } from './api'
import { useCategories, useGraph, usePostPath } from './hooks'
import { APP_ENV, categoryColors, findPrerequisiteCycle, isDirected, nodeTitle, positionsKey, relationText, resetPositions, TYPE_DASH, TYPE_LABEL, TYPES } from './model'
import { CategoryChips } from './CategoryChips'
import { CategoryTree } from './CategoryTree'
import { FindPost } from './FindPost'
import { FocusView } from './FocusView'
import { NodeDetail } from './NodeDetail'
import { PostPicker } from './PostPicker'
import { ViewOptions } from './ViewOptions'
import './a08.css'

const GraphCanvas = lazy(() => import('./GraphCanvas'))

type Scope = 'all' | 'category' | 'center'

export default function GraphPage() {
  const [sp, setSp] = useSearchParams()
  const { account } = useAuth()
  const navigate = useNavigate()
  const postPath = usePostPath()
  const categories = useCategories()
  const small = useMediaQuery('(max-width: 600px)')
  const phone = useMediaQuery('(max-width: 768px)')
  const cats = useMemo(() => categories.data ?? [], [categories.data])
  const colors = useMemo(() => categoryColors(cats), [cats])

  const postId = sp.get('post_id') ?? ''
  const categoryId = sp.get('category_id') ?? ''
  const wanted: Scope = (['all', 'category', 'center'] as const).find((s) => s === sp.get('scope')) ?? (postId ? 'center' : categoryId ? 'category' : 'all')
  const scope: Scope = wanted === 'category' && !categoryId ? 'all' : wanted
  const depth = Math.min(3, Math.max(1, Number(sp.get('depth')) || 1))
  const typesParam = sp.get('types')
  const types = useMemo<RelationType[]>(() => {
    const picked = TYPES.filter((t) => typesParam?.split(',').includes(t))
    return picked.length > 0 ? picked : [...TYPES]
  }, [typesParam])
  const filtered = types.length < TYPES.length
  const includeArchived = sp.get('archived') !== '0'
  const viewParam = sp.get('view')
  // One post with its neighbours reads well on a phone; the whole map does not, so the list comes first there.
  const view: 'graph' | 'list' = viewParam === 'graph' || viewParam === 'list' ? viewParam : small && scope !== 'center' ? 'list' : 'graph'

  const filters = useMemo<GraphParams>(() => ({ ...(filtered ? { types } : {}), ...(includeArchived ? {} : { include_archived: false }) }), [filtered, types, includeArchived])
  const wholeParams = useMemo<GraphParams>(() => ({ ...filters, include_isolated: true }), [filters])
  const params: GraphParams = scope === 'center' ? { ...filters, post_id: postId, depth } : scope === 'category' ? { ...wholeParams, category_id: categoryId } : wholeParams
  const ready = scope !== 'center' || postId !== ''
  const query = useGraph(params, ready)
  const graph = query.data
  // Already loaded when the visitor comes from the whole map: the numbers on the category chips.
  const whole = useGraph(wholeParams, scope === 'all').data

  /** Address of a view: the filters stay, everything about the place is given anew. */
  const href = (place: Record<string, string>, keepView = false) => {
    const next = new URLSearchParams(place)
    for (const k of keepView ? ['types', 'archived', 'view'] : ['types', 'archived']) {
      const v = sp.get(k)
      if (v !== null) next.set(k, v)
    }
    const s = next.toString()
    return s ? `/graph?${s}` : '/graph'
  }
  const focusHref = (id: string) => href({ scope: 'center', post_id: id })
  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    setSp(next)
  }
  const toggleType = (type: RelationType) => {
    const next = TYPES.filter((t) => types.includes(t) !== (t === type))
    if (next.length > 0) update({ types: next.length === TYPES.length ? null : next.join(',') })
  }

  // The selected post stays open while its relations change and the graph reloads; another place starts without one.
  const place = `${scope}:${scope === 'center' ? postId : scope === 'category' ? categoryId : ''}`
  const [picked, setPicked] = useState<{ place: string; node: GraphNode } | null>(null)
  const kept = picked?.place === place ? picked.node : null
  const selected = (kept && graph?.nodes.find((n) => n.id === kept.id)) || kept
  const select = (id: string | null) => {
    const node = graph?.nodes.find((n) => n.id === id)
    setPicked(node ? { place, node } : null)
  }

  const [layoutVersion, setLayoutVersion] = useState(0)
  const scopeKey = `${place}${scope === 'center' ? `:${depth}` : ''}:${types.join('+')}:${includeArchived ? 'a' : 'n'}`
  const cycle = useMemo(() => (graph ? findPrerequisiteCycle(graph.edges) : null), [graph])
  const titleById = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, nodeTitle(n.title)])), [graph])
  const linked = useMemo<Graph | null>(() => (graph ? { ...graph, nodes: graph.nodes.filter((n) => n.degree > 0 || n.depth !== null) } : null), [graph])
  const loose = useMemo(() => (graph && scope !== 'center' ? graph.nodes.filter((n) => n.degree === 0) : []), [graph, scope])

  const center = scope === 'center' ? graph?.nodes.find((n) => n.id === postId) : undefined
  const focus = view === 'graph' && scope === 'center' && depth === 1
  const map = view === 'graph' && !focus && linked !== null && linked.nodes.length > 0
  const [finding, setFinding] = useState(false)
  const find = (
    <FindPost
      autoFocus={phone}
      onPick={(id) => {
        setFinding(false)
        void navigate(focusHref(id))
      }}
    />
  )

  const detail = selected && !focus && <NodeDetail key={selected.id} node={selected} focusHref={selected.id === postId && scope === 'center' && depth === 1 ? null : focusHref(selected.id)} onClose={phone ? undefined : () => setPicked(null)} />

  return (
    <div className={`page a08-page${map ? ' is-map' : ''}`}>
      <div className="a08-bar">
        {scope === 'center' ? (
          <>
            <Link className="a08-crumb" to={href({})}>
              <Glyph name="chevron-left" size={20} />
              지식 그래프
            </Link>
            <h1 className="a08-title is-post">{center ? nodeTitle(center.title) : '글 하나 보기'}</h1>
          </>
        ) : (
          <h1 className="a08-title">지식 그래프</h1>
        )}
        <div className="a08-tools">
          {phone ? (
            <button type="button" className="btn btn-quiet btn-icon" aria-label="글 찾기" aria-expanded={finding} onClick={() => setFinding(!finding)}>
              <Glyph name="search" size={20} />
            </button>
          ) : (
            find
          )}
          <button type="button" className="btn btn-quiet" onClick={() => update({ view: view === 'graph' ? 'list' : 'graph' })}>
            {view === 'graph' ? '목록' : '그림'}
            <span className="a08-wide">으로 보기</span>
          </button>
          <ViewOptions
            types={types}
            onToggleType={toggleType}
            archived={includeArchived}
            onArchived={(on) => update({ archived: on ? null : '0' })}
            depth={scope === 'center' && postId ? depth : null}
            onDepth={(d) => update({ depth: d === 1 ? null : String(d) })}
            onResetPlaces={
              map
                ? () => {
                    resetPositions(positionsKey(APP_ENV, account.id), scopeKey)
                    setLayoutVersion((v) => v + 1)
                  }
                : null
            }
          />
        </div>
      </div>
      {phone && finding && <div className="a08-find-row">{find}</div>}

      {scope !== 'center' && (
        <CategoryChips
          categories={cats}
          nodes={whole && !whole.truncated ? whole.nodes : null}
          total={whole?.total_nodes ?? null}
          selectedId={scope === 'category' ? categoryId : null}
          colors={colors}
          onSelect={(id) => void navigate(href(id ? { scope: 'category', category_id: id } : {}, true))}
        />
      )}

      <div className="a08-notes">
        {!ready && (
          <section className="a08-pick" aria-label="볼 글 고르기">
            <p>어떤 글을 볼까요? 제목으로 찾아 고르세요.</p>
            <PostPicker label="볼 글 검색" buttonLabel="이 글 보기" onPick={(p) => update({ post_id: p.id, scope: 'center' })} />
          </section>
        )}
        {ready && query.isPending && <LoadingState label="글과 관계를 불러오는 중…" />}
        {ready && query.isError && (
          <ErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
            action={
              <Link className="btn btn-quiet" to="/posts">
                게시글 목록으로
              </Link>
            }
          />
        )}
        {graph?.truncated && (
          <Banner kind="info">
            글이 많아 일부만 표시합니다. 전체 글 {graph.total_nodes}개 중 {graph.nodes.length}개, 관계 {graph.total_edges}개 중 {graph.edges.length}개입니다. 위에서 분류를 고르거나 ‘글 찾기’로 글 하나를 골라 보세요.
          </Banner>
        )}
        {cycle && (
          <Banner kind="info">
            먼저 읽을 글이 서로 맞물려 있습니다: {cycle.map((id) => titleById.get(id) ?? '다른 글').join(' → ')}. 어느 글을 먼저 읽을지 정해지지 않으니 관계를 확인해 보세요.
          </Banner>
        )}
      </div>

      {graph && linked && (
        <>
          <p className="sr-only" role="status">
            글 {graph.nodes.length}개 · 관계 {graph.edges.length}개 표시
          </p>
          {focus && center && <FocusView key={center.id} graph={graph} center={center} types={types} categories={cats} colors={colors} focusHref={focusHref} />}
          {((focus && !center) || graph.nodes.length === 0) && (
            <div className="a08-notes">
              <EmptyState title="보여 줄 글이 없습니다">{scope === 'center' ? '보관한 글이거나, 지금 보기 설정에 맞는 글이 없습니다.' : '글을 쓰면 여기에 나타나고, 글끼리 이을 수 있습니다.'}</EmptyState>
            </div>
          )}
          {!focus && graph.nodes.length > 0 && (
            <div className="a08-stage">
              <div className="a08-main">
                {view === 'list' ? (
                  <ListView graph={graph} selectedId={selected?.id ?? null} onSelect={select} colors={colors} />
                ) : (
                  <>
                    {graph.edges.some((e) => e.type === 'PRE_REQUISITE') && (
                      <p className="a08-axis">
                        <span>먼저 읽을 글</span>
                        <span className="a08-arrow" aria-hidden="true" />
                        <span>나중에 읽을 글</span>
                      </p>
                    )}
                    {map ? (
                      <Suspense fallback={<LoadingState label="그림을 그리는 중…" />}>
                        <GraphCanvas
                          key={`${scopeKey}:${layoutVersion}`}
                          graph={linked}
                          scope={scopeKey}
                          userId={account.id}
                          selectedId={selected?.id ?? null}
                          onSelect={select}
                          onOpen={(id) => void navigate(postPath(id))}
                          categories={cats}
                          colors={colors}
                        />
                      </Suspense>
                    ) : (
                      <div className="a08-notes">
                        <EmptyState title={filtered ? '고른 관계로 이어진 글이 없습니다' : '아직 이어진 글이 없습니다'}>아래에서 글을 누르고 ‘관계 추가’로 다른 글과 이어 보세요.</EmptyState>
                      </div>
                    )}
                    {loose.length > 0 && <LoosePosts nodes={loose} limit={map ? 4 : 20} filtered={filtered} colors={colors} selectedId={selected?.id ?? null} onSelect={select} />}
                    {map && <Legend />}
                  </>
                )}
              </div>
              {detail && !phone && (
                <aside className="a08-detail" aria-label="고른 글">
                  {detail}
                </aside>
              )}
            </div>
          )}
          {detail && phone && (
            <BottomSheet title="고른 글" onClose={() => setPicked(null)}>
              {detail}
            </BottomSheet>
          )}
        </>
      )}
    </div>
  )
}


/** Posts without a line on the map, so that they are not forgotten. */
function LoosePosts({ nodes, limit, filtered, colors, selectedId, onSelect }: { nodes: readonly GraphNode[]; limit: number; filtered: boolean; colors: ReadonlyMap<string, string>; selectedId: string | null; onSelect: (id: string) => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? nodes : nodes.slice(0, limit)
  return (
    <section className="a08-loose" aria-labelledby="a08-loose-h">
      <h2 id="a08-loose-h">
        {filtered ? '고른 관계가 없는 글' : '아직 연결 안 된 글'} {nodes.length}개
      </h2>
      <ul>
        {shown.map((n) => (
          <li key={n.id}>
            <button type="button" className="a08-chip" aria-pressed={n.id === selectedId} onClick={() => onSelect(n.id)}>
              <i aria-hidden="true" style={{ background: (n.category_id && colors.get(n.category_id)) || 'var(--control-border)' }} />
              <b>{nodeTitle(n.title)}</b>
            </button>
          </li>
        ))}
        {nodes.length > limit && (
          <li>
            <button type="button" className="btn btn-link" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? '접기' : `${nodes.length - limit}개 더 보기`}
            </button>
          </li>
        )}
      </ul>
    </section>
  )
}

/** The line of each kind of relation as drawn on the map; what it means is in the ⋯ settings. */
function Legend() {
  return (
    <ul className="a08-legend" aria-label="선의 종류">
      {TYPES.map((t) => (
        <li key={t}>
          <svg width="38" height="14" viewBox="0 0 38 14" aria-hidden="true">
            <path d={isDirected(t) ? 'M0 7h27' : 'M0 7h38'} fill="none" stroke="currentColor" strokeWidth={isDirected(t) ? 2.5 : 1.5} strokeDasharray={TYPE_DASH[t]} />
            {isDirected(t) && <path d="M26 1.500l12 5.500-12 5.500z" fill="currentColor" />}
          </svg>
          {TYPE_LABEL[t]}
        </li>
      ))}
    </ul>
  )
}

function ListView({ graph, selectedId, onSelect, colors }: { graph: Graph; selectedId: string | null; onSelect: (id: string) => void; colors: ReadonlyMap<string, string> }) {
  const categories = useCategories()
  return (
    <div className="a08-listview">
      <section aria-labelledby="a08-nodes-h">
        <h2 id="a08-nodes-h" className="a08-h2">
          글 {graph.nodes.length}개
        </h2>
        <CategoryTree categories={categories.data ?? []} nodes={graph.nodes} selectedId={selectedId} onSelect={onSelect} colors={colors} />
      </section>
      <section aria-labelledby="a08-edges-h">
        <h2 id="a08-edges-h" className="a08-h2">
          관계 {graph.edges.length}개
        </h2>
        {graph.edges.length === 0 ? (
          <p className="hint">표시할 관계가 없습니다.</p>
        ) : (
          <ul className="a08-list">
            {graph.edges.map((e) => (
              <li key={e.id} className="a08-edge-item">
                <button type="button" className="btn btn-link is-plain a08-node-btn" onClick={() => onSelect(e.source_id)}>
                  {nodeTitle(e.source_title)}
                </button>
                <span className="a08-edge-type">
                  {relationText(e.type, e.label)} {e.directed ? '→' : '↔'}
                </span>
                <button type="button" className="btn btn-link is-plain a08-node-btn" onClick={() => onSelect(e.target_id)}>
                  {nodeTitle(e.target_title)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useAuth, useWorkspace } from '../../app/shell/contexts'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { categoryLabel, type Category, type Graph, type GraphNode, type GraphParams, type RelationType } from './api'
import { useCategories, useGraph, useNarrowViewport, usePostPath } from './hooks'
import {
  APP_ENV,
  categoryColors,
  EDITING_LABEL,
  findPrerequisiteCycle,
  isDirected,
  nodeTitle,
  positionsKey,
  relationText,
  resetPositions,
  TYPE_DASH,
  TYPE_LABEL,
  TYPE_LINE_NAME,
  TYPE_READING,
  TYPES,
} from './model'
import { CategoryTree } from './CategoryTree'
import { PostPicker } from './PostPicker'
import './a08.css'

const GraphCanvas = lazy(() => import('./GraphCanvas'))

type Scope = 'all' | 'category' | 'center'

export default function GraphPage() {
  const [sp, setSp] = useSearchParams()
  const { account } = useAuth()
  const workspace = useWorkspace()
  const navigate = useNavigate()
  const postPath = usePostPath()
  const categories = useCategories()
  const narrow = useNarrowViewport()
  const colors = useMemo(() => categoryColors(categories.data ?? []), [categories.data])

  const postId = sp.get('post_id') ?? ''
  const categoryId = sp.get('category_id') ?? ''
  const scope: Scope = (['all', 'category', 'center'] as const).find((s) => s === sp.get('scope')) ?? (postId ? 'center' : categoryId ? 'category' : 'all')
  const depth = Math.min(3, Math.max(1, Number(sp.get('depth')) || 1))
  const typesParam = sp.get('types')
  const selectedTypes = useMemo<RelationType[]>(() => {
    const picked = TYPES.filter((t) => typesParam?.split(',').includes(t))
    return picked.length > 0 ? picked : [...TYPES]
  }, [typesParam])
  const filtered = selectedTypes.length < TYPES.length
  const isolated = sp.get('isolated') === '1'
  const includeArchived = sp.get('archived') !== '0'
  const viewParam = sp.get('view')
  const view: 'graph' | 'list' = viewParam === 'graph' || viewParam === 'list' ? viewParam : narrow ? 'list' : 'graph'

  const params = useMemo<GraphParams>(() => {
    const p: GraphParams = {}
    if (filtered) p.types = selectedTypes
    if (!includeArchived) p.include_archived = false
    if (scope === 'center') {
      p.post_id = postId
      p.depth = depth
    } else {
      if (scope === 'category') p.category_id = categoryId
      if (isolated) p.include_isolated = true
    }
    return p
  }, [filtered, selectedTypes, includeArchived, scope, postId, depth, categoryId, isolated])
  const ready = scope === 'all' || (scope === 'center' && postId !== '') || (scope === 'category' && categoryId !== '')
  const query = useGraph(params, ready)
  const graph = query.data

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k)
      else next.set(k, v)
    }
    setSp(next)
  }

  const toggleType = (type: RelationType) => {
    const set = new Set(selectedTypes)
    if (set.has(type)) set.delete(type)
    else set.add(type)
    if (set.size === 0) return
    update({ types: set.size === TYPES.length ? null : TYPES.filter((t) => set.has(t)).join(',') })
  }

  // The selected node lives in the right panel; keep it fresh when the graph reloads.
  const [picked, setPicked] = useState<GraphNode | null>(null)
  const selected = (picked && graph?.nodes.find((n) => n.id === picked.id)) || picked
  const [layoutVersion, setLayoutVersion] = useState(0)
  const select = (id: string) => {
    const node = graph?.nodes.find((n) => n.id === id)
    if (node) {
      setPicked(node)
      workspace.rightPanel.setOpen(true)
    }
  }
  const setPayload = workspace.rightPanel.setPayload
  useEffect(() => {
    setPayload(selected ? { node: selected } : null)
  }, [selected, setPayload])

  const scopeKey = `${scope}:${scope === 'center' ? `${postId}:${depth}` : scope === 'category' ? categoryId : isolated ? 'iso' : 'rel'}:${selectedTypes.join('+')}:${includeArchived ? 'a' : 'n'}`
  const userId = account.id
  const cycle = useMemo(() => (graph ? findPrerequisiteCycle(graph.edges) : null), [graph])
  const titleById = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, nodeTitle(n.title)])), [graph])

  const setScope = (next: Scope) => update({ scope: next === 'all' ? null : next, post_id: next === 'center' ? postId : null, category_id: next === 'category' ? categoryId : null, depth: null })

  return (
    <div className="page a08-page">
      <h1 className="page-title a08-title">지식 그래프</h1>

      <form className="a08-toolbar" aria-label="그래프 보기 설정" onSubmit={(e) => e.preventDefault()}>
        <div className="pick">
          <label htmlFor="a08-scope">보기 범위</label>
          <select id="a08-scope" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="all">전체</option>
            <option value="category">분류별</option>
            <option value="center">글 중심</option>
          </select>
        </div>
        {scope === 'category' && (
          <div className="pick">
            <label htmlFor="a08-category">분류</label>
            <select id="a08-category" value={categoryId} onChange={(e) => update({ category_id: e.target.value })}>
              <option value="">분류를 선택하세요</option>
              {(categories.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {categoryLabel(c.id, categories.data ?? [])}
                </option>
              ))}
            </select>
          </div>
        )}
        {scope === 'center' && (
          <div className="pick">
            <label htmlFor="a08-depth">탐색 단계</label>
            <select id="a08-depth" value={depth} onChange={(e) => update({ depth: e.target.value })}>
              {[1, 2, 3].map((d) => (
                <option key={d} value={d}>
                  {d}단계까지
                </option>
              ))}
            </select>
          </div>
        )}
        <details className="a08-filter" open={filtered || isolated || !includeArchived}>
          <summary>
            관계 종류·표시 조건
            <Glyph name="chevron-down" />
          </summary>
          <fieldset className="a08-types">
            <legend className="a08-label">관계 종류</legend>
            {TYPES.map((t) => (
              <label key={t} className="a08-check">
                <input type="checkbox" checked={selectedTypes.includes(t)} disabled={selectedTypes.length === 1 && selectedTypes.includes(t)} onChange={() => toggleType(t)} />
                <span>{TYPE_LABEL[t]}</span>
              </label>
            ))}
          </fieldset>
          <div className="a08-checks">
            {scope !== 'center' && (
              <label className="a08-check">
                <input type="checkbox" checked={isolated} onChange={(e) => update({ isolated: e.target.checked ? '1' : null })} />
                <span>관계 없는 글도 보기</span>
              </label>
            )}
            <label className="a08-check">
              <input type="checkbox" checked={includeArchived} onChange={(e) => update({ archived: e.target.checked ? null : '0' })} />
              <span>보관한 글 포함</span>
            </label>
          </div>
        </details>
        {view === 'graph' && graph && graph.nodes.length > 0 && (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              resetPositions(positionsKey(APP_ENV, userId), scopeKey)
              setLayoutVersion((v) => v + 1)
            }}
          >
            배치 초기화
          </button>
        )}
        <div className="seg a08-view-toggle" role="group" aria-label="보기 방식">
          <button type="button" aria-pressed={view === 'graph'} onClick={() => update({ view: 'graph' })}>
            그래프
          </button>
          <button type="button" aria-pressed={view === 'list'} onClick={() => update({ view: 'list' })}>
            목록
          </button>
        </div>
      </form>

      {scope === 'center' && (
        <section className="a08-center" aria-label="중심 글">
          {postId ? (
            <p className="a08-center-line">
              <span>
                중심 글: <strong>{titleById.get(postId) ?? '선택한 글'}</strong>
              </span>
              <button type="button" className="btn btn-quiet" onClick={() => update({ post_id: null })}>
                다른 글 고르기
              </button>
            </p>
          ) : (
            <p className="hint">중심으로 볼 글을 검색해 고르세요.</p>
          )}
          {!postId && <PostPicker label="중심 글 검색" buttonLabel="이 글 중심으로 보기" onPick={(p) => update({ post_id: p.id, scope: 'center' })} />}
        </section>
      )}

      {!ready && scope === 'category' && <EmptyState title="분류를 선택하세요">고른 분류와 그 소분류에 속한 글의 관계를 보여 드립니다.</EmptyState>}

      {ready && query.isPending && <LoadingState label="그래프를 불러오는 중…" />}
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

      {graph && (
        <>
          {graph.truncated && (
            <Banner kind="info">
              글이 많아 일부만 표시합니다. 전체 글 {graph.total_nodes}개 중 {graph.nodes.length}개, 관계 {graph.total_edges}개 중 {graph.edges.length}개입니다. 글 중심 보기로 바꾸거나 관계 종류를 골라 범위를 좁혀 보세요.
            </Banner>
          )}
          {cycle && (
            <Banner kind="info">
              선행 지식이 순환합니다: {cycle.map((id) => titleById.get(id) ?? '다른 글').join(' → ')}. 읽는 순서가 정해지지 않으니 관계를 확인해 보세요.
            </Banner>
          )}
          <div className={`a08-split a08-split-${view}`}>
            <CategoryTree colors={colors} compact={narrow} categories={categories.data ?? []} nodes={graph.nodes} selectedId={selected?.id ?? null} onSelect={select} />
            <div className="a08-main">
              <GraphBody
                graph={graph}
                view={view}
                scope={scope}
                scopeKey={scopeKey}
                userId={userId}
                selectedId={selected?.id ?? null}
                layoutVersion={layoutVersion}
                onSelect={select}
                onOpen={(id) => void navigate(postPath(id))}
                onShowIsolated={() => update({ isolated: '1' })}
                categories={categories.data ?? []}
                colors={colors}
              />
            </div>
          </div>
          <p className="a08-summary" role="status">
            글 {graph.nodes.length}개 · 관계 {graph.edges.length}개 표시{graph.truncated ? ` (전체 글 ${graph.total_nodes}개, 관계 ${graph.total_edges}개)` : ''}
          </p>
        </>
      )}

      <Legend />
      <p className="hint">
        {view === 'graph'
          ? '글을 고르면 오른쪽에서 관계를 더하거나 고칠 수 있습니다. 끌면 자리가 옮겨지고, 두 번 누르면 글이 열립니다. 키보드로는 ‘목록’에서 볼 수 있습니다.'
          : '글을 고르면 그 글의 관계를 더하거나 고칠 수 있습니다.'}
      </p>
    </div>
  )
}

interface BodyProps {
  graph: Graph
  view: 'graph' | 'list'
  scope: Scope
  scopeKey: string
  userId: string
  selectedId: string | null
  layoutVersion: number
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  onShowIsolated: () => void
  categories: readonly Category[]
  colors: ReadonlyMap<string, string>
}

function GraphBody(p: BodyProps) {
  const { graph } = p
  if (graph.nodes.length === 0) {
    return (
      <EmptyState
        title="표시할 글이 없습니다"
        action={
          p.scope === 'all' ? (
            <button type="button" className="btn" onClick={p.onShowIsolated}>
              관계 없는 글도 보기
            </button>
          ) : undefined
        }
      >
        {p.scope === 'center'
          ? '이 글은 보관 상태이거나 조건에 맞는 글이 없습니다.'
          : '아직 연결된 글이 없습니다. ‘관계 없는 글도 보기’로 글을 고르거나 ‘글 중심’ 범위에서 글을 검색해 열고, 오른쪽에서 관계를 추가하세요.'}
      </EmptyState>
    )
  }
  return (
    <>
      {graph.nodes.length <= 2 && <p className="hint a08-sparse">연결된 글이 아직 적습니다. 글을 선택해 다른 글과의 관계를 더해 보세요.</p>}
      {p.view === 'graph' ? (
          <Suspense fallback={<LoadingState label="그래프를 그리는 중…" />}>
            <GraphCanvas
              key={`${p.scopeKey}:${p.layoutVersion}`}
              graph={graph}
              scope={p.scopeKey}
              userId={p.userId}
              selectedId={p.selectedId}
              onSelect={p.onSelect}
              onOpen={p.onOpen}
              categories={p.categories}
              colors={p.colors}
            />
          </Suspense>
      ) : (
        <ListView graph={graph} selectedId={p.selectedId} onSelect={p.onSelect} />
      )}
    </>
  )
}

function ListView({ graph, selectedId, onSelect }: { graph: Graph; selectedId: string | null; onSelect: (id: string) => void }) {
  const categories = useCategories()
  return (
    <div className="a08-listview">
      <section aria-labelledby="a08-nodes-h">
        <h2 id="a08-nodes-h" className="a08-h2">
          글 {graph.nodes.length}개
        </h2>
        <ul className="a08-list">
          {graph.nodes.map((n) => (
            <li key={n.id} className="a08-list-item">
              <button type="button" className="btn btn-link is-plain a08-node-btn" aria-pressed={n.id === selectedId} onClick={() => onSelect(n.id)}>
                <span className="a08-node-title">{nodeTitle(n.title)}</span>
              </button>
              <span className="a08-meta">
                {categoryLabel(n.category_id, categories.data ?? [])} · {EDITING_LABEL[n.editing_state]} · 관계 {n.degree}개{n.archived ? ' · 보관됨' : ''}
                {n.depth !== null ? ` · ${n.depth === 0 ? '중심 글' : `${n.depth}단계`}` : ''}
              </span>
            </li>
          ))}
        </ul>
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
              <li key={e.id} className="a08-list-item a08-edge-item">
                <button type="button" className="btn btn-link is-plain a08-node-btn" onClick={() => onSelect(e.source_id)}>
                  {nodeTitle(e.source_title)}
                </button>
                <span className="a08-edge-type">
                  {e.directed ? '→' : '↔'} {relationText(e.type, e.label)}
                  {e.directed ? ' →' : ''}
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

/** The line of each relation type as drawn on the canvas, with its name; how to read a line folds out. */
function Legend() {
  return (
    <section className="a08-legend" aria-labelledby="a08-legend-h">
      <h2 id="a08-legend-h" className="sr-only">
        범례
      </h2>
      <ul>
        {TYPES.map((t) => (
          <li key={t}>
            <svg width="40" height="14" viewBox="0 0 40 14" aria-hidden="true">
              <path d={isDirected(t) ? 'M0 7h28' : 'M0 7h38'} fill="none" stroke="currentColor" strokeWidth={isDirected(t) ? 2.5 : 1.5} strokeDasharray={TYPE_DASH[t]} />
              {isDirected(t) && <path d="M27 1.500l12 5.500-12 5.500z" fill="currentColor" />}
            </svg>
            {TYPE_LABEL[t]}
          </li>
        ))}
      </ul>
      <details>
        <summary>
          선 읽는 법
          <Glyph name="chevron-down" />
        </summary>
        <dl>
          {TYPES.map((t) => (
            <div key={t} className="a08-legend-row">
              <dt>
                {TYPE_LABEL[t]} <span className="hint">({TYPE_LINE_NAME[t]})</span>
              </dt>
              <dd>{TYPE_READING[t]}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  )
}

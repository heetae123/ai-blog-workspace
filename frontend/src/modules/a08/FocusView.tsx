import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Glyph } from '../../shared/ui/Glyph'
import { MenuButton } from '../../shared/ui/MenuButton'
import { Banner } from '../../shared/ui/StateViews'
import { categoryLabel, type Category, type Graph, type GraphNode, type Relation, type RelationType } from './api'
import { EDITING_LABEL, NO_CATEGORY_COLOR, nodeTitle, WHICH_WAY } from './model'
import { usePostPath } from './hooks'
import { AddRelation, RelationEditor } from './RelationForms'
import { useRelationChanges } from './useRelationChanges'

interface Props {
  graph: Graph
  center: GraphNode
  types: readonly RelationType[]
  categories: readonly Category[]
  colors: ReadonlyMap<string, string>
  focusHref: (id: string) => string
}

interface Group {
  key: string
  title: string
  hint: string
  type: RelationType
  /** The other post is the start of the arrow; undefined: both directions belong here. */
  incoming?: boolean
}

const BEFORE: Group = { key: 'before', title: '먼저 읽을 글', hint: '이 글을 이해하는 데 필요해요', type: 'PRE_REQUISITE', incoming: true }
const AFTER: Group = { key: 'after', title: '다음에 읽을 글', hint: '이 글을 읽었다면 이어서', type: 'PRE_REQUISITE', incoming: false }
const OTHERS: readonly Group[] = [
  { key: 'related', title: '관련 글', hint: '함께 보면 좋아요', type: 'RELATED' },
  { key: 'sub', title: '하위 개념', hint: '더 잘게 나눈 주제예요', type: 'SUBCONCEPT' },
  { key: 'tool', title: '구현 도구', hint: '직접 해 볼 때 쓰는 글이에요', type: 'TOOL' },
]

/** One post in the middle: what to read before it, what to read next, and the rest below. */
export function FocusView({ graph, center, types, categories, colors, focusHref }: Props) {
  const postPath = usePostPath()
  const changes = useRelationChanges()
  const [adding, setAdding] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))

  const inGroup = (g: Group): Relation[] =>
    graph.edges.filter((e) => {
      if (e.type !== g.type || (e.source_id !== center.id && e.target_id !== center.id)) return false
      return g.incoming === undefined || (e.target_id === center.id) === g.incoming
    })

  const section = (g: Group) => {
    const items = inGroup(g)
    return (
      <section key={g.key} className={`a08-group is-${g.key}`} aria-labelledby={`a08-g-${g.key}`}>
        <h2 id={`a08-g-${g.key}`} className="a08-group-title">
          {g.title}
        </h2>
        <p className="a08-meta">{g.hint}</p>
        {items.length === 0 && adding !== g.key && <p className="a08-meta a08-none">아직 없습니다.</p>}
        {items.length > 0 && (
          <ul className="a08-focus-list">
            {items.map((r) => {
              const outgoing = r.source_id === center.id
              const otherId = outgoing ? r.target_id : r.source_id
              const title = nodeTitle(outgoing ? r.target_title : r.source_title)
              const other = byId.get(otherId)
              return (
                <li key={r.id}>
                  {editingId === r.id ? (
                    <RelationEditor
                      relation={r}
                      other={title}
                      onCancel={() => setEditingId(null)}
                      onDone={(text) => {
                        setEditingId(null)
                        changes.done(text)
                      }}
                    />
                  ) : (
                    <FocusCard
                      title={title}
                      href={focusHref(otherId)}
                      openHref={postPath(otherId)}
                      color={(other?.category_id && colors.get(other.category_id)) || NO_CATEGORY_COLOR}
                      meta={[categories.find((c) => c.id === other?.category_id)?.name ?? '분류 없음', other && `관계 ${other.degree}개`, other?.archived && '보관됨', g.incoming === undefined && WHICH_WAY[r.type]?.[outgoing ? 0 : 1]].filter(Boolean).join(' · ')}
                      label={r.label}
                      note={r.note}
                      onEdit={() => setEditingId(r.id)}
                      onDelete={() => changes.askDelete(r)}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {adding === g.key ? (
          <AddRelation
            node={center}
            preset={{ type: g.type, incoming: g.incoming, title: g.title }}
            onClose={() => setAdding(null)}
            onDone={() => {
              setAdding(null)
              changes.done('관계를 추가했습니다.')
            }}
          />
        ) : (
          <button type="button" className="a08-add-slot" aria-label={`${g.title} 추가`} onClick={() => setAdding(g.key)}>
            <Glyph name="plus" />
            글 추가
          </button>
        )}
      </section>
    )
  }

  const ordered = types.includes('PRE_REQUISITE')
  const others = OTHERS.filter((g) => types.includes(g.type))
  return (
    <div className="a08-focus">
      {changes.notice && (
        <Banner kind={changes.notice.kind} onDismiss={changes.clearNotice}>
          {changes.notice.text}
        </Banner>
      )}
      <div className={`a08-focus-row${ordered ? '' : ' is-alone'}`}>
        {ordered && section(BEFORE)}
        {ordered && <Arrow on={inGroup(BEFORE).length > 0} />}
        <section className="a08-focus-center" aria-label="지금 보는 글">
          <p className="a08-meta">
            {categoryLabel(center.category_id, categories)} · {EDITING_LABEL[center.editing_state]}
            {center.archived ? ' · 보관됨' : ''}
            {center.published_current ? ' · 발행됨' : ''}
          </p>
          <p className="a08-focus-title">{nodeTitle(center.title)}</p>
          <Link className="btn" to={postPath(center.id)}>
            글 열기
          </Link>
        </section>
        {ordered && <Arrow on={inGroup(AFTER).length > 0} />}
        {ordered && section(AFTER)}
      </div>
      {others.length > 0 && <div className="a08-focus-others">{others.map(section)}</div>}
      {changes.deleteDialog}
    </div>
  )
}

/** Between the columns; it turns downwards where the columns are stacked. */
function Arrow({ on }: { on: boolean }) {
  return <span className={`a08-arrow${on ? '' : ' is-off'}`} aria-hidden="true" />
}

function FocusCard(p: { title: string; href: string; openHref: string; color: string; meta: string; label: string | null; note: string | null; onEdit: () => void; onDelete: () => void }) {
  const navigate = useNavigate()
  return (
    <div className="a08-focus-card" style={{ borderLeftColor: p.color }}>
      <Link className="a08-focus-link" to={p.href}>
        <strong>{p.title}</strong>
        <small>{p.meta}</small>
        {p.label && <small>설명: {p.label}</small>}
        {p.note && <small>메모: {p.note}</small>}
      </Link>
      <MenuButton label={`더 보기 ${p.title}`} className="a08-card-more">
        {({ item }) => (
          <>
            <button {...item(() => void navigate(p.openHref))}>
              <Glyph name="file" />글 열기
            </button>
            <button {...item(p.onEdit)}>
              <Glyph name="edit" />
              관계 수정
            </button>
            <button {...item(p.onDelete)}>
              <Glyph name="trash" />
              관계 삭제
            </button>
          </>
        )}
      </MenuButton>
    </div>
  )
}

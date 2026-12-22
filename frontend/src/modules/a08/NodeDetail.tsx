import { useState } from 'react'
import { Link } from 'react-router'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { categoryLabel, type GraphNode, type Relation } from './api'
import { EDITING_LABEL, nodeTitle, TYPE_LABEL, WHICH_WAY } from './model'
import { useCategories, usePostPath, usePostRelations } from './hooks'
import { AddRelation, RelationEditor } from './RelationForms'
import { useRelationChanges } from './useRelationChanges'

interface Props {
  node: GraphNode
  /** Link to the view of only this post; absent when it is already open. */
  focusHref: string | null
  /** Absent in the bottom sheet, which has its own close button. */
  onClose?: () => void
}

/** The selected post: what it is, and its relations to add, change or delete. */
export function NodeDetail({ node, focusHref, onClose }: Props) {
  const categories = useCategories()
  const postPath = usePostPath()
  const relations = usePostRelations(node.id)
  const changes = useRelationChanges()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  return (
    <div className="a08-panel">
      <div className="a08-panel-head">
        <p className="a08-meta">
          {categoryLabel(node.category_id, categories.data ?? [])} · {EDITING_LABEL[node.editing_state]}
          {node.archived ? ' · 보관됨' : ''}
          {node.published_current ? ' · 발행됨' : ''}
        </p>
        {onClose && (
          <button type="button" className="a08-close" aria-label="닫기" onClick={onClose}>
            <Glyph name="close" size={20} />
          </button>
        )}
      </div>
      <h2 className="a08-panel-title">{nodeTitle(node.title)}</h2>
      <div className="a08-panel-actions">
        <Link className="btn" to={postPath(node.id)}>
          글 열기
        </Link>
        {focusHref && (
          <Link className="btn btn-quiet" to={focusHref}>
            이 글만 보기
          </Link>
        )}
      </div>

      {changes.notice && (
        <Banner kind={changes.notice.kind} onDismiss={changes.clearNotice}>
          {changes.notice.text}
        </Banner>
      )}

      {relations.isPending && <LoadingState label="관계를 불러오는 중…" />}
      {relations.isError && <ErrorState error={relations.error} onRetry={() => void relations.refetch()} />}
      {relations.data && relations.data.length === 0 && <p className="hint">아직 이 글과 이어진 글이 없습니다. 아래에서 다른 글과 이어 보세요.</p>}
      {relations.data && relations.data.length > 0 && (
        <ul className="a08-rel-list" aria-label="이 글의 관계 목록">
          {relations.data.map((r) => (
            <li key={r.id} className="a08-rel">
              <RelationRow
                relation={r}
                postId={node.id}
                editing={editingId === r.id}
                onEdit={() => setEditingId(r.id)}
                onCloseEdit={() => setEditingId(null)}
                onDelete={() => changes.askDelete(r)}
                onDone={(text) => {
                  setEditingId(null)
                  changes.done(text)
                }}
              />
            </li>
          ))}
        </ul>
      )}

      {adding || relations.data?.length === 0 ? (
        <AddRelation
          node={node}
          onClose={adding ? () => setAdding(false) : undefined}
          onDone={() => {
            setAdding(false)
            changes.done('관계를 추가했습니다.')
          }}
        />
      ) : (
        relations.data && (
          <button type="button" className="btn btn-quiet btn-block a08-add-open" onClick={() => setAdding(true)}>
            <Glyph name="plus" />
            관계 추가
          </button>
        )
      )}
      {changes.deleteDialog}
    </div>
  )
}

function RelationRow(props: {
  relation: Relation
  postId: string
  editing: boolean
  onEdit: () => void
  onCloseEdit: () => void
  onDelete: () => void
  onDone: (text: string) => void
}) {
  const { relation: r, postId } = props
  const outgoing = r.source_id === postId
  const other = nodeTitle(outgoing ? r.target_title : r.source_title)
  if (props.editing) return <RelationEditor relation={r} other={other} onCancel={props.onCloseEdit} onDone={props.onDone} />
  const way = WHICH_WAY[r.type]?.[outgoing ? 0 : 1]
  return (
    <>
      {/* "다음에 읽을 글" says it all; the other kinds also need their name. */}
      <p className="a08-meta">{r.type === 'PRE_REQUISITE' ? way : `${TYPE_LABEL[r.type]}${way ? ` · ${way}` : ''}`}</p>
      <p className="a08-rel-line">
        <strong>{other}</strong>
      </p>
      {r.label && <p className="a08-meta">설명: {r.label}</p>}
      {r.note && <p className="a08-meta">메모: {r.note}</p>}
      <div className="a08-row a08-rel-actions">
        <button type="button" className="btn btn-link" aria-label={`수정 ${other}`} onClick={props.onEdit}>
          수정
        </button>
        <button type="button" className="btn btn-link is-muted" aria-label={`삭제 ${other}`} onClick={props.onDelete}>
          삭제
        </button>
      </div>
    </>
  )
}

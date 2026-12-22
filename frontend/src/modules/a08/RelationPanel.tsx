import { useId, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { RightPanelProps } from '../../app/registry/types'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { categoryLabel, createRelation, deleteRelation, patchRelation, type GraphNode, type Post, type Relation, type RelationPatch, type RelationType } from './api'
import { a08Error, EDITING_LABEL, isDirected, nodeTitle, relationText, TYPE_LABEL, TYPES } from './model'
import { a08Keys, useCategories, usePostPath, usePostRelations } from './hooks'
import { PostPicker } from './PostPicker'
import './a08.css'

function nodeOf(payload: unknown): GraphNode | null {
  if (typeof payload !== 'object' || payload === null || !('node' in payload)) return null
  const node = (payload as { node: unknown }).node
  return typeof node === 'object' && node !== null && typeof (node as GraphNode).id === 'string' ? (node as GraphNode) : null
}

/** What a directed relation says about the selected post: [it is the start, it is the end] of the arrow. */
const WHICH_WAY: Partial<Record<RelationType, readonly [string, string]>> = {
  PRE_REQUISITE: ['이 글 다음에', '이 글보다 먼저'],
  SUBCONCEPT: ['이 글이 하위 개념', '상대 글이 하위 개념'],
  TOOL: ['이 글이 도구', '상대 글이 도구'],
}

type Notice = { kind: 'success' | 'error'; text: string }

export default function RelationPanel({ payload }: RightPanelProps) {
  const node = nodeOf(payload)
  if (!node) {
    return <p className="hint a08-panel-empty">그래프나 목록에서 글을 선택하면 글 정보와 관계를 여기서 확인하고 고칠 수 있습니다.</p>
  }
  return <NodeDetail key={node.id} node={node} />
}

function NodeDetail({ node }: { node: GraphNode }) {
  const queryClient = useQueryClient()
  const categories = useCategories()
  const postPath = usePostPath()
  const relations = usePostRelations(node.id)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Relation | null>(null)
  const [adding, setAdding] = useState(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: a08Keys.root })
  const remove = useMutation({
    mutationFn: (r: Relation) => deleteRelation(r.id),
    onSuccess: async () => {
      setNotice({ kind: 'success', text: '관계를 삭제했습니다. 연결된 글은 그대로 남아 있습니다.' })
      await refresh()
    },
    onError: (err) => setNotice({ kind: 'error', text: a08Error(err) }),
  })

  return (
    <div className="a08-panel">
      <h3 className="a08-panel-title">{nodeTitle(node.title)}</h3>
      <p className="a08-meta">
        {categoryLabel(node.category_id, categories.data ?? [])} · {EDITING_LABEL[node.editing_state]}
        {node.archived ? ' · 보관됨' : ''}
        {node.published_current ? ' · 발행됨' : ''}
      </p>
      <div className="a08-panel-actions">
        <Link className="btn" to={postPath(node.id)}>
          글 열기
        </Link>
        <Link className="btn btn-quiet" to={`/graph?scope=center&post_id=${encodeURIComponent(node.id)}`}>
          이 글 중심으로
        </Link>
      </div>

      {notice && (
        <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}

      <h4 className="a08-h2">이 글의 관계{relations.data && relations.data.length > 0 ? ` ${relations.data.length}개` : ''}</h4>
      {relations.isPending && <LoadingState label="관계를 불러오는 중…" />}
      {relations.isError && <ErrorState error={relations.error} onRetry={() => void relations.refetch()} />}
      {relations.data && relations.data.length === 0 && <p className="hint">아직 이 글에 만든 관계가 없습니다. 아래에서 다른 글과 연결해 보세요.</p>}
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
                onDelete={() => setDeleting(r)}
                onDone={(text) => {
                  setEditingId(null)
                  setNotice({ kind: 'success', text })
                  void refresh()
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
            setNotice({ kind: 'success', text: '관계를 추가했습니다.' })
            void refresh()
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

      {deleting && (
        <ConfirmDialog
          title="관계를 삭제할까요?"
          onCancel={() => setDeleting(null)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setDeleting(null) },
            {
              label: '관계 삭제',
              kind: 'danger',
              onClick: () => {
                const target = deleting
                setDeleting(null)
                remove.mutate(target)
              },
            },
          ]}
        >
          <p>
            {nodeTitle(deleting.source_title)} {deleting.directed ? '→' : '↔'} {nodeTitle(deleting.target_title)} ({relationText(deleting.type, deleting.label)}) 관계만 삭제됩니다. 글은 삭제되지 않습니다.
          </p>
        </ConfirmDialog>
      )}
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
  return (
    <>
      <p className="a08-meta">
        <span>{TYPE_LABEL[r.type]}</span>
        {r.directed && ` · ${WHICH_WAY[r.type]?.[outgoing ? 0 : 1]}`}
      </p>
      <p className="a08-rel-line">
        <strong>{other}</strong>
      </p>
      {r.label && <p className="a08-meta">라벨: {r.label}</p>}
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

function RelationEditor({ relation: r, other, onCancel, onDone }: { relation: Relation; other: string; onCancel: () => void; onDone: (text: string) => void }) {
  const id = useId()
  const [type, setType] = useState<RelationType>(r.type)
  const [label, setLabel] = useState(r.label ?? '')
  const [note, setNote] = useState(r.note ?? '')
  const [reverse, setReverse] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const body: RelationPatch = {}
  if (type !== r.type) body.type = type
  if (label.trim() !== (r.label ?? '')) body.label = label.trim() === '' ? null : label.trim()
  if (note.trim() !== (r.note ?? '')) body.note = note.trim() === '' ? null : note.trim()
  if (reverse && isDirected(type)) body.reverse = true
  const changed = Object.keys(body).length > 0

  const save = useMutation({
    mutationFn: () => patchRelation(r.id, body),
    onSuccess: () => onDone('관계를 변경했습니다.'),
    onError: (err) => {
      setConfirm(false)
      setError(a08Error(err))
    },
  })

  return (
    <form
      className="a08-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (changed) setConfirm(true)
      }}
      aria-label={`관계 수정 ${other}`}
    >
      <div className="a08-field">
        <label className="a08-label" htmlFor={`${id}-type`}>
          관계 종류
        </label>
        <select id={`${id}-type`} value={type} onChange={(e) => setType(e.target.value as RelationType)}>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>
      </div>
      {isDirected(type) && (
        <label className="a08-check">
          <input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} />
          <span>방향 뒤집기 (지금: {nodeTitle(r.source_title)} → {nodeTitle(r.target_title)})</span>
        </label>
      )}
      <div className="a08-field">
        <label className="a08-label" htmlFor={`${id}-label`}>
          라벨 (선택, 50자까지)
        </label>
        <input id={`${id}-label`} value={label} maxLength={50} onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div className="a08-field">
        <label className="a08-label" htmlFor={`${id}-note`}>
          메모 (선택, 500자까지)
        </label>
        <textarea id={`${id}-note`} value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="a08-row">
        <button type="submit" className="btn" disabled={!changed || save.isPending}>
          변경 저장
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          취소
        </button>
      </div>
      {confirm && (
        <ConfirmDialog
          title="관계를 변경할까요?"
          onCancel={() => setConfirm(false)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setConfirm(false) },
            { label: '변경하기', onClick: () => save.mutate(), disabled: save.isPending },
          ]}
        >
          <p>
            {nodeTitle(r.source_title)} {r.directed ? '→' : '↔'} {nodeTitle(r.target_title)} 관계를 변경합니다.
          </p>
        </ConfirmDialog>
      )}
    </form>
  )
}

function AddRelation({ node, onClose, onDone }: { node: GraphNode; onClose?: () => void; onDone: () => void }) {
  const id = useId()
  const [other, setOther] = useState<Post | null>(null)
  const [type, setType] = useState<RelationType>('RELATED')
  const [incoming, setIncoming] = useState(false)
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const self = nodeTitle(node.title)
  const otherTitle = other ? nodeTitle(other.title) : ''
  const flip = isDirected(type) && incoming
  const sourceId = flip ? (other?.id ?? '') : node.id
  const targetId = flip ? node.id : (other?.id ?? '')

  const create = useMutation({
    mutationFn: () => createRelation({ source_id: sourceId, target_id: targetId, type, label: label.trim() || null, note: note.trim() || null }),
    onSuccess: () => {
      setConfirm(false)
      setOther(null)
      setLabel('')
      setNote('')
      setError(null)
      onDone()
    },
    onError: (err) => {
      setConfirm(false)
      setError(a08Error(err))
    },
  })

  return (
    <section className="a08-add" aria-labelledby={`${id}-h`}>
      <h4 id={`${id}-h`} className="a08-h2">
        관계 추가
      </h4>
      {other ? (
        <p className="a08-center-line">
          <span>
            연결할 글: <strong>{otherTitle}</strong>
          </span>
          <button type="button" className="btn btn-quiet" onClick={() => setOther(null)}>
            다른 글 고르기
          </button>
        </p>
      ) : (
        <PostPicker label="연결할 글 검색" exclude={[node.id]} onPick={setOther} />
      )}
      <form
        className="a08-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (other) setConfirm(true)
        }}
      >
        <div className="a08-field">
          <label className="a08-label" htmlFor={`${id}-type`}>
            관계 종류
          </label>
          <select id={`${id}-type`} value={type} onChange={(e) => setType(e.target.value as RelationType)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </div>
        {isDirected(type) && (
          <div className="a08-field">
            <label className="a08-label" htmlFor={`${id}-dir`}>
              방향
            </label>
            <select id={`${id}-dir`} value={incoming ? 'in' : 'out'} onChange={(e) => setIncoming(e.target.value === 'in')}>
              <option value="out">이 글이 상대 글의 {TYPE_LABEL[type]}</option>
              <option value="in">상대 글이 이 글의 {TYPE_LABEL[type]}</option>
            </select>
          </div>
        )}
        <div className="a08-field">
          <label className="a08-label" htmlFor={`${id}-label`}>
            라벨 (선택, 50자까지)
          </label>
          <input id={`${id}-label`} value={label} maxLength={50} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <div className="a08-field">
          <label className="a08-label" htmlFor={`${id}-note`}>
            메모 (선택, 500자까지)
          </label>
          <textarea id={`${id}-note`} value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} />
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="a08-row">
          <button type="submit" className="btn" disabled={!other || create.isPending}>
            관계 추가
          </button>
          {onClose && (
            <button type="button" className="btn btn-quiet" onClick={onClose}>
              취소
            </button>
          )}
        </div>
        {!other && <p className="hint">먼저 연결할 글을 검색해 고르세요.</p>}
      </form>
      {confirm && other && (
        <ConfirmDialog
          title="관계를 추가할까요?"
          onCancel={() => setConfirm(false)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setConfirm(false) },
            { label: '추가하기', onClick: () => create.mutate(), disabled: create.isPending },
          ]}
        >
          <p>
            {flip ? otherTitle : self} {isDirected(type) ? '→' : '↔'} {flip ? self : otherTitle} ({TYPE_LABEL[type]}) 관계를 만듭니다.
          </p>
        </ConfirmDialog>
      )}
    </section>
  )
}

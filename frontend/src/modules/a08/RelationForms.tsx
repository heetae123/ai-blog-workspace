import { useId, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Glyph } from '../../shared/ui/Glyph'
import { createRelation, patchRelation, type GraphNode, type Post, type Relation, type RelationPatch, type RelationType } from './api'
import { a08Error, DIRECTION, isDirected, nodeTitle, TYPE_LABEL, TYPES } from './model'
import { PostPicker } from './PostPicker'

export function RelationEditor({ relation: r, other, onCancel, onDone }: { relation: Relation; other: string; onCancel: () => void; onDone: (text: string) => void }) {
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
          짧은 설명 (선택, 50자까지)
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

interface AddProps {
  node: Pick<GraphNode, 'id' | 'title'>
  /** The place it is added from already says the kind (and maybe the direction), so the form does not ask. */
  preset?: { type: RelationType; incoming?: boolean; title: string }
  onClose?: () => void
  onDone: () => void
}

export function AddRelation({ node, preset, onClose, onDone }: AddProps) {
  const id = useId()
  const [other, setOther] = useState<Post | null>(null)
  const [type, setType] = useState<RelationType>(preset?.type ?? 'RELATED')
  const [incoming, setIncoming] = useState(preset?.incoming ?? false)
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
        {preset ? `${preset.title} 추가` : '관계 추가'}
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
        {!preset && (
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
        )}
        {isDirected(type) && preset?.incoming === undefined && (
          <div className="a08-field">
            <label className="a08-label" htmlFor={`${id}-dir`}>
              방향
            </label>
            <select id={`${id}-dir`} value={incoming ? 'in' : 'out'} onChange={(e) => setIncoming(e.target.value === 'in')}>
              <option value="out">{DIRECTION[type]?.[0]}</option>
              <option value="in">{DIRECTION[type]?.[1]}</option>
            </select>
          </div>
        )}
        <details className="a08-more-fields">
          <summary>
            설명·메모 덧붙이기
            <Glyph name="chevron-down" />
          </summary>
          <div className="a08-field">
            <label className="a08-label" htmlFor={`${id}-label`}>
              짧은 설명 (선택, 50자까지)
            </label>
            <input id={`${id}-label`} value={label} maxLength={50} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="a08-field">
            <label className="a08-label" htmlFor={`${id}-note`}>
              메모 (선택, 500자까지)
            </label>
            <textarea id={`${id}-note`} value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} />
          </div>
        </details>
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

import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../app/shell/icons'
import { ApiError } from '../../shared/api/client'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { createTag, deleteTag, patchTag, type Tag } from './api'
import { a03Keys, useTags } from './hooks'
import { a03Error, isApiCode, previewTagName } from './util'
import './a03.css'

type Notice = { kind: 'success' | 'error' | 'info'; text: string }

export default function TagsPage() {
  const query = useTags()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [editing, setEditing] = useState<Tag | null>(null)
  const [deleting, setDeleting] = useState<Tag | null>(null)

  const tags = query.data ?? []
  const refresh = () => queryClient.invalidateQueries({ queryKey: a03Keys.root })
  const preview = previewTagName(name)

  const nameConflict = (err: unknown): Notice | null => {
    if (!isApiCode(err, 'A03_NAME_CONFLICT')) return null
    const id = err.details?.existing_id
    const existing = tags.find((t) => t.id === id)
    return {
      kind: 'info',
      text: existing ? `이미 같은 태그가 있습니다. ‘${existing.name}’ 태그를 그대로 사용하세요.` : '이미 같은 태그가 있습니다. 기존 태그를 사용하세요.',
    }
  }

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (preview === '') return
    setBusy(true)
    setNotice(null)
    try {
      const made = await createTag(name.trim())
      setName('')
      await refresh()
      setNotice({
        kind: 'success',
        text: made.name === name.trim() ? `‘${made.name}’ 태그를 만들었습니다.` : `‘${made.name}’ 태그를 만들었습니다. 입력한 ‘${name.trim()}’이(가) 규칙에 맞게 정리되어 저장되었습니다.`,
      })
    } catch (err) {
      setNotice(nameConflict(err) ?? { kind: 'error', text: a03Error(err) })
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    const target = deleting
    setDeleting(null)
    if (!target) return
    setNotice(null)
    try {
      await deleteTag(target.id)
      await refresh()
      setNotice({ kind: 'success', text: `‘${target.name}’ 태그를 삭제했습니다.` })
    } catch (err) {
      setNotice({ kind: 'error', text: a03Error(err) })
    }
  }

  return (
    <div className="page">
      <h1 className="page-title">태그</h1>
      <p className="text page-lead">글 하나에 여러 개 붙일 수 있습니다. 같은 이름은 하나만 만들 수 있습니다.</p>

      <div className="with-form">
        <form className="card form" onSubmit={(e) => void create(e)} aria-label="태그 만들기">
          <h2 className="card-title">새 태그 만들기</h2>
          <div className="field">
            <label htmlFor="a03-t-name">태그 이름</label>
            <input id="a03-t-name" type="text" maxLength={110} value={name} onChange={(e) => setName(e.target.value)} />
            <p className="hint">맨 앞의 #과 중복된 공백은 저절로 정리됩니다. 쉼표는 쓸 수 없습니다.</p>
            {preview !== '' && preview !== name.trim() && (
              <p className="a03-will-be" data-testid="tag-preview">
                저장될 이름: <strong>{preview}</strong>
              </p>
            )}
            {name.includes(',') && <p className="field-error">쉼표(,)는 태그 이름에 쓸 수 없습니다.</p>}
          </div>
          <button type="submit" className="btn btn-block" disabled={busy || preview === '' || name.includes(',')}>
            태그 만들기
          </button>
        </form>
        <div>
          {notice && (
            <Banner kind={notice.kind} onDismiss={() => setNotice(null)}>
              {notice.text}
            </Banner>
          )}

          {query.isPending && <LoadingState />}
          {query.isError && (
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
          {query.data && tags.length === 0 && <EmptyState title="아직 태그가 없습니다.">‘새 태그 만들기’에서 첫 태그를 만들어 보세요.</EmptyState>}
          {tags.length > 0 && (
            <ul className="manage" aria-label="태그 목록">
              {tags.map((t) => (
                <li key={t.id} className="manage-row">
                  <Icon name="tag" />
                  <p className="manage-name">
                    <strong>{t.name}</strong>
                  </p>
                  <div className="actions">
                    <Link className="btn btn-link" to={`/posts?tag_id=${t.id}`} aria-label={`글 ${t.post_count}개, ${t.name}`}>
                      글 {t.post_count}개
                    </Link>
                    <button type="button" className="btn btn-link is-plain" onClick={() => setEditing(t)} aria-label={`이름 변경 ${t.name}`}>
                      이름 변경
                    </button>
                    <button type="button" className="btn btn-link is-muted" onClick={() => setDeleting(t)} aria-label={`삭제 ${t.name}`}>
                      삭제
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {editing && (
        <RenameDialog
          tag={editing}
          tags={tags}
          onClose={() => setEditing(null)}
          onSaved={async (saved) => {
            setEditing(null)
            await refresh()
            setNotice({ kind: 'success', text: `태그 이름을 ‘${saved.name}’(으)로 바꿨습니다.` })
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`‘${deleting.name}’ 태그를 삭제할까요?`}
          onCancel={() => setDeleting(null)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setDeleting(null) },
            { label: '태그 삭제', kind: 'danger', onClick: () => void confirmDelete() },
          ]}
        >
          <p className="text">
            글은 삭제되지 않습니다.{' '}
            {deleting.post_count > 0 ? `이 태그가 붙은 글 ${deleting.post_count}개에서 태그가 빠지고, 글마다 수정본 번호가 하나씩 올라갑니다.` : '이 태그가 붙은 글이 없습니다.'}
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}

function RenameDialog({ tag, tags, onClose, onSaved }: { tag: Tag; tags: readonly Tag[]; onClose: () => void; onSaved: (t: Tag) => Promise<void> }) {
  const [name, setName] = useState(tag.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const preview = previewTagName(name)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await onSaved(await patchTag(tag.id, name.trim()))
    } catch (err) {
      if (err instanceof ApiError && err.code === 'A03_NAME_CONFLICT') {
        const existing = tags.find((t) => t.id === err.details?.existing_id)
        setError(existing ? `이미 ‘${existing.name}’ 태그가 있습니다. 그 태그를 사용하세요.` : '이미 같은 이름의 태그가 있습니다.')
      } else {
        setError(a03Error(err))
      }
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title="태그 이름 변경"
      onCancel={onClose}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onClose },
        { label: busy ? '저장 중…' : '저장', onClick: () => void save(), disabled: busy || preview === '' || name.includes(',') },
      ]}
    >
      <div className="field">
        <label htmlFor="a03-tr-name">새 이름</label>
        <input id="a03-tr-name" type="text" maxLength={110} value={name} onChange={(e) => setName(e.target.value)} />
        {preview !== '' && preview !== name.trim() && <p className="hint">저장될 이름: {preview}</p>}
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </ConfirmDialog>
  )
}

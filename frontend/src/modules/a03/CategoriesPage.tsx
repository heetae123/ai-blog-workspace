import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { createCategory, deleteCategory, patchCategory, type Category } from './api'
import { a03Keys, useCategories } from './hooks'
import { a03Error } from './util'
import './a03.css'

type Notice = { kind: 'success' | 'error'; text: string }

export default function CategoriesPage() {
  const query = useCategories()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [parentId, setParentId] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [editing, setEditing] = useState<Category | null>(null)
  const [deleting, setDeleting] = useState<Category | null>(null)

  const cats = query.data ?? []
  const tops = cats.filter((c) => c.parent_id === null)
  const childrenOf = (id: string) => cats.filter((c) => c.parent_id === id)
  const refresh = () => queryClient.invalidateQueries({ queryKey: a03Keys.root })

  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (name.trim() === '') return
    setBusy(true)
    setNotice(null)
    try {
      const made = await createCategory({ name: name.trim(), parent_id: parentId || null })
      setName('')
      await refresh()
      setNotice({ kind: 'success', text: `‘${made.name}’ 분류를 만들었습니다.` })
    } catch (err) {
      setNotice({ kind: 'error', text: a03Error(err) })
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
      await deleteCategory(target.id)
      await refresh()
      setNotice({ kind: 'success', text: `‘${target.name}’ 분류를 삭제했습니다.` })
    } catch (err) {
      setNotice({ kind: 'error', text: a03Error(err) })
    }
  }

  return (
    <div className="page">
      <h1 className="page-title">분류</h1>
      <p className="text page-lead">분류는 대분류와 그 아래 소분류, 두 단계까지 만들 수 있습니다. 글 하나에는 분류를 하나만 지정합니다.</p>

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
      {query.data && cats.length === 0 && (
        <EmptyState title="아직 분류가 없습니다.">아래 양식에서 첫 분류를 만들어 보세요. 분류가 없는 글도 괜찮습니다.</EmptyState>
      )}
      {tops.length > 0 && (
        <ul className="a03-tree" aria-label="분류 목록">
          {tops.map((top) => (
            <li key={top.id} className="card a03-tree-item">
              <CategoryRow category={top} onEdit={setEditing} onDelete={setDeleting} childCount={childrenOf(top.id).length} />
              {childrenOf(top.id).length > 0 && (
                <ul className="a03-subtree" aria-label={`${top.name}의 소분류`}>
                  {childrenOf(top.id).map((child) => (
                    <li key={child.id} className="a03-subitem">
                      <CategoryRow category={child} onEdit={setEditing} onDelete={setDeleting} childCount={0} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}

      <form className="card form a03-section" onSubmit={(e) => void create(e)} aria-label="분류 만들기">
        <h2 className="card-title">새 분류 만들기</h2>
        <div className="field">
          <label htmlFor="a03-c-name">이름</label>
          <input id="a03-c-name" type="text" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="a03-c-parent">상위 분류</label>
          <select id="a03-c-parent" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">없음 (대분류로 만들기)</option>
            {tops.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} 아래의 소분류
              </option>
            ))}
          </select>
          <p className="hint">소분류 아래에는 더 만들 수 없습니다.</p>
        </div>
        <button type="submit" className="btn" disabled={busy || name.trim() === ''}>
          분류 만들기
        </button>
      </form>

      {editing && (
        <EditDialog
          category={editing}
          tops={tops}
          hasChildren={childrenOf(editing.id).length > 0}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null)
            await refresh()
            setNotice({ kind: 'success', text: '분류를 수정했습니다.' })
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`‘${deleting.name}’ 분류를 삭제할까요?`}
          onCancel={() => setDeleting(null)}
          actions={[
            { label: '취소', kind: 'quiet', onClick: () => setDeleting(null) },
            { label: '분류 삭제', kind: 'danger', onClick: () => void confirmDelete() },
          ]}
        >
          <p className="text">
            글은 삭제되지 않습니다.{' '}
            {deleting.post_count > 0
              ? `이 분류를 쓰는 글 ${deleting.post_count}개는 ‘분류 없음’으로 바뀌고, 각 글에 수정 기록이 하나씩 남습니다.`
              : '이 분류를 쓰는 글이 없어 다른 글에는 영향이 없습니다.'}
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}

function CategoryRow({
  category,
  childCount,
  onEdit,
  onDelete,
}: {
  category: Category
  childCount: number
  onEdit: (c: Category) => void
  onDelete: (c: Category) => void
}) {
  const blocked = childCount > 0
  return (
    <div className="a03-row">
      <div className="a03-row-main">
        <p className="a03-row-name">{category.name}</p>
        <p className="hint">
          <Link to={`/posts?category=${category.id}`} aria-label={`${category.name} 분류의 글 ${category.post_count}개 보기`}>
            글 {category.post_count}개
          </Link>
          {category.parent_id === null ? ` · 소분류 ${childCount}개` : ''}
        </p>
        {blocked && <p className="hint">하위 분류가 있어 삭제할 수 없습니다. 하위 분류를 먼저 삭제하거나 옮겨 주세요.</p>}
      </div>
      <div className="actions">
        <button type="button" className="btn btn-quiet" onClick={() => onEdit(category)} aria-label={`이름·위치 변경 ${category.name}`}>
          이름·위치 변경
        </button>
        <button type="button" className="btn btn-quiet" disabled={blocked} onClick={() => onDelete(category)} aria-label={`삭제 ${category.name}`}>
          삭제
        </button>
      </div>
    </div>
  )
}

function EditDialog({
  category,
  tops,
  hasChildren,
  onClose,
  onSaved,
}: {
  category: Category
  tops: readonly Category[]
  hasChildren: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [name, setName] = useState(category.name)
  const [parentId, setParentId] = useState(category.parent_id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    const body: { name?: string; parent_id?: string | null } = {}
    if (name.trim() !== category.name) body.name = name.trim()
    if ((parentId || null) !== category.parent_id) body.parent_id = parentId || null
    if (Object.keys(body).length === 0) {
      onClose()
      return
    }
    setBusy(true)
    setError(null)
    try {
      await patchCategory(category.id, body)
      await onSaved()
    } catch (err) {
      setError(a03Error(err))
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title="분류 이름·위치 변경"
      onCancel={onClose}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onClose },
        { label: busy ? '저장 중…' : '저장', onClick: () => void save(), disabled: busy || name.trim() === '' },
      ]}
    >
      <div className="field">
        <label htmlFor="a03-e-name">이름</label>
        <input id="a03-e-name" type="text" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="a03-e-parent">상위 분류</label>
        <select id="a03-e-parent" value={parentId} onChange={(e) => setParentId(e.target.value)}>
          <option value="">없음 (대분류)</option>
          {tops
            .filter((t) => t.id !== category.id)
            .map((t) => (
              <option key={t.id} value={t.id} disabled={hasChildren}>
                {t.name} 아래의 소분류
              </option>
            ))}
        </select>
        {hasChildren && <p className="hint">소분류가 있는 분류는 다른 분류 아래로 옮길 수 없습니다.</p>}
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </ConfirmDialog>
  )
}

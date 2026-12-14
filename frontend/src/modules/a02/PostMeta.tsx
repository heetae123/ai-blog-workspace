// Category and tags of the post, set in the editor itself (UX phase 1). Every change is a PATCH of flag fields right away.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { errorMessage } from '../../shared/api/messages'
import { createTag, listCategories, listTags, patchPostMeta, type Tag } from './api'

export interface PostMetaProps {
  postId: string | null
  categoryId: string | null
  tagIds: string[]
  disabled: boolean
}

const keys = { categories: ['a02', 'categories'] as const, tags: ['a02', 'tags'] as const }

export function PostMeta({ postId, categoryId: initialCategory, tagIds: initialTags, disabled }: PostMetaProps) {
  const uid = useId()
  const qc = useQueryClient()
  const [categoryId, setCategoryId] = useState<string | null>(initialCategory)
  const [tagIds, setTagIds] = useState<string[]>(initialTags)
  const [newTag, setNewTag] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const enabled = postId !== null
  const categories = useQuery({ queryKey: keys.categories, queryFn: ({ signal }) => listCategories(signal), enabled, retry: false })
  const tags = useQuery({ queryKey: keys.tags, queryFn: ({ signal }) => listTags(signal), enabled, retry: false })

  if (!postId) {
    return (
      <p className="text hint a02-meta" data-testid="a02-meta-unsaved">
        저장하면 분류와 태그를 정할 수 있습니다.
      </p>
    )
  }

  const errorId = `${uid}-error`
  const statusId = `${uid}-status`
  const describedBy = error ? errorId : undefined
  const off = disabled || busy

  /** PATCH the post; on failure the previous values come back and the error is shown next to the controls. */
  const apply = async (body: { category_id?: string | null; tag_ids?: string[] }, done: string, rollback: () => void) => {
    setBusy(true)
    setError(null)
    setStatus('저장 중…')
    try {
      const post = await patchPostMeta(postId, body)
      setCategoryId(post.category_id ?? null)
      setTagIds(post.tag_ids ?? [])
      setStatus(done)
    } catch (err) {
      rollback()
      setStatus(null)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const changeCategory = (value: string) => {
    const prev = categoryId
    const next = value === '' ? null : value
    setCategoryId(next)
    void apply({ category_id: next }, next ? '분류를 저장했습니다.' : '분류를 없앴습니다.', () => setCategoryId(prev))
  }

  const toggleTag = (id: string) => {
    const prev = tagIds
    const next = prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    setTagIds(next)
    void apply({ tag_ids: next }, '태그를 저장했습니다.', () => setTagIds(prev))
  }

  const addTag = async () => {
    const name = newTag.trim()
    if (name === '') return
    const prev = tagIds
    const existing = (tags.data ?? []).find((t) => t.name.toLowerCase() === name.toLowerCase())
    setBusy(true)
    setError(null)
    setStatus('태그 만드는 중…')
    try {
      const tag: Tag = existing ?? (await createTag(name))
      if (!existing) await qc.invalidateQueries({ queryKey: keys.tags })
      const next = prev.includes(tag.id) ? prev : [...prev, tag.id]
      const post = await patchPostMeta(postId, { tag_ids: next })
      setTagIds(post.tag_ids ?? next)
      setNewTag('')
      setStatus(existing ? `이미 있는 태그 '${tag.name}'를 골랐습니다.` : `태그 '${tag.name}'를 만들고 골랐습니다.`)
    } catch (err) {
      setTagIds(prev)
      setStatus(null)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="a02-meta" data-testid="a02-meta">
      <div className="a02-meta-field">
        <label htmlFor={`${uid}-category`} className="a02-meta-label">
          분류
        </label>
        <select id={`${uid}-category`} className="a02-tool-select" value={categoryId ?? ''} disabled={off || categories.isPending} onChange={(e) => changeCategory(e.target.value)} aria-describedby={describedBy}>
          <option value="">분류 없음</option>
          {(categories.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {categories.isError && (
          <p className="text field-error" role="alert">
            분류 목록을 불러오지 못했습니다.{' '}
            <button type="button" className="btn btn-quiet" onClick={() => void categories.refetch()}>
              다시 시도
            </button>
          </p>
        )}
      </div>

      <fieldset className="a02-meta-tags" aria-describedby={describedBy}>
        <legend className="a02-meta-label">태그</legend>
        {tags.isPending && <span className="text hint">불러오는 중…</span>}
        {tags.isSuccess && tags.data.length === 0 && <span className="text hint">아직 태그가 없습니다. 아래에서 새로 만드세요.</span>}
        {(tags.data ?? []).map((t) => (
          <label key={t.id} className={`a02-tag${tagIds.includes(t.id) ? ' is-on' : ''}`}>
            <input type="checkbox" checked={tagIds.includes(t.id)} disabled={off} onChange={() => toggleTag(t.id)} />
            <span>{t.name}</span>
          </label>
        ))}
        {tags.isError && (
          <span className="text field-error" role="alert">
            태그 목록을 불러오지 못했습니다.{' '}
            <button type="button" className="btn btn-quiet" onClick={() => void tags.refetch()}>
              다시 시도
            </button>
          </span>
        )}
      </fieldset>

      <form
        className="a02-meta-new"
        onSubmit={(e) => {
          e.preventDefault()
          void addTag()
        }}
      >
        <label htmlFor={`${uid}-newtag`} className="a02-meta-label">
          새 태그
        </label>
        <input id={`${uid}-newtag`} className="a02-meta-input" type="text" maxLength={50} value={newTag} disabled={off} onChange={(e) => setNewTag(e.target.value)} aria-describedby={describedBy} placeholder="태그 이름" />
        <button type="submit" className="btn" disabled={off || newTag.trim() === ''}>
          새 태그 만들기
        </button>
      </form>

      <p id={statusId} className="text hint a02-meta-status" role="status" aria-live="polite">
        {status ?? ''}
      </p>
      {error && (
        <p id={errorId} className="text field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

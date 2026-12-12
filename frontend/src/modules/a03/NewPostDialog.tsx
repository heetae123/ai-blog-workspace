import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { createPost } from './api'
import { a03Keys, useOpenPost } from './hooks'
import { a03Error, newKey } from './util'

/** Creates a post (idempotent key per dialog visit) and opens it (13.8). The title is optional. */
export function NewPostDialog({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const key = useRef(newKey())
  const queryClient = useQueryClient()
  const open = useOpenPost()

  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const post = await createPost({ title: title.trim(), idempotency_key: key.current })
      await queryClient.invalidateQueries({ queryKey: a03Keys.root })
      onClose()
      open(post.id)
    } catch (err) {
      setError(a03Error(err))
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title="새 글 쓰기"
      onCancel={onClose}
      actions={[
        { label: '취소', kind: 'quiet', onClick: onClose },
        { label: busy ? '만드는 중…' : '글 만들기', onClick: () => void submit(), disabled: busy },
      ]}
    >
      <div className="field">
        <label htmlFor="a03-new-title">제목 (나중에 정해도 됩니다)</label>
        <input
          id="a03-new-title"
          type="text"
          maxLength={250}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void submit()
            }
          }}
        />
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </ConfirmDialog>
  )
}

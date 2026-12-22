import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { deleteRelation, type Relation } from './api'
import { a08Keys } from './hooks'
import { a08Error, nodeTitle, relationText } from './model'

interface Notice {
  kind: 'success' | 'error'
  text: string
}

/** What every place that changes relations shares: the result message, the refresh and the deletion with its question. */
export function useRelationChanges() {
  const queryClient = useQueryClient()
  const [notice, setNotice] = useState<Notice | null>(null)
  const [deleting, setDeleting] = useState<Relation | null>(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: a08Keys.root })
  const remove = useMutation({
    mutationFn: (r: Relation) => deleteRelation(r.id),
    onSuccess: async () => {
      setNotice({ kind: 'success', text: '관계를 삭제했습니다. 연결된 글은 그대로 남아 있습니다.' })
      await refresh()
    },
    onError: (err) => setNotice({ kind: 'error', text: a08Error(err) }),
  })
  const done = (text: string) => {
    setNotice({ kind: 'success', text })
    void refresh()
  }
  const deleteDialog = deleting && (
    <ConfirmDialog
      title="관계를 삭제할까요?"
      onCancel={() => setDeleting(null)}
      actions={[
        { label: '취소', kind: 'quiet', onClick: () => setDeleting(null) },
        {
          label: '관계 삭제',
          kind: 'danger',
          onClick: () => {
            setDeleting(null)
            remove.mutate(deleting)
          },
        },
      ]}
    >
      <p>
        {nodeTitle(deleting.source_title)} {deleting.directed ? '→' : '↔'} {nodeTitle(deleting.target_title)} ({relationText(deleting.type, deleting.label)}) 관계만 삭제됩니다. 글은 삭제되지 않습니다.
      </p>
    </ConfirmDialog>
  )
  return { notice, clearNotice: () => setNotice(null), done, askDelete: setDeleting, deleteDialog }
}

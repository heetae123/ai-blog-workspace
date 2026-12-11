import { useState } from 'react'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import type { NavigationGuard } from '../registry/types'

interface Props {
  guard: NavigationGuard
  /** Called after the user chose to go on (saved or discarded). */
  onLeave: () => void
  onStay: () => void
}

/** Unsaved-change protection: save (server acknowledged) then leave, leave without saving, or keep editing. */
export function LeaveDialog({ guard, onLeave, onStay }: Props) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const saveAndLeave = async () => {
    setSaving(true)
    setFailed(false)
    let ok = false
    try {
      ok = (await guard.saveDraft()).ok
    } catch {
      ok = false
    }
    setSaving(false)
    if (ok) onLeave()
    else setFailed(true)
  }

  return (
    <ConfirmDialog
      title="저장하지 않은 변경 사항이 있습니다"
      onCancel={onStay}
      actions={[
        { label: '계속 편집', onClick: onStay, kind: 'quiet' },
        { label: saving ? '저장 중…' : '저장 후 이동', onClick: () => void saveAndLeave(), disabled: saving },
        {
          label: '저장하지 않고 이동',
          kind: 'danger',
          disabled: saving,
          onClick: () => {
            guard.discard()
            onLeave()
          },
        },
      ]}
    >
      <p className="text">이동하면 저장하지 않은 내용이 사라질 수 있습니다. 먼저 저장할 수 있습니다.</p>
      {failed && (
        <p className="text field-error" role="alert">
          저장하지 못했습니다. 작성한 내용은 그대로 유지됩니다. 다시 시도하거나 계속 편집해 주세요.
        </p>
      )}
    </ConfirmDialog>
  )
}

import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { formatDateTime } from '../../shared/format'
import { warningText, warningWhere } from './labels'
import type { Warning } from './model'
import type { Dialog } from './session'

function WarningList({ warnings }: { warnings: readonly Warning[] }) {
  if (warnings.length === 0) return null
  return (
    <ul className="a02-warning-list">
      {warnings.map((w, i) => (
        <li key={`${w.code}-${w.path}-${i}`}>
          <span className="a02-warning-text">{warningText(w)}</span> <span className="a02-warning-where">({warningWhere(w)})</span>
        </li>
      ))}
    </ul>
  )
}

interface SessionDialogProps {
  dialog: NonNullable<Dialog>
  onApproveLoss: () => void
  onApproveApply: () => void
  onRevert: () => void
  onCancel: () => void
  onRestore: () => void
  onDiscardRecord: () => void
}

/** Loss warning (RICH to MARKDOWN), apply confirmation (Markdown to the document) and recovery offer (16.3, 16.5). */
export function SessionDialog(p: SessionDialogProps) {
  const d = p.dialog
  if (d.type === 'loss') {
    return (
      <ConfirmDialog
        title="Markdown으로 바꾸면 일부가 달라집니다"
        onCancel={p.onCancel}
        actions={[
          { label: '취소', onClick: p.onCancel, kind: 'quiet' },
          { label: '전환', onClick: p.onApproveLoss },
        ]}
      >
        <p className="text">전환만으로는 글이 바뀌지 않습니다. 아래 내용은 Markdown에서 표현되지 않거나 달라집니다. 원문을 고치기 시작하면 이 차이가 글에 반영됩니다.</p>
        <WarningList warnings={d.warnings} />
        {d.roundTripMismatch && <p className="text">Markdown으로 바꾼 뒤 다시 읽으면 글이 조금 달라지는 부분이 있습니다.</p>}
      </ConfirmDialog>
    )
  }
  if (d.type === 'apply') {
    const blocked = d.pending.blocked
    return (
      <ConfirmDialog
        title="Markdown 변경을 글에 적용할까요?"
        onCancel={p.onCancel}
        actions={[
          { label: '취소', onClick: p.onCancel, kind: 'quiet' },
          { label: '되돌리기', onClick: p.onRevert, kind: 'quiet' },
          { label: '적용', onClick: p.onApproveApply, disabled: blocked },
        ]}
      >
        {blocked ? (
          <p className="text" role="alert">
            이 원문은 글로 바꿀 수 없습니다. 원문을 고치거나 되돌려 주세요.
          </p>
        ) : (
          <p className="text">적용하면 아래 부분이 글에서 달라집니다. 적용한 뒤에는 편집기의 실행 취소 이력이 새로 시작됩니다.</p>
        )}
        {d.reconfirm && !blocked && (
          <p className="text" role="alert">
            확인하는 동안 원문이 바뀌어 경고를 다시 확인해야 합니다.
          </p>
        )}
        <WarningList warnings={d.pending.warnings} />
      </ConfirmDialog>
    )
  }
  return (
    <ConfirmDialog
      title="저장되지 않은 변경이 있습니다"
      onCancel={p.onDiscardRecord}
      actions={[
        { label: '복구', onClick: p.onRestore },
        { label: '버리기', onClick: p.onDiscardRecord, kind: 'danger' },
      ]}
    >
      <p className="text">이 브라우저에 {formatDateTime(d.record.updated_at)}에 기록된 내용이 있습니다. 복구하면 편집기에 불러오고 다시 저장합니다.</p>
    </ConfirmDialog>
  )
}

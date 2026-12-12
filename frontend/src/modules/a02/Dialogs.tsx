import { useEffect, useState } from 'react'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { formatDateTime } from '../../shared/format'
import { assetUrl, listAssets, type Asset } from './api'
import { warningText, warningWhere } from './labels'
import type { Warning } from './model'
import type { Dialog } from './session'
import { isAllowedLinkHref } from './extensions'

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

export function LinkDialog({ initial, onSubmit, onRemove, onCancel }: { initial: string; onSubmit: (href: string) => void; onRemove: () => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const submit = () => {
    const href = value.trim()
    if (!isAllowedLinkHref(href)) {
      setError('http://, https://, mailto: 또는 #로 시작하는 주소만 쓸 수 있습니다.')
      return
    }
    onSubmit(href)
  }
  return (
    <ConfirmDialog
      title="링크"
      onCancel={onCancel}
      actions={[
        { label: '취소', onClick: onCancel, kind: 'quiet' },
        ...(initial ? [{ label: '링크 해제', onClick: onRemove, kind: 'danger' as const }] : []),
        { label: '적용', onClick: submit },
      ]}
    >
      <label className="field">
        <span className="label">주소</span>
        <input
          className="input"
          type="text"
          inputMode="url"
          value={value}
          autoFocus
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submit()
            }
          }}
        />
      </label>
      {error && (
        <p className="text field-error" role="alert">
          {error}
        </p>
      )}
    </ConfirmDialog>
  )
}

/** Pick an image from the asset library (GET /assets?kind=IMAGE). */
export function LibraryDialog({ onPick, onCancel }: { onPick: (asset: Asset) => void; onCancel: () => void }) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error' } | { status: 'ready'; items: Asset[] }>({ status: 'loading' })
  useEffect(() => {
    const ctl = new AbortController()
    listAssets('IMAGE', ctl.signal).then(
      (items) => setState({ status: 'ready', items }),
      () => {
        if (!ctl.signal.aborted) setState({ status: 'error' })
      },
    )
    return () => ctl.abort()
  }, [])
  return (
    <ConfirmDialog title="보관함에서 이미지 고르기" onCancel={onCancel} actions={[{ label: '닫기', onClick: onCancel, kind: 'quiet' }]}>
      {state.status === 'loading' && <p className="text">불러오는 중…</p>}
      {state.status === 'error' && <p className="text field-error">보관함을 불러오지 못했습니다. 잠시 후 다시 열어 주세요.</p>}
      {state.status === 'ready' && state.items.length === 0 && <p className="text">보관함에 이미지가 없습니다. 이미지를 올려 넣어 주세요.</p>}
      {state.status === 'ready' && state.items.length > 0 && (
        <ul className="a02-library">
          {state.items.map((a) => (
            <li key={a.id}>
              <button type="button" className="a02-library-item" onClick={() => onPick(a)}>
                <img src={assetUrl(a.id)} alt="" loading="lazy" />
                <span>{a.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  )
}

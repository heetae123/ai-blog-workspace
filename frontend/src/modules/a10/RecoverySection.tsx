import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../../app/shell/contexts'
import { getRecoveryAdmin } from '../../shared/recoveryAdmin'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Banner, LoadingState } from '../../shared/ui/StateViews'
import { SettingsSection } from './SettingsSection'

/** "복구 기록 지우기" (MODULE_CONTRACTS 16.5): the editor keeps unsaved text in this browser; here the user can wipe it. */
export function RecoverySection() {
  const { account } = useAuth()
  const [count, setCount] = useState<number | null | 'unavailable'>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  const load = useCallback(async () => {
    const admin = getRecoveryAdmin()
    if (!admin) {
      setCount('unavailable')
      return
    }
    try {
      setCount(await admin.count(account.id))
    } catch {
      setCount('unavailable')
    }
  }, [account.id])

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- loads the IndexedDB record count (external system) on mount; the async result is stored in state
    void load()
  }, [load])

  const clear = async () => {
    setConfirming(false)
    setBusy(true)
    setResult(null)
    try {
      await getRecoveryAdmin()?.clear(account.id)
      setResult({ kind: 'success', text: '복구 기록을 지웠습니다.' })
    } catch {
      setResult({ kind: 'error', text: '복구 기록을 지우지 못했습니다. 브라우저 저장소를 확인해 주세요.' })
    }
    setBusy(false)
    await load()
  }

  return (
    <SettingsSection id="recovery-title" title="복구 기록" lead="저장하지 못한 글을 이 브라우저에 임시로 보관합니다.">
      <div className="a10-recovery">
        <div>
          {count === null && <LoadingState />}
          {count === 'unavailable' && <p>이 브라우저에서는 복구 기록을 확인할 수 없습니다.</p>}
          {typeof count === 'number' && <p data-testid="recovery-count">{count === 0 ? '보관된 복구 기록이 없습니다.' : `보관된 복구 기록 ${count}개`}</p>}
          <p className="hint">암호화되지 않으니 공용 PC에서는 지워 주세요.</p>
        </div>
        <button type="button" className="btn btn-quiet" disabled={busy || typeof count !== 'number' || count === 0} onClick={() => setConfirming(true)}>
          복구 기록 지우기
        </button>
      </div>
      {result && <Banner kind={result.kind}>{result.text}</Banner>}
      {confirming && (
        <ConfirmDialog
          title="복구 기록을 지울까요?"
          onCancel={() => setConfirming(false)}
          actions={[
            { label: '취소', onClick: () => setConfirming(false), kind: 'quiet' },
            { label: '지우기', kind: 'danger', onClick: () => void clear() },
          ]}
        >
          <p className="text">이 브라우저에 보관된 저장되지 않은 글 {typeof count === 'number' ? `${count}개` : ''}가 사라집니다. 되돌릴 수 없습니다.</p>
        </ConfirmDialog>
      )}
    </SettingsSection>
  )
}

import { useState, type FormEvent } from 'react'
import { fetchCsrf, postPassword } from '../../shared/api/auth'
import { ApiError } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import { Banner } from '../../shared/ui/StateViews'

export const PASSWORD_MIN = 12
export const PASSWORD_MAX = 128

interface Errors {
  current?: string
  next?: string
  confirm?: string
}

function validatePasswordChange(current: string, next: string, confirm: string): Errors {
  const errors: Errors = {}
  if (!current) errors.current = '현재 비밀번호를 입력해 주세요.'
  if (next.length < PASSWORD_MIN || next.length > PASSWORD_MAX) {
    errors.next = `새 비밀번호는 ${PASSWORD_MIN}자 이상 ${PASSWORD_MAX}자 이하로 입력해 주세요.`
  } else if (next === current) {
    errors.next = '현재 비밀번호와 다른 비밀번호를 입력해 주세요.'
  }
  if (confirm !== next) errors.confirm = '새 비밀번호가 서로 일치하지 않습니다.'
  return errors
}

function serverFieldMessages(err: unknown): string[] {
  if (!(err instanceof ApiError)) return []
  const fields = err.details?.fields
  if (typeof fields !== 'object' || fields === null) return []
  const list = (fields as Record<string, unknown>).new_password
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
}

export function PasswordForm({ hasPassword }: { hasPassword: boolean }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  if (!hasPassword) {
    return (
      <p className="text">
        이 계정에는 비밀번호가 설정되어 있지 않아 Google 로그인으로만 로그인합니다. 비밀번호 설정은 서버 PC의 관리 명령으로만 할 수 있습니다.
      </p>
    )
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    const found = validatePasswordChange(current, next, confirm)
    setErrors(found)
    setResult(null)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    try {
      await postPassword({ current_password: current, new_password: next })
      setCurrent('')
      setNext('')
      setConfirm('')
      await fetchCsrf().catch(() => undefined)
      setResult({ kind: 'success', text: '비밀번호를 변경했습니다. 다른 기기의 로그인은 모두 해제되었습니다.' })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'A10_INVALID_CREDENTIALS') {
        setErrors({ current: '현재 비밀번호가 올바르지 않습니다.' })
      } else {
        const detail = serverFieldMessages(err)
        setResult({ kind: 'error', text: `${errorMessage(err)}${detail.length ? ` ${detail.join(' ')}` : ''}` })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="form a10-form" onSubmit={(e) => void submit(e)} noValidate aria-label="비밀번호 변경">
      <div className="a10-passwords">
      <div className="field">
        <label htmlFor="pw-current">현재 비밀번호</label>
        <input id="pw-current" type="password" autoComplete="current-password" value={current} aria-invalid={errors.current ? true : undefined} onChange={(e) => setCurrent(e.target.value)} />
        {errors.current && (
          <p className="field-error" role="alert">
            {errors.current}
          </p>
        )}
      </div>
      <div className="field">
        <label htmlFor="pw-new">새 비밀번호</label>
        <input id="pw-new" type="password" autoComplete="new-password" value={next} aria-invalid={errors.next ? true : undefined} aria-describedby="pw-new-hint" onChange={(e) => setNext(e.target.value)} />
        {errors.next && (
          <p className="field-error" role="alert">
            {errors.next}
          </p>
        )}
      </div>
      <div className="field">
        <label htmlFor="pw-confirm">새 비밀번호 확인</label>
        <input id="pw-confirm" type="password" autoComplete="new-password" value={confirm} aria-invalid={errors.confirm ? true : undefined} onChange={(e) => setConfirm(e.target.value)} />
        {errors.confirm && (
          <p className="field-error" role="alert">
            {errors.confirm}
          </p>
        )}
      </div>
      </div>
      <p id="pw-new-hint" className="hint">
        {PASSWORD_MIN}자 이상 {PASSWORD_MAX}자 이하. 흔한 단어나 숫자만으로 된 비밀번호는 쓸 수 없습니다.
      </p>
      {result && <Banner kind={result.kind}>{result.text}</Banner>}
      <div className="actions">
        <button type="submit" className="btn btn-quiet" disabled={busy}>
          {busy ? '변경 중…' : '비밀번호 변경'}
        </button>
      </div>
    </form>
  )
}

import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { fetchCsrf, googleLoginStartUrl, postLogin } from '../../shared/api/auth'
import { ApiError } from '../../shared/api/client'
import { errorMessage, messageForCode } from '../../shared/api/messages'
import { queryKeys } from '../../shared/api/queries'
import { safeInternalPath } from '../../shared/navigation'
import { Banner } from '../../shared/ui/StateViews'
import './a10.css'

const DEFAULT_RETRY_SECONDS = 60
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RETURN_TO_PATTERN = /^\/(?!\/)[A-Za-z0-9\-._~/%?=&]*$/

export function formatWait(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return m > 0 ? `${m}분 ${s}초` : `${s}초`
}

function useCountdown(initial: number | null): [number, (seconds: number) => void] {
  const [remaining, setRemaining] = useState(initial ?? 0)
  const active = remaining > 0
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setRemaining((r) => Math.max(0, r - 1)), 1000)
    return () => clearInterval(timer)
  }, [active])
  return [remaining, setRemaining]
}

export default function LoginPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const errorCode = params.get('error')
  const next = safeInternalPath(params.get('next'))

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({})
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [wait, setWait] = useCountdown(null)

  const urlError = errorCode
    ? (messageForCode(errorCode) ?? '로그인하지 못했습니다. 다시 시도해 주세요.')
    : null

  const validate = (): boolean => {
    const errors: { email?: string; password?: string } = {}
    const trimmed = email.trim()
    if (!trimmed) errors.email = '이메일을 입력해 주세요.'
    else if (!EMAIL_PATTERN.test(trimmed) || trimmed.length > 254) errors.email = '이메일 형식이 올바르지 않습니다.'
    if (!password) errors.password = '비밀번호를 입력해 주세요.'
    else if (password.length > 128) errors.password = '비밀번호는 128자 이하로 입력해 주세요.'
    setFieldErrors(errors)
    return Object.keys(errors).length === 0
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting || wait > 0 || !validate()) return
    setSubmitting(true)
    setFormError(null)
    try {
      let account
      try {
        account = await postLogin(email.trim(), password)
      } catch (err) {
        if (!(err instanceof ApiError && err.code === 'CSRF_FAILED')) throw err
        // The token may be missing or stale: fetch a fresh one and send the same request once more.
        await fetchCsrf()
        account = await postLogin(email.trim(), password)
      }
      queryClient.setQueryData(queryKeys.me, account)
      await fetchCsrf().catch(() => undefined) // the token is rotated at login
      void navigate(next, { replace: true })
    } catch (err) {
      setPassword('')
      if (err instanceof ApiError && err.code === 'RATE_LIMITED') {
        const seconds = err.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS
        setWait(seconds)
        setFormError('로그인 시도가 너무 많습니다.')
      } else if (err instanceof ApiError && err.code === 'CSRF_FAILED') {
        setFormError('보안 확인에 실패했습니다. 다시 시도해 주세요.')
      } else {
        setFormError(errorMessage(err))
      }
    } finally {
      setSubmitting(false)
    }
  }

  const returnTo = next !== '/' && RETURN_TO_PATTERN.test(next) ? next : undefined

  return (
    <div className="auth-page">
      <main className="auth-card card">
        <h1 className="auth-title">AI Blog Workspace</h1>
        <p className="text auth-lead">계정에 로그인해 작업 공간을 시작하세요.</p>

        {urlError && (
          <Banner
            kind="error"
            onDismiss={() => {
              const p = new URLSearchParams(params)
              p.delete('error')
              setParams(p, { replace: true })
            }}
          >
            {urlError}
          </Banner>
        )}

        <form className="form" onSubmit={(e) => void submit(e)} noValidate aria-label="이메일 로그인">
          <div className="field">
            <label htmlFor="login-email">이메일</label>
            <input
              id="login-email"
              type="email"
              autoComplete="username"
              value={email}
              maxLength={254}
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
              onChange={(e) => setEmail(e.target.value)}
            />
            {fieldErrors.email && (
              <p id="login-email-error" className="field-error" role="alert">
                {fieldErrors.email}
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="login-password">비밀번호</label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              value={password}
              aria-invalid={fieldErrors.password ? true : undefined}
              aria-describedby={fieldErrors.password ? 'login-password-error' : undefined}
              onChange={(e) => setPassword(e.target.value)}
            />
            {fieldErrors.password && (
              <p id="login-password-error" className="field-error" role="alert">
                {fieldErrors.password}
              </p>
            )}
          </div>

          {formError && (
            <p className="field-error form-error" role="alert">
              {formError}
              {wait > 0 && <> {formatWait(wait)} 뒤에 다시 시도할 수 있습니다.</>}
            </p>
          )}

          <button type="submit" className="btn btn-block" disabled={submitting || wait > 0}>
            {submitting ? '로그인 중…' : wait > 0 ? `${formatWait(wait)} 후 다시 시도` : '로그인'}
          </button>
        </form>

        <div className="auth-divider" role="separator">
          <span>또는</span>
        </div>
        <a className="btn btn-quiet btn-block" href={googleLoginStartUrl(returnTo)}>
          Google로 로그인
        </a>
        <p className="text auth-note">Google 로그인은 계정 설정에서 미리 연결한 Google 계정만 사용할 수 있습니다.</p>
      </main>
    </div>
  )
}

import { useCallback, useEffect, useState } from 'react'
import { ApiError, getHealth, type HealthResult } from '../shared/api/client'
import type { Environment } from '../shared/api/types'

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; result: HealthResult }
  | { kind: 'error'; message: string; traceId: string | null }

const ENV_LABEL: Record<Environment, string> = {
  TEST: '테스트',
  STAGING: '스테이징',
  PROD: '운영',
}

const dateFormat = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'Asia/Seoul',
})

function formatCheckedAt(value: string): string {
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : dateFormat.format(d)
}

export function HealthPanel() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getHealth(controller.signal).then(
      (result) => setState({ kind: 'ready', result }),
      (err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof ApiError) {
          setState({ kind: 'error', message: err.message, traceId: err.traceId })
        } else {
          setState({ kind: 'error', message: '알 수 없는 오류가 발생했습니다.', traceId: null })
        }
      },
    )
    return () => controller.abort()
  }, [attempt])

  const retry = useCallback(() => {
    setState({ kind: 'loading' })
    setAttempt((n) => n + 1)
  }, [])

  return (
    <section className="card" aria-labelledby="health-title">
      <h2 id="health-title" className="card-title">
        서버 상태
      </h2>
      {state.kind === 'loading' && (
        <p className="text" aria-live="polite">
          확인 중…
        </p>
      )}
      {state.kind === 'error' && (
        <div className="stack" role="alert">
          <span className="badge badge-error">확인 실패</span>
          <p className="text">{state.message}</p>
          {state.traceId && <p className="text trace">추적 ID: {state.traceId}</p>}
          <button type="button" className="btn" onClick={retry}>
            다시 시도
          </button>
        </div>
      )}
      {state.kind === 'ready' && <HealthDetails result={state.result} onRecheck={retry} />}
    </section>
  )
}

function HealthDetails({ result, onRecheck }: { result: HealthResult; onRecheck: () => void }) {
  const { health } = result
  const ok = health.status === 'OK'
  return (
    <div className="stack">
      <span className={ok ? 'badge badge-ok' : 'badge badge-warn'}>{ok ? '정상' : '일부 장애'}</span>
      {!ok && (
        <p className="text">데이터베이스에 연결하지 못했습니다. 저장 기능을 사용할 수 없습니다.</p>
      )}
      <dl className="rows">
        <div className="row">
          <dt>환경</dt>
          <dd>{ENV_LABEL[health.environment]}</dd>
        </div>
        <div className="row">
          <dt>버전</dt>
          <dd>{health.version}</dd>
        </div>
        <div className="row">
          <dt>데이터베이스</dt>
          <dd>{health.db === 'OK' ? '연결됨' : '연결 실패'}</dd>
        </div>
        <div className="row">
          <dt>확인 시각</dt>
          <dd>{formatCheckedAt(health.checked_at)}</dd>
        </div>
      </dl>
      <button type="button" className="btn" onClick={onRecheck}>
        다시 확인
      </button>
    </div>
  )
}

import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { fetchConnections } from '../../shared/api/auth'
import type { Dashboard } from './api'
import { a03Keys } from './hooks'

type StepState = 'done' | 'todo' | 'unknown'

interface Step {
  key: string
  label: string
  state: StepState
  to: string
  action: string
}

const STATE_TEXT: Record<StepState, string> = { done: '완료', todo: '할 일', unknown: '확인할 수 없음' }
const STATE_BADGE: Record<StepState, string> = { done: 'badge-ok', todo: 'badge-muted', unknown: 'badge-warn' }

/**
 * "처음 설정 순서" on the home page (MODULE_CONTRACTS 11.4): Drive → GitHub → first saved post → first publish.
 * Each step reads its own source; one failing source only marks its step unknown. Hidden once every step is done.
 */
export function SetupChecklist({ dashboard }: { dashboard: Dashboard | undefined }) {
  const conns = useQuery({ queryKey: [...a03Keys.root, 'setup-connections'], queryFn: ({ signal }) => fetchConnections(signal) })
  const connected = (provider: 'GOOGLE_DRIVE' | 'GITHUB'): StepState => {
    if (!conns.data) return conns.isError ? 'unknown' : 'todo'
    return conns.data.items.some((c) => c.provider === provider && c.connected) ? 'done' : 'todo'
  }
  const fromDash = (test: (d: Dashboard) => boolean): StepState => (dashboard ? (test(dashboard) ? 'done' : 'todo') : 'unknown')

  const steps: Step[] = [
    { key: 'drive', label: 'Google Drive 연결', state: connected('GOOGLE_DRIVE'), to: '/settings/connections', action: 'Drive 연결하기' },
    { key: 'github', label: 'GitHub 연결', state: connected('GITHUB'), to: '/settings/connections', action: 'GitHub 연결하기' },
    {
      key: 'post',
      label: '첫 글 저장',
      state: fromDash((d) => d.recent.some((p) => p.revision > 0) || d.published_current > 0),
      to: '/posts/new',
      action: '글 쓰기',
    },
    { key: 'publish', label: '첫 발행', state: fromDash((d) => d.published_current > 0), to: '/publish/github', action: '발행하러 가기' },
  ]

  if (conns.isPending || !dashboard) return null
  if (steps.every((s) => s.state === 'done')) return null
  const next = steps.find((s) => s.state === 'todo')

  return (
    <section className="card a03-setup" aria-labelledby="a03-setup-title">
      <h2 id="a03-setup-title" className="card-title">
        처음 설정 순서
      </h2>
      <ol className="a03-setup-list">
        {steps.map((s, i) => (
          <li key={s.key} className={`a03-setup-step is-${s.state}`} aria-current={s === next ? 'step' : undefined}>
            <span className="a03-setup-num" aria-hidden="true">
              {s.state === 'done' ? '✓' : i + 1}
            </span>
            <span className="a03-setup-label">{s.label}</span>
            <span className={`badge ${STATE_BADGE[s.state]}`}>{STATE_TEXT[s.state]}</span>
            {s === next && (
              <Link className="btn a03-setup-go" to={s.to}>
                {s.action}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}

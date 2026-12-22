import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useConnections } from '../../shared/api/queries'
import { Glyph } from '../../shared/ui/Glyph'
import type { PublishSettings } from './api'

interface Props {
  settings: PublishSettings
  /** What the last step says when it is the current one. */
  last: string
  /** Button at the end of the repository step. */
  repoAction?: ReactNode
}

/** Where the user is: connect GitHub, choose the repository, preview and publish. */
export function Steps({ settings, last, repoAction }: Props) {
  const connections = useConnections()
  const connected = settings.connection_status === 'CONNECTED' || settings.connection_status === 'ERROR'
  const account = connections.data?.items.find((c) => c.provider === 'GITHUB')?.account_label
  const active = settings.active
  const current = !connected ? 1 : active === null ? 2 : 3
  const steps = [
    { name: 'GitHub 연결', done: connected, text: account ? `${account} 계정` : '연결됨', wait: '', end: connected ? null : <Link className="btn btn-link" to="/settings/connections">연결 관리</Link> },
    { name: '저장소 정하기', done: active !== null, text: active ? `${active.owner}/${active.repo}, ${active.branch} 브랜치` : '', wait: 'GitHub를 연결한 다음', end: repoAction },
    { name: '미리보기·발행', done: false, text: '', wait: '저장소를 정한 다음', end: null },
  ]
  return (
    <ol className="a07-steps" aria-label="발행 순서">
      {steps.map((s, i) => {
        const now = current === i + 1
        return (
          <li key={s.name} className={now ? 'is-now' : s.done ? 'is-done' : undefined} aria-current={now ? 'step' : undefined}>
            <span className="a07-step-mark" aria-hidden="true">
              {s.done && !now ? <Glyph name="check" size={16} /> : i + 1}
            </span>
            <span className="a07-step-text">
              <strong>{s.name}</strong>
              <span className="a07-step-sub">
                {s.done && !now && <span className="sr-only">완료, </span>}
                {now ? (i === 2 ? last : '지금 할 단계') : s.done ? s.text : s.wait}
              </span>
            </span>
            {s.end}
          </li>
        )
      })}
    </ol>
  )
}

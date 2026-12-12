import type { ReactNode } from 'react'
import type { PublishSettings } from './api'

interface Step {
  key: string
  title: string
  done: boolean
  /** One-line summary shown when the step is done. */
  summary?: string
  body: ReactNode
  /** Always-collapsed extra (e.g. "change the target") for a done step. */
  extra?: ReactNode
}

/** 3-step guide: only the first incomplete step is expanded with its action; done steps show a status badge. */
export function PublishSteps({
  settings,
  connectionBody,
  repoBody,
  publishBody,
  publishDone,
}: {
  settings: PublishSettings
  connectionBody: ReactNode
  repoBody: ReactNode
  publishBody: ReactNode
  publishDone: boolean
}) {
  const connected = settings.connection_status === 'CONNECTED' || settings.connection_status === 'ERROR'
  const a = settings.active
  const steps: Step[] = [
    { key: 'connect', title: 'GitHub 연결', done: connected, summary: 'GitHub 계정이 연결되어 있습니다.', body: connectionBody },
    { key: 'repo', title: '저장소 정하기', done: a !== null, summary: a ? `${a.owner}/${a.repo} (${a.branch} 브랜치)에 올립니다.` : undefined, body: repoBody, extra: a ? repoBody : undefined },
    { key: 'publish', title: '미리보기·발행', done: publishDone, summary: '이 글이 발행되었습니다.', body: publishBody },
  ]
  const currentIdx = steps.findIndex((s) => !s.done)
  // All done: the last step stays open so its content (preview, status) remains reachable.
  const openIdx = currentIdx === -1 ? steps.length - 1 : currentIdx
  return (
    <ol className="a07-steps" aria-label="GitHub 발행 3단계">
      {steps.map((s, i) => {
        const open = i === openIdx
        return (
          <li key={s.key} className="a07-step" aria-current={open ? 'step' : undefined}>
            <p className="a07-step-head">
              <span>
                {['①', '②', '③'][i]} {s.title}
              </span>
              <span className={`badge ${s.done ? 'badge-ok' : 'badge-muted'}`}>{s.done ? '완료' : open ? '지금 할 단계' : '아직 안 함'}</span>
            </p>
            {s.done && !open && s.summary && <p className="hint a07-wrap">{s.summary}</p>}
            {s.done && !open && s.extra && (
              <details className="a07-details">
                <summary>{s.key === 'repo' ? '발행 대상 바꾸기' : '자세히'}</summary>
                {s.extra}
              </details>
            )}
            {open && <div className="a07-step-body">{s.body}</div>}
          </li>
        )
      })}
    </ol>
  )
}

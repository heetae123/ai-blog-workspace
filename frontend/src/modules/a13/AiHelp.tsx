// What to do so that an AI writes the answers. The page looks by itself how far it is (readyQuery).
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { readyQuery } from '../../shared/ask'
import type { AskAnswer, AskReady } from './api'
import { ASK } from './text'

/** Tells a screen reader what the page has changed by itself. What it began with is read like everything else. */
export function Changed({ to }: { to: string }) {
  const [first, setFirst] = useState<string | null>(to)
  if (first !== null && first !== to) setFirst(null)
  return (
    <p className="sr-only" role="status">
      {first === null ? to : ''}
    </p>
  )
}

/** What to do when the AI cannot write: it is off, or there is none yet. Without a title where that has been said already.
 *  `withPosts`: until then sentences of the posts are quoted. */
export function AiHelp({ ready, titled = true, withPosts = true }: { ready: Pick<AskReady, 'ai' | 'model'>; titled?: boolean; withPosts?: boolean }) {
  if (ready.ai === 'WAKING') return <p className="text hint">{ASK.sleeping}</p>
  if (ready.ai === 'NO_MODEL') return <InstallAi model={ready.model} titled={titled} />
  if (ready.ai !== 'OFF') return null
  return (
    <div className="a13-help">
      {titled && <p className="a13-help-title">{ASK.aiOffTitle}</p>}
      <p className="text">{ASK.aiOff}</p>
      <a className="btn btn-quiet" href={ASK.aiDownloadPage} target="_blank" rel="noreferrer noopener">
        {ASK.aiDownload}
      </a>
      <p className="text">{withPosts ? ASK.aiOffNext : ASK.aiOffNextOff}</p>
    </div>
  )
}

function InstallAi({ model, titled }: { model: string; titled: boolean }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const command = ASK.installCommand(model)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied('yes')
    } catch {
      setCopied('no')
    }
  }
  return (
    <div className="a13-help">
      {titled && <p className="a13-help-title">{ASK.aiMissingTitle}</p>}
      <p className="text">{ASK.aiMissing}</p>
      <p className="a13-command">
        <code>{command}</code>
        <button type="button" className="btn btn-quiet" onClick={() => void copy()}>
          {ASK.copy}
        </button>
        <span role="status">{copied === 'yes' ? ASK.copied : copied === 'no' ? ASK.copyFailed : ''}</span>
      </p>
      <p className="text">{ASK.aiMissingNext}</p>
    </div>
  )
}

/** What helps when the AI did not write the answer because it is off or not there yet, and, once that has helped, what is next. */
export function HowToWake({ trouble, withPosts = true }: { trouble: NonNullable<AskAnswer['trouble']>; withPosts?: boolean }) {
  const lacking = trouble === 'AI_OFF' ? 'OFF' : trouble === 'AI_NO_MODEL' ? 'NO_MODEL' : null
  const ready = useQuery({ ...readyQuery, staleTime: 0, enabled: lacking !== null })
  const [since] = useState(Date.now)
  if (lacking === null) return null
  // What was known before the question may be from a time when the AI was still there.
  const now = ready.data && ready.dataUpdatedAt >= since ? ready.data : undefined
  const ai = now?.ai ?? lacking
  return (
    <>
      <Changed to={ai === 'READY' ? ASK.aiReady : ASK.aiNow[ai]} />
      {ai === 'READY' && <p className="text">{ASK.aiReady}</p>}
      {/* The answer has said what was lacking, not what is lacking now. */}
      {(now || lacking === 'OFF') && <AiHelp ready={now ?? { ai: lacking, model: '' }} titled={ai !== lacking} withPosts={withPosts} />}
    </>
  )
}

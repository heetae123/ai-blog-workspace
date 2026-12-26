import { Fragment, useId, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useRecentPosts } from '../../shared/api/queries'
import { askPath, readyQuery, tidyQuestion, useAskAnew } from '../../shared/ask'
import { AskBox } from '../../shared/ui/AskBox'
import { Glyph } from '../../shared/ui/Glyph'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import type { AskAnswer, AskReady, AskSource } from './api'
import { useAnswer } from './answers'
import { lastWordAt, linesOf, runsOf, saidFrom, withoutNumbers, type Line, type Run } from './parts'
import { ASK } from './text'
import { scenePath } from './scenes'
import './a13.css'

const LONGEST_EXAMPLE = 60 // letters of a title that still reads well inside of a question
/** Letters of a question that the box shows without cutting it off, on wide pages and on narrower ones (measured, a13.css). */
const FITS = [46, 18, 12, 9]

/** Questions about the caller's own posts (A13). The question stands in the address, so back and forward lead through what was asked. */
export default function AskPage() {
  const [params] = useSearchParams()
  const question = tidyQuestion(params.get('q') ?? '')
  return (
    <div className="page a13-page">
      <h1 className="page-title">{ASK.title}</h1>
      <AskBox question={question} emptyText={ASK.empty} />
      {question ? <Answered key={question} question={question} /> : <Before />}
    </div>
  )
}

const searchLink = (
  <Link className="btn btn-quiet" to="/posts">
    {ASK.search}
  </Link>
)

function NoPosts() {
  return (
    <EmptyState
      title={ASK.noPostsTitle}
      action={
        <Link className="btn" to="/posts/new">
          {ASK.write}
        </Link>
      }
    >
      {ASK.noPosts}
    </EmptyState>
  )
}

/* ---------- before a question ---------- */

function Before() {
  const ready = useQuery(readyQuery)
  const recent = useRecentPosts()
  const askAnew = useAskAnew()
  if (ready.isPending) return <LoadingState />
  // Once something is known, a look that failed does not take it away: somebody may be installing the AI by it.
  if (!ready.data) return <ErrorState error={ready.error} onRetry={() => void ready.refetch()} action={searchLink} />
  if (ready.data.posts === 0) return <NoPosts />
  const titles = (recent.data ?? []).map((post) => post.title.trim()).filter((title) => title !== '' && title.length <= LONGEST_EXAMPLE)
  return (
    <div className="a13-before">
      <p className="text a13-lead">{ASK.lead(ready.data.posts)}</p>
      <Changed to={AI_NOW[ready.data.ai]} />
      <AiHelp ready={ready.data} />
      {titles.length > 0 && (
        <section aria-labelledby="a13-examples">
          <h2 id="a13-examples" className="section-title">
            {ASK.examplesTitle}
          </h2>
          <ul className="a13-examples">
            {titles.slice(0, ASK.examples.length).map((title, i) => {
              const question = ASK.examples[i](title)
              return (
                <li key={title}>
                  <Link to={askPath(question)} onClick={() => askAnew(question)}>
                    <Glyph name="ask" size={20} />
                    <span>{question}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      <section aria-labelledby="a13-steps">
        <h2 id="a13-steps" className="section-title">
          {ASK.stepsTitle}
        </h2>
        <ol className="a13-steps">
          {ASK.steps.map((step, i) => (
            <li key={step.title}>
              <span className="a13-num" aria-hidden="true">
                {i + 1}
              </span>
              <h3>{step.title}</h3>
              <p className="text">{step.text}</p>
            </li>
          ))}
        </ol>
        <p className="text hint">{ASK.scope}</p>
        <Link className="btn btn-quiet a13-see" to={scenePath('search', '')} state={{ from: askPath('') }}>
          {ASK.see}
        </Link>
      </section>
    </div>
  )
}

const AI_NOW: Record<AskReady['ai'], string> = { READY: ASK.aiThere, WAKING: ASK.sleeping, OFF: ASK.aiOffTitle, NO_MODEL: ASK.aiMissingTitle, ASLEEP: '' }

/** Tells a screen reader what the page has changed by itself. What it began with is read like everything else. */
function Changed({ to }: { to: string }) {
  const [first, setFirst] = useState<string | null>(to)
  if (first !== null && first !== to) setFirst(null)
  return (
    <p className="sr-only" role="status">
      {first === null ? to : ''}
    </p>
  )
}

/** What to do when the AI cannot write: it is off, or there is none yet. Without a title where that has been said already. */
function AiHelp({ ready, titled = true }: { ready: Pick<AskReady, 'ai' | 'model'>; titled?: boolean }) {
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
      <p className="text">{ASK.aiOffNext}</p>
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

/* ---------- a question and its answer ---------- */

function Answered({ question }: { question: string }) {
  const { answer, error, again } = useAnswer(question)
  // Which source was pressed, and of which answer: when the question is asked again, the numbers mean something else.
  const [picked, setPicked] = useState<{ n: number; of: string | undefined } | null>(null)
  const listId = useId()
  const sourceId = (n: number) => `${listId}-${n}`
  const show = (n: number) => {
    setPicked({ n, of: answer?.id })
    const card = document.getElementById(sourceId(n))
    card?.focus({ preventScroll: true })
    card?.scrollIntoView?.({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  if (error) {
    const ways = (
      <>
        <button type="button" className="btn" onClick={again}>
          {ASK.again}
        </button>
        {searchLink}
      </>
    )
    return <ErrorState error={error} action={ways} />
  }
  const letters = [...question].length
  const fits = FITS.find((most) => letters > most)
  const done = answer?.state === 'DONE'
  const waits = answer ? ASK.waits[answer.state] : ASK.asking
  const sources = answer?.sources ?? []
  const beside = !done || answer.result === 'ANSWERED' || sources.some((source) => source.cited)
  return (
    <>
      <p className="sr-only" role="status">
        {done ? spoken(answer) : waits}
      </p>
      <div className={`a13-result${beside ? '' : ' is-single'}`}>
        <section className="a13-answer" aria-label={ASK.answerTitle} aria-busy={!done}>
          {fits && <p className={`a13-question is-over-${fits}`}>{question}</p>}
          {!done && answer?.state !== 'WRITING' && (
            <p className="a13-wait" aria-hidden="true">
              <span className="a13-pulse" />
              {waits}
            </p>
          )}
          {answer?.state === 'WRITING' && <Written title={ASK.answerTitle} runs={runsOf(answer.text)} growing />}
          {done && <Finished answer={answer} onSource={show} again={again} />}
        </section>
        {answer && sources.length > 0 && <Sources answer={answer} picked={picked?.of === answer.id ? picked?.n : undefined} idOf={sourceId} />}
      </div>
    </>
  )
}

/** What a screen reader says at the end; never while the answer still grows. */
function spoken({ result, text, unsupported_numbers }: AskAnswer): string {
  if (result === 'NOT_IN_POSTS') return ASK.notFoundTitle
  if (result === 'QUOTED') return ASK.finishedQuoting(text)
  return [ASK.finished(withoutNumbers(text)), ...(unsupported_numbers.length > 0 ? [ASK.numbers(unsupported_numbers)] : [])].join(' ')
}

function Finished({ answer, onSource, again }: { answer: AskAnswer; onSource: (n: number) => void; again: () => void }) {
  const { result, trouble, sources, question, text, missing_words, unsupported_numbers } = answer
  const nothing = result === 'NOT_IN_POSTS'
  // Nothing was found because nothing is there: that is something else.
  const ready = useQuery({ ...readyQuery, enabled: nothing && sources.length === 0 })
  if (nothing && sources.length === 0 && ready.data?.posts === 0) return <NoPosts />
  return (
    <>
      {nothing ? (
        <>
          <h2 className="a13-answer-title is-main">{ASK.notFoundTitle}</h2>
          {missing_words.length > 0 && <p className="text">{ASK.missing(missing_words)}</p>}
          <p className="text">{trouble ? ASK.nothingToQuote[trouble] : ASK.notFound}</p>
        </>
      ) : (
        <>
          {result === 'QUOTED' ? (
            <Written title={ASK.quoteTitle} runs={[{ text, sources: [] }]} />
          ) : (
            <Written title={ASK.answerTitle} runs={runsOf(text)} onSource={onSource} />
          )}
          {trouble && <p className="text">{ASK.troubles[trouble]}</p>}
        </>
      )}
      {unsupported_numbers.length > 0 && (
        <p className="text a13-warn">
          <Glyph name="warn" size={20} />
          <span>{ASK.numbers(unsupported_numbers)}</span>
        </p>
      )}
      {result === 'ANSWERED' && <p className="hint">{ASK.care}</p>}
      {trouble && <HowToWake trouble={trouble} />}
      <div className="actions a13-actions">
        {trouble && (
          <button type="button" className="btn" onClick={again}>
            {ASK.again}
          </button>
        )}
        {nothing && searchLink}
        <Link className="btn btn-quiet" to={scenePath('search', question)} state={{ from: askPath(question) }}>
          {ASK.how}
        </Link>
      </div>
    </>
  )
}

/** What helps when the AI did not write the answer because it is off or not there yet, and, once that has helped, what is next. */
function HowToWake({ trouble }: { trouble: NonNullable<AskAnswer['trouble']> }) {
  const lacking = trouble === 'AI_OFF' ? 'OFF' : trouble === 'AI_NO_MODEL' ? 'NO_MODEL' : null
  const ready = useQuery({ ...readyQuery, staleTime: 0, enabled: lacking !== null })
  const [since] = useState(Date.now)
  if (lacking === null) return null
  // What was known before the question may be from a time when the AI was still there.
  const now = ready.data && ready.dataUpdatedAt >= since ? ready.data : undefined
  const ai = now?.ai ?? lacking
  return (
    <>
      <Changed to={ai === 'READY' ? ASK.aiReady : AI_NOW[ai]} />
      {ai === 'READY' && <p className="text">{ASK.aiReady}</p>}
      {/* The answer has said what was lacking, not what is lacking now. */}
      {(now || lacking === 'OFF') && <AiHelp ready={now ?? { ai: lacking, model: '' }} titled={ai !== lacking} />}
    </>
  )
}

function Written({ title, runs, growing = false, onSource }: { title: string; runs: readonly Run[]; growing?: boolean; onSource?: (n: number) => void }) {
  const number = (n: number, i: number) =>
    onSource ? (
      <button key={i} type="button" className="a13-ref-button" aria-label={ASK.goSource(n)} onClick={() => onSource(n)}>
        <span className="a13-ref">{n}</span>
      </button>
    ) : (
      <span key={i} className="a13-ref">
        {n}
      </span>
    )
  return (
    <>
      <h2 className="a13-answer-title">{title}</h2>
      <p className={`a13-text${growing ? ' is-growing' : ''}`}>
        {runs.map((run, i) => {
          const last = lastWordAt(run)
          return (
            <Fragment key={i}>
              <span>{run.text.slice(0, last)}</span>
              {run.sources.length > 0 && (
                <span className="a13-tied">
                  {run.text.slice(last)}
                  {run.sources.map(number)}
                </span>
              )}
            </Fragment>
          )
        })}
      </p>
    </>
  )
}

/* ---------- the posts it comes from ---------- */

function Sources({ answer, picked, idOf }: { answer: AskAnswer; picked: number | undefined; idOf: (n: number) => string }) {
  const { sources, result, text } = answer
  const done = answer.state === 'DONE'
  const cited = sources.filter((source) => source.cited)
  // The AI may forget to say which of them it used: then everything it has read is shown.
  const unnamed = result === 'ANSWERED' && cited.length === 0
  const shown = unnamed ? sources : cited
  const others = unnamed ? [] : sources.filter((source) => !source.cited)
  const said = ({ n, cited }: AskSource) => (result === 'ANSWERED' ? saidFrom(text, n) : cited ? [text] : [])
  const lines = new Map(sources.map((source) => [source.n, linesOf(source, said(source))]))
  const marked = shown.some(({ n }) => lines.get(n)?.some((line) => line.sentences.some((sentence) => sentence.alike)))
  const order = [...shown, ...others]
  const isMore = (source: AskSource) => order.findIndex(({ post_id }) => post_id === source.post_id) < order.indexOf(source)
  const cards = (list: readonly AskSource[]) => (
    <ol className="a13-sources">
      {list.map((source) => (
        <Source key={source.n} source={source} more={isMore(source)} lines={lines.get(source.n) ?? []} id={idOf(source.n)} picked={picked === source.n} />
      ))}
    </ol>
  )
  let content: ReactNode
  if (!done) {
    content = (
      <ol className="a13-found">
        {sources.map(({ n, post_id, title, section }) => (
          <li key={n}>
            <Link to={`/posts/${post_id}`}>
              {title}
              {section && <span className="hint"> › {section}</span>}
            </Link>
          </li>
        ))}
      </ol>
    )
  } else {
    content = (
      <>
        {shown.length > 0 && cards(shown)}
        {others.length > 0 && (
          <details className="a13-others">
            <summary>{shown.length > 0 ? ASK.others(others.length) : ASK.closest(others.length)}</summary>
            {cards(others)}
          </details>
        )}
      </>
    )
  }
  const title = !done ? ASK.foundTitle : unnamed ? ASK.readTitle : cited.length > 0 ? ASK.sourcesTitle : null
  return (
    <section className="a13-from" aria-label={title ?? ASK.closest(others.length)}>
      {title && <h2 className="section-title">{title}</h2>}
      {marked && <p className="hint a13-marked">{ASK.marked}</p>}
      {content}
    </section>
  )
}

/** `more`: another part of the same post stands above. */
function Source({ source, more, lines, id, picked }: { source: AskSource; more: boolean; lines: Line[]; id: string; picked: boolean }) {
  const { n, post_id, title, section } = source
  const where = [more && ASK.samePost, section].filter(Boolean).join(' › ')
  return (
    <li id={id} className={`a13-source${picked ? ' is-picked' : ''}`} tabIndex={-1}>
      <span className="a13-num" aria-hidden="true">
        {n}
      </span>
      <div className="a13-source-text">
        <h3>
          <span className="sr-only">{ASK.source(n)}</span> {title}
        </h3>
        {where && <p className="hint">{where}</p>}
        <div className="a13-piece">
          {lines.map(({ heading, sentences }, i) => (
            <p key={i} className={heading ? 'is-heading' : undefined}>
              {sentences.map(({ text, alike }, j) => (
                <Fragment key={j}>
                  {j > 0 && ' '}
                  {alike ? <mark>{text}</mark> : text}
                </Fragment>
              ))}
            </p>
          ))}
        </div>
        <Link className="btn btn-link" to={`/posts/${post_id}`} aria-label={ASK.openPostNamed(title)}>
          {ASK.openPost}
        </Link>
      </div>
    </li>
  )
}

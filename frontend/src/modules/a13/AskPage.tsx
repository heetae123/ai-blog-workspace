import { Fragment, useId, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useRecentPosts } from '../../shared/api/queries'
import { askPath, readyQuery, tidyQuestion } from '../../shared/ask'
import { AskBox } from '../../shared/ui/AskBox'
import { Glyph } from '../../shared/ui/Glyph'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import type { AskAnswer, AskReady, AskSource } from './api'
import { useAnswer } from './answers'
import { linesOf, partsOf, withoutNumbers, type Sentence } from './parts'
import { ASK } from './text'
import { scenePath } from './scenes'
import './a13.css'

const LONGEST_EXAMPLE = 60 // letters of a title that still reads well inside of a question
/** Letters of a question that the box shows without cutting it off, on a phone and on a PC. */
const FITS = { phone: 12, pc: 50 }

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
  if (ready.isPending) return <LoadingState />
  if (ready.isError) return <ErrorState error={ready.error} onRetry={() => void ready.refetch()} action={searchLink} />
  if (ready.data.posts === 0) return <NoPosts />
  const titles = (recent.data ?? []).map((post) => post.title.trim()).filter((title) => title !== '' && title.length <= LONGEST_EXAMPLE)
  return (
    <div className="a13-before">
      <p className="text a13-lead">{ASK.lead(ready.data.posts)}</p>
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
                  <Link to={askPath(question)}>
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
        <Link className="btn btn-quiet a13-see" to={scenePath('search', '')}>
          {ASK.see}
        </Link>
      </section>
    </div>
  )
}

/** What to do when the AI cannot write: it is off, or there is none yet. */
function AiHelp({ ready }: { ready: AskReady }) {
  if (ready.ai === 'WAKING') return <p className="text hint">{ASK.sleeping}</p>
  if (ready.ai === 'NO_MODEL') return <InstallAi model={ready.model} />
  if (ready.ai !== 'OFF') return null
  return (
    <div className="a13-help">
      <p className="a13-help-title">{ASK.aiOffTitle}</p>
      <p className="text">{ASK.aiOff}</p>
    </div>
  )
}

function InstallAi({ model }: { model: string }) {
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
      <p className="a13-help-title">{ASK.aiMissingTitle}</p>
      <p className="text">{ASK.aiMissing}</p>
      <p className="a13-command">
        <code>{command}</code>
        <button type="button" className="btn btn-quiet" onClick={() => void copy()}>
          {ASK.copy}
        </button>
        <span role="status">{copied === 'yes' ? ASK.copied : copied === 'no' ? ASK.copyFailed : ''}</span>
      </p>
    </div>
  )
}

/* ---------- a question and its answer ---------- */

function Answered({ question }: { question: string }) {
  const { answer, error, again } = useAnswer(question)
  const [picked, setPicked] = useState<number | null>(null)
  const listId = useId()
  const sourceId = (n: number) => `${listId}-${n}`
  const show = (n: number) => {
    setPicked(n)
    const card = document.getElementById(sourceId(n))
    card?.focus({ preventScroll: true })
    card?.scrollIntoView?.({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  if (error) return <ErrorState error={error} onRetry={again} action={searchLink} />
  const letters = [...question].length
  const done = answer?.state === 'DONE'
  const waits = answer ? ASK.waits[answer.state] : ASK.asking
  const sources = answer?.sources ?? []
  return (
    <>
      <p className="sr-only" role="status">
        {done ? spoken(answer) : waits}
      </p>
      <div className={`a13-result${done && !sources.some((source) => source.cited) ? ' is-single' : ''}`}>
        <section className="a13-answer" aria-label={ASK.answerTitle} aria-busy={!done}>
          {letters > FITS.phone && <p className={`a13-question${letters > FITS.pc ? ' is-long' : ''}`}>{question}</p>}
          {!done && answer?.state !== 'WRITING' && (
            <p className="a13-wait" aria-hidden="true">
              <span className="a13-pulse" />
              {waits}
            </p>
          )}
          {answer?.state === 'WRITING' && <Written title={ASK.answerTitle} text={answer.text} growing />}
          {done && <Finished answer={answer} onSource={show} again={again} />}
        </section>
        {sources.length > 0 && <Sources answer={answer} done={done} picked={picked} idOf={sourceId} />}
      </div>
    </>
  )
}

/** What a screen reader says at the end; never while the answer still grows. */
function spoken({ result, text }: AskAnswer): string {
  return result === 'NOT_IN_POSTS' ? ASK.notFoundTitle : ASK.finished(withoutNumbers(text))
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
          <Written title={result === 'QUOTED' ? ASK.quoteTitle : ASK.answerTitle} text={text} onSource={onSource} />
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
        <Link className="btn btn-quiet" to={scenePath('search', question)}>
          {ASK.how}
        </Link>
      </div>
    </>
  )
}

/** What helps when the AI did not write the answer because it is off, or because there is none yet. */
function HowToWake({ trouble }: { trouble: NonNullable<AskAnswer['trouble']> }) {
  const ready = useQuery({ ...readyQuery, enabled: trouble === 'AI_NO_MODEL' })
  if (trouble === 'AI_OFF') return <p className="text hint">{ASK.aiOff}</p>
  return trouble === 'AI_NO_MODEL' && ready.data ? <InstallAi model={ready.data.model} /> : null
}

function Written({ title, text, growing = false, onSource }: { title: string; text: string; growing?: boolean; onSource?: (n: number) => void }) {
  return (
    <>
      <h2 className="a13-answer-title">{title}</h2>
      <p className={`a13-text${growing ? ' is-growing' : ''}`}>
        {partsOf(text).map((part, i) =>
          'text' in part ? (
            <span key={i}>{part.text}</span>
          ) : onSource ? (
            <button key={i} type="button" className="a13-ref-button" aria-label={ASK.goSource(part.source)} onClick={() => onSource(part.source)}>
              <span className="a13-ref">{part.source}</span>
            </button>
          ) : (
            <span key={i} className="a13-ref">
              {part.source}
            </span>
          ),
        )}
      </p>
    </>
  )
}

/* ---------- the posts it comes from ---------- */

function Sources({ answer, done, picked, idOf }: { answer: AskAnswer | undefined; done: boolean; picked: number | null; idOf: (n: number) => string }) {
  const sources = answer?.sources ?? []
  const cited = done ? sources.filter((source) => source.cited) : []
  const others = done ? sources.filter((source) => !source.cited) : []
  // A quoted sentence has no number after it: it is the text of the one source that is named.
  const said = answer?.result === 'QUOTED' ? `${answer.text}[${cited[0]?.n}]` : (answer?.text ?? '')
  const lines = new Map(sources.map((source) => [source.n, linesOf(source, said)]))
  const marked = cited.some(({ n }) => lines.get(n)?.some((line) => line.some((sentence) => sentence.alike)))
  const cards = (list: readonly AskSource[]) => (
    <ol className="a13-sources">
      {list.map((source) => (
        <Source key={source.n} source={source} lines={lines.get(source.n) ?? []} id={idOf(source.n)} picked={picked === source.n} />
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
        {cited.length > 0 && cards(cited)}
        {others.length > 0 && (
          <details className="a13-others">
            <summary>{cited.length > 0 ? ASK.others(others.length) : ASK.closest(others.length)}</summary>
            {cards(others)}
          </details>
        )}
      </>
    )
  }
  const title = done ? (cited.length > 0 ? ASK.sourcesTitle : null) : ASK.foundTitle
  return (
    <section className="a13-from" aria-label={title ?? ASK.closest(others.length)}>
      {title && <h2 className="section-title">{title}</h2>}
      {marked && <p className="hint a13-marked">{ASK.marked}</p>}
      {content}
    </section>
  )
}

function Source({ source, lines, id, picked }: { source: AskSource; lines: Sentence[][]; id: string; picked: boolean }) {
  const { n, post_id, title, section } = source
  return (
    <li id={id} className={`a13-source${picked ? ' is-picked' : ''}`} tabIndex={-1}>
      <span className="a13-num" aria-label={ASK.source(n)}>
        {n}
      </span>
      <div className="a13-source-text">
        <h3>{title}</h3>
        {section && <p className="hint">{section}</p>}
        <div className="a13-piece">
          {lines.map((line, i) => (
            <p key={i}>
              {line.map(({ text, alike }, j) => (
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

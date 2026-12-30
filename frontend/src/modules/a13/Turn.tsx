// One question of a conversation, its answer, and the posts the answer comes from.
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../shared/api/messages'
import { readyQuery } from '../../shared/ask'
import { Glyph } from '../../shared/ui/Glyph'
import { HowToWake } from './AiHelp'
import { isGone, type AskAnswer, type AskSource, type AskTurn } from './api'
import { answerQuery } from './answers'
import { lastWordAt, linesOf, runsOf, saidFrom, type Run } from './parts'
import { howPath } from './paths'
import { ASK } from './text'

interface Props {
  turn: AskTurn
  /** What helps the AI now is said below the last answer only. */
  last: boolean
  /** Asks the same question again; the new answer takes the place of this one. Undefined while another one is being sent. */
  again: (() => void) | undefined
}

export function Turn({ turn, last, again }: Props) {
  const live = useQuery({ ...answerQuery(turn.id), enabled: turn.answer === null && !turn.forgotten })
  const answer = turn.forgotten ? undefined : (turn.answer ?? live.data)
  const done = answer?.state === 'DONE'
  const failed = !done && live.isError
  const againButton = (
    <button type="button" className="btn btn-quiet" aria-disabled={again ? undefined : true} onClick={again}>
      <Glyph name="sync" />
      {ASK.again}
    </button>
  )
  let content: ReactNode
  if (turn.forgotten || failed) {
    content = (
      <>
        <p className="text">{turn.forgotten ? ASK.forgotten : isGone(live.error) ? ASK.lost : errorMessage(live.error)}</p>
        <div className="actions">{againButton}</div>
      </>
    )
  } else if (done) {
    content = <Finished key={answer.id} answer={answer} last={last} againButton={againButton} />
  } else if (answer?.state === 'WRITING') {
    content = (
      <>
        {!turn.rag && <Without />}
        <Written runs={turn.rag ? runsOf(answer.text) : [{ text: answer.text, sources: [] }]} growing />
      </>
    )
  } else {
    content = <Waiting text={answer ? ASK.waits[answer.state] : turn.rag ? ASK.asking : ASK.askingOff} />
  }
  return (
    <Said id={turn.id} question={turn.question} understood={failed ? null : answer?.understood_as} busy={!done && !failed && !turn.forgotten}>
      {content}
    </Said>
  )
}

/** A question on the right side and what belongs to it below, on the left one. */
export function Said({ id, question, understood, busy = false, children }: { id?: string; question: string; understood?: string | null; busy?: boolean; children: ReactNode }) {
  return (
    <article className="a13-turn" data-turn={id} tabIndex={-1}>
      <div className="a13-said">
        <h2 className="a13-question">
          <span className="sr-only">{ASK.mine} </span>
          {question}
        </h2>
        {understood && <p className="hint">{ASK.understood(understood)}</p>}
      </div>
      <div className="a13-answer" role="group" aria-label={ASK.answerTitle} aria-busy={busy}>
        {children}
      </div>
    </article>
  )
}

/** It is read out by the page (AskPage). */
export function Waiting({ text }: { text: string }) {
  return (
    <p className="a13-wait" aria-hidden="true">
      <span className="a13-pulse" />
      {text}
    </p>
  )
}

/** Said above the answer, before it is read: nothing of it comes from the posts. */
function Without() {
  return (
    <div className="a13-by">
      <span className="a13-tag a13-tag--without">{ASK.without}</span>
      <span className="hint">{ASK.withoutText}</span>
    </div>
  )
}

function Finished(props: { answer: AskAnswer; last: boolean; againButton: ReactNode }) {
  return props.answer.result === 'WITHOUT_POSTS' ? <FromTheAi {...props} /> : <FromPosts {...props} />
}

/** What the AI knows by itself (B02 10.4). Without the AI there is nothing to say. */
function FromTheAi({ answer: { text, trouble }, last, againButton }: { answer: AskAnswer; last: boolean; againButton: ReactNode }) {
  return (
    <>
      {text ? (
        <>
          <Without />
          <Written runs={[{ text, sources: [] }]} />
        </>
      ) : (
        <p className="a13-text">{ASK.withoutNothing}</p>
      )}
      {trouble && (
        <>
          <p className="text">{ASK.withoutTroubles[trouble]}</p>
          {last && <HowToWake trouble={trouble} withPosts={false} />}
          <div className="actions a13-actions">{againButton}</div>
        </>
      )}
    </>
  )
}

function FromPosts({ answer, last, againButton }: { answer: AskAnswer; last: boolean; againButton: ReactNode }) {
  const { id, result, trouble, sources, question, understood_as, text, missing_words, unsupported_numbers, rag, looked_at } = answer
  const nothing = result === 'NOT_IN_POSTS'
  // Which source is open. Pressed in the text, it is also gone to; every press counts.
  const [open, setOpen] = useState<{ n: number; goTo: boolean } | null>(null)
  // Nothing was found because nothing is there: that is something else.
  const ready = useQuery({ ...readyQuery, enabled: last && nothing && sources.length === 0 })
  if (nothing && sources.length === 0 && ready.data?.posts === 0) {
    return (
      <>
        <p className="a13-text">{ASK.noPostsTitle}</p>
        <p className="text">{ASK.noPosts}</p>
        <div className="actions">
          <Link className="btn" to="/posts/new">
            {ASK.write}
          </Link>
        </div>
      </>
    )
  }
  return (
    <>
      <div className="a13-by">
        <span className="a13-tag">{nothing ? ASK.looked : ASK.found}</span>
        {rag && <span className="hint">{rag.name}</span>}
      </div>
      {nothing ? (
        <>
          <p className="a13-text">{ASK.notFoundTitle}</p>
          {missing_words.length > 0 && <p className="text">{ASK.missing(missing_words)}</p>}
          <p className="text">{trouble ? ASK.nothingToQuote[trouble] : ASK.notFound}</p>
        </>
      ) : (
        <>
          {result === 'QUOTED' && <p className="a13-answer-title">{ASK.quoteTitle}</p>}
          <Written runs={result === 'QUOTED' ? [{ text, sources: [] }] : runsOf(text)} onSource={(n) => setOpen({ n, goTo: true })} />
          {trouble && <p className="text">{ASK.troubles[trouble]}</p>}
        </>
      )}
      {unsupported_numbers.length > 0 && (
        <p className="text a13-warn">
          <Glyph name="warn" size={20} />
          <span>{ASK.numbers(unsupported_numbers)}</span>
        </p>
      )}
      {sources.length > 0 && <Sources answer={answer} open={open} onOpen={setOpen} />}
      {last && trouble && <HowToWake trouble={trouble} />}
      {last && looked_at && (
        <p className="a13-trail">
          <b>{ASK.trailTitle}</b>
          {ASK.trail(looked_at, sources.length).map((step) => (
            <span key={step}>{step}</span>
          ))}
        </p>
      )}
      <div className="actions a13-actions">
        {trouble && againButton}
        {nothing && (
          <Link className="btn btn-quiet" to="/posts">
            <Glyph name="search" />
            {ASK.search}
          </Link>
        )}
        <Link className="btn btn-link" to={howPath(understood_as ?? question, id)}>
          {ASK.how}
        </Link>
      </div>
    </>
  )
}

function Written({ runs, growing = false, onSource }: { runs: readonly Run[]; growing?: boolean; onSource?: (n: number) => void }) {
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
  )
}

/* ---------- the posts it comes from ---------- */

type Open = { n: number; goTo: boolean } | null

/** The names of the posts. Whoever presses one reads the part of it that the AI has read. */
function Sources({ answer, open, onOpen }: { answer: AskAnswer; open: Open; onOpen: (open: Open) => void }) {
  const { sources, result, text } = answer
  const card = useRef<HTMLDivElement>(null)
  const cardId = useId()
  const [all, setAll] = useState(false)
  const cited = sources.filter((source) => source.cited)
  // The AI may forget to say which of them it used: then everything it has read is named.
  const unnamed = result === 'ANSWERED' && cited.length === 0
  const first = unnamed ? sources : cited
  const others = unnamed ? [] : sources.filter((source) => !source.cited)
  const shown = all ? [...first, ...others] : first
  const chosen = sources.find((source) => source.n === open?.n)

  useEffect(() => {
    if (!open?.goTo || !card.current) return
    card.current.focus({ preventScroll: true })
    card.current.scrollIntoView?.({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [open])

  return (
    <div className="a13-from">
      {shown.length > 0 && <p className="a13-answer-title">{unnamed ? ASK.readTitle : cited.length > 0 ? ASK.sourcesTitle : ASK.closestTitle}</p>}
      <ul className="a13-chips">
        {shown.map(({ n, title, section }) => {
          const isOpen = chosen?.n === n
          return (
            <li key={n}>
              <button type="button" className="a13-chip" aria-expanded={isOpen} aria-controls={isOpen ? cardId : undefined} aria-label={ASK.source(n, section ? `${title} › ${section}` : title)} onClick={() => onOpen(isOpen ? null : { n, goTo: false })}>
                <span className="a13-ref">{n}</span>
                <span className="a13-chip-title">
                  {title}
                  {section && <span className="a13-chip-section"> › {section}</span>}
                </span>
                <Glyph name="chevron-down" />
              </button>
            </li>
          )
        })}
        {others.length > 0 && !all && (
          <li>
            <button type="button" className="btn btn-link" onClick={() => setAll(true)}>
              {first.length > 0 ? ASK.others(others.length) : ASK.closest(others.length)}
            </button>
          </li>
        )}
      </ul>
      {chosen && (
        <div ref={card} id={cardId} className="a13-source" role="group" aria-label={ASK.source(chosen.n, chosen.title)} tabIndex={-1}>
          <Source source={chosen} said={result === 'ANSWERED' ? saidFrom(text, chosen.n) : chosen.cited ? [text] : []} />
        </div>
      )}
    </div>
  )
}

function Source({ source, said }: { source: AskSource; said: readonly string[] }) {
  const { post_id, title, section } = source
  const lines = linesOf(source, said)
  return (
    <>
      <h3>{title}</h3>
      {section && <p className="hint">{section}</p>}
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
      {lines.some((line) => line.sentences.some((sentence) => sentence.alike)) && <p className="hint">{ASK.marked}</p>}
      <Link className="btn btn-link" to={`/posts/${post_id}`} aria-label={ASK.openPostNamed(title)}>
        {ASK.openPost}
      </Link>
    </>
  )
}

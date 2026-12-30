import { Fragment, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../shared/api/messages'
import { useRecentPosts } from '../../shared/api/queries'
import { askPath, readyQuery, tidyQuestion, useAskAnew } from '../../shared/ask'
import { Glyph } from '../../shared/ui/Glyph'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { AiHelp, Changed } from './AiHelp'
import { isGone, type AskAnswer, type AskTurn } from './api'
import { answerQuery, askedQuery, talkQuery, turnsOf, useAskOn } from './answers'
import { Composer } from './Composer'
import { withoutNumbers } from './parts'
import { howPath, idFrom, talkPath } from './paths'
import { RagBar } from './RagBar'
import { chosenOf, ragsQuery, type AskRag } from './rags'
import { Talks } from './Talks'
import { ASK } from './text'
import { Said, Turn, Waiting } from './Turn'
import './a13.css'

const LONGEST_EXAMPLE = 60 // letters of a title that still reads well inside of a question
const NEAR_THE_END = 160
const LOOK_AGAIN_MS = 5_000

/**
 * Questions about the caller's own posts (A13), as a conversation. /ask begins a new one, /ask?q= begins it with this
 * question at once (the ways there from other pages), and /ask?c= is one that is kept.
 */
export default function AskPage() {
  const [params] = useSearchParams()
  const talk = idFrom(params.get('c'))
  const question = talk ? '' : tidyQuestion(params.get('q') ?? '')
  return (
    <div className={`page a13-page${talk || question ? ' is-chat' : ''}`}>
      {talk || question ? <Chat talk={talk} first={question} /> : <Start />}
      <Talks current={talk} />
    </div>
  )
}

const searchLink = (
  <Link className="btn btn-quiet" to="/posts">
    {ASK.search}
  </Link>
)

/* ---------- before a question ---------- */

function Start() {
  const navigate = useNavigate()
  const askAnew = useAskAnew()
  const withPosts = useWithPosts()
  // Without the posts it does not matter how many there are: only whether the AI is there.
  const ready = useQuery(withPosts ? readyQuery : { ...readyQuery, refetchInterval: ({ state }) => (state.data && state.data.ai !== 'READY' ? LOOK_AGAIN_MS : false) })
  const wantsList = useLocation().state === TO_THE_LIST
  useEffect(() => {
    if (wantsList) document.getElementById('talks')?.scrollIntoView?.()
  }, [wantsList])
  const none = withPosts && ready.data?.posts === 0
  return (
    <div className="a13-main a13-start">
      <div className="a13-chatbar">
        <RagBar />
      </div>
      <div className="a13-hello">
        <p className="a13-name">{ASK.title}</p>
        <h1>{ASK.hello}</h1>
        {!withPosts ? <p className="text a13-lead">{ASK.leadOff}</p> : ready.data && !none && <p className="text a13-lead">{ASK.lead(ready.data.posts)}</p>}
      </div>
      {none ? (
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
      ) : (
        <>
          <Composer
            withPosts={withPosts}
            on={false}
            busy={false}
            place=""
            onSend={(question) => {
              askAnew(question)
              void navigate(askPath(question))
            }}
          />
          {/* Once something is known, a look that failed does not take it away: somebody may be installing the AI by it. */}
          {ready.isPending ? (
            <LoadingState />
          ) : ready.data ? (
            <>
              <Changed to={ASK.aiNow[ready.data.ai]} />
              <AiHelp ready={ready.data} withPosts={withPosts} />
              {withPosts && (
                <>
                  <Examples />
                  <HowItWorks />
                </>
              )}
            </>
          ) : (
            <ErrorState error={ready.error} onRetry={() => void ready.refetch()} action={searchLink} />
          )}
        </>
      )}
    </div>
  )
}

/** Whether answers come from the posts now. Until it is known, as for whoever has never changed it. */
function useWithPosts(): boolean {
  return useQuery(ragsQuery).data?.with_posts ?? true
}

function Examples() {
  const recent = useRecentPosts()
  const askAnew = useAskAnew()
  const titles = (recent.data ?? []).map((post) => post.title.trim()).filter((title) => title !== '' && title.length <= LONGEST_EXAMPLE)
  if (titles.length === 0) return null
  return (
    <section aria-labelledby="a13-examples">
      <h2 id="a13-examples" className="a13-answer-title">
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
  )
}

function HowItWorks() {
  return (
    <details className="a13-works">
      <summary>{ASK.stepsTitle}</summary>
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
      <Link className="btn btn-quiet" to={howPath()}>
        {ASK.see}
      </Link>
    </details>
  )
}

/* ---------- a conversation ---------- */

/** On narrow pages the list of the conversations stands on the first page, below the box. */
const TO_THE_LIST = 'talks'

/** `first`: the question that begins one, until it is known which one that is. */
function Chat({ talk, first }: { talk: string | undefined; first: string }) {
  const navigate = useNavigate()
  const askAnew = useAskAnew()
  const rags = useQuery(ragsQuery)
  const withPosts = rags.data?.with_posts ?? true
  const asking = withPosts ? ASK.asking : ASK.askingOff
  const begun = useQuery({ ...askedQuery(first), enabled: first !== '' })
  const kept = useInfiniteQuery({ ...talkQuery(talk ?? ''), enabled: talk !== undefined })
  const { mutate, sent } = useAskOn(talk)
  const turns = talk ? turnsOf(kept.data) : []
  const last = turns.at(-1)
  // What is read out: the answer that was asked for last.
  const newest = turns.find((turn) => turn.id === sent?.answer) ?? last
  const isLive = newest !== undefined && newest.answer === null && !newest.forgotten
  const live = useQuery({ ...answerQuery(newest?.id ?? ''), enabled: isLive })

  // What was sent here and has not been taken yet, or could not be.
  const waiting = sent && sent.status !== 'success' ? sent : undefined
  const pending = first || (waiting?.what.question ?? '')
  const error = first ? begun.error : waiting?.error
  const busy = pending !== '' && !error
  // A question that is asked once more stays where it is.
  const place = waiting && turns.find((turn) => turn.id === waiting.what.insteadOf && turn.question === pending)?.id

  const send = (question: string, insteadOf?: string) => {
    if (talk) return mutate({ question, talk, insteadOf })
    askAnew(question)
    void navigate(askPath(question), { replace: true })
  }
  const retry = () => {
    if (waiting) mutate(waiting.what)
    else askAnew(first)
  }

  // The page stays as it is while its address changes: something may have been typed already.
  const begunTalk = first ? begun.data?.talk : undefined
  useEffect(() => {
    if (begunTalk) void navigate(talkPath(begunTalk), { replace: true })
  }, [begunTalk, navigate])
  useTheEnd({ talk, turns, pending: place ? '' : pending, growth: `${live.data?.state} ${live.data?.text.length}` })

  const waits = live.data ? ASK.waits[live.data.state] : asking
  const said = busy ? asking : !isLive ? '' : live.isError ? (isGone(live.error) ? ASK.lost : errorMessage(live.error)) : live.data?.state === 'DONE' ? spoken(live.data) : waits
  let content: ReactNode
  // Deleted in another window: found out when it is opened, or when something is asked in it.
  if (talk && ((!kept.data && isGone(kept.error)) || (waiting && isGone(error)))) {
    content = (
      <EmptyState
        title={ASK.talkGone}
        action={
          <Link className="btn" to={askPath('')}>
            {ASK.newTalk}
          </Link>
        }
      />
    )
  } else if (talk && !kept.data) {
    content = kept.isError ? <ErrorState error={kept.error} onRetry={() => void kept.refetch()} /> : <LoadingState />
  }
  const problem = error && (
    <ErrorState
      error={error}
      action={
        <>
          <button type="button" className="btn" onClick={retry}>
            {ASK.again}
          </button>
          {searchLink}
        </>
      }
    />
  )
  const sending = pending && (
    <Said key="sending" question={pending} busy={busy}>
      {problem || <Waiting text={asking} />}
    </Said>
  )
  return (
    <div className="a13-main">
      <div className="a13-chatbar">
        <Link className="a13-back" to={askPath('')} state={TO_THE_LIST}>
          <Glyph name="chevron-left" size={20} />
          {ASK.talks}
        </Link>
        <h1 className="a13-bar-title">{ASK.title}</h1>
        <Link className="btn btn-quiet a13-new" to={askPath('')}>
          <Glyph name="plus" />
          {ASK.newTalk}
        </Link>
        <RagBar />
      </div>
      <p className="sr-only" role="status">
        {said}
      </p>
      <div className="a13-stream">
        {content ?? (
          <>
            {kept.hasNextPage && (
              <button type="button" className="btn btn-quiet a13-earlier" disabled={kept.isFetchingNextPage} onClick={() => void kept.fetchNextPage()}>
                {ASK.earlier}
              </button>
            )}
            {talk &&
              turns.map((turn, i) =>
                turn.id === place && busy ? (
                  sending
                ) : (
                  <Fragment key={turn.id}>
                    {i > 0 && <Changeover from={turns[i - 1].rag} to={turn.rag} />}
                    <Turn turn={turn} last={turn === last && (!pending || Boolean(place))} again={busy ? undefined : () => send(turn.question, turn.id)} />
                    {/* The old answer is still there when there is no new one. */}
                    {turn.id === place && problem}
                  </Fragment>
                ),
              )}
            {last && rags.data && !place && <Changeover from={last.rag} to={rags.data.with_posts ? chosenOf(rags.data) : null} />}
            {!place && sending}
          </>
        )}
      </div>
      {!content && <Composer withPosts={withPosts} on busy={busy} place={talk ?? ''} onSend={(question) => send(question)} />}
    </div>
  )
}

/** Between two questions that are not answered in the same way: what was changed. A new name alone is no change. */
function Changeover({ from, to }: { from: AskRag | null; to: Pick<AskRag, 'id' | 'name'> | null }) {
  if (from === to || (from && to && from.id === to.id)) return null
  return <p className="a13-changeover">{!to ? ASK.turnedOff : !from ? ASK.turnedOn(to.name) : ASK.changedTo(to.name)}</p>
}

/** What a screen reader says at the end; never while the answer still grows. */
function spoken({ result, text, trouble, unsupported_numbers }: AskAnswer): string {
  if (result === 'WITHOUT_POSTS') return text ? `${ASK.finished(text)} ${ASK.withoutText}` : [ASK.withoutNothing, ...(trouble ? [ASK.withoutTroubles[trouble]] : [])].join('. ')
  if (result === 'NOT_IN_POSTS') return ASK.notFoundTitle
  if (result === 'QUOTED') return ASK.finishedQuoting(text)
  return [ASK.finished(withoutNumbers(text)), ...(unsupported_numbers.length > 0 ? [ASK.numbers(unsupported_numbers)] : [])].join(' ')
}

/** The question somebody was at when a link in it was followed: the way back leads there. */
let leftAt: string | null = null

/** A conversation is read at its end, and stays there while an answer grows, unless somebody has scrolled away from it. */
function useTheEnd({ talk, turns, pending, growth }: { talk: string | undefined; turns: readonly AskTurn[]; pending: string; growth: string }) {
  const atEnd = useRef(true)
  const opened = useRef<string | undefined>(undefined)
  const first = useRef<string | undefined>(undefined)
  const cameBack = useNavigationType() === 'POP'
  const firstId = turns[0]?.id
  const lastId = turns.at(-1)?.id

  useEffect(() => {
    const look = () => {
      const page = document.documentElement
      atEnd.current = page.scrollHeight - page.scrollTop - page.clientHeight < NEAR_THE_END
    }
    const leave = (e: MouseEvent) => {
      const link = (e.target as Element).closest('a')
      leftAt = link?.closest<HTMLElement>('[data-turn]')?.dataset.turn ?? null
    }
    window.addEventListener('scroll', look, { passive: true })
    document.addEventListener('click', leave, true)
    return () => {
      window.removeEventListener('scroll', look)
      document.removeEventListener('click', leave, true)
    }
  }, [])

  // Whoever asks wants to see what comes.
  useLayoutEffect(() => {
    atEnd.current = true
  }, [pending, lastId])

  useLayoutEffect(() => {
    const placeOf = (id: string | undefined | null) => (id ? document.querySelector<HTMLElement>(`[data-turn="${id}"]`) : null)
    const before = first.current
    first.current = firstId
    if (lastId && opened.current !== talk) {
      opened.current = talk
      const left = cameBack ? placeOf(leftAt) : null
      if (left) {
        atEnd.current = false
        left.scrollIntoView?.({ block: 'start' })
        return
      }
    } else if (before && firstId !== before && placeOf(before)) {
      // Earlier questions have come in above: what was read stays where it was.
      placeOf(before)?.scrollIntoView?.({ block: 'start' })
      return
    }
    if (atEnd.current) document.documentElement.scrollTop = document.documentElement.scrollHeight
  }, [talk, firstId, lastId, pending, growth, cameBack])
}

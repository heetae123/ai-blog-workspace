// "견줘 보기": the RAG in use and the one that was just made, side by side: their marks, and what they answer to the same
// question if somebody wants to see it (B02 10.5).
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../../../shared/api/messages'
import { MAX_QUESTION, tidyQuestion } from '../../../../shared/ask'
import { ErrorState, LoadingState } from '../../../../shared/ui/StateViews'
import { withoutNumbers } from '../../parts'
import { chosenOf, ragsQuery, type AskRags } from '../../rags'
import { ASK } from '../../text'
import { Looks, type Look } from '../Looks'
import { TURNING, useMarks, useQuestion, useTry } from '../tune/data'
import { START, useRecipe } from '../tune/recipe'
import { LUCK, verdictOf } from '../tune/views'
import { newTrial, useLabAnswer, type LabAnswer, type Trial } from './useLabAnswer'
import { LAB, ragPath, twinOf, useWay } from './way'
import '../tune/tune.css'
import './make.css'

export default function ComparePage() {
  const rags = useQuery(ragsQuery)
  if (rags.data) return <Compare rags={rags.data} />
  return <Frame look={{ name: '견줘 보기', title: '새 RAG가 더 잘 찾는지 견줘 봐요', body: rags.isError ? <ErrorState error={rags.error} onRetry={() => void rags.refetch()} /> : <LoadingState /> }} />
}

function Frame({ look }: { look: Look }) {
  const { stops, again } = useWay()
  return (
    <Looks
      looks={[look]}
      place={{
        flow: 'make',
        id: 'compare',
        head: '새 RAG 만들기',
        name: '새 RAG 만들기',
        up: LAB,
        stops,
        at: stops.length - 2,
        n: '1',
        path: () => '/lab/compare',
        before: again,
        after: { label: '이걸로 할래요', to: '/lab/save' },
      }}
    />
  )
}

function Compare({ rags }: { rags: AskRags }) {
  const { recipe } = useRecipe()
  const { again } = useWay()
  const twin = twinOf(rags, recipe)
  const used = chosenOf(rags)
  const { exam, scores, isError, retry } = useMarks(twin ? [recipe] : [used.recipe, recipe])
  const [trial, setTrial] = useState<Trial>()
  const left = useLabAnswer(used.recipe, trial, true)
  const right = useLabAnswer(recipe, trial, left.isOver) // the AI writes one answer after the other
  const leftOut = left.answer?.left_out ?? 0
  if (twin) {
    return (
      <Frame
        look={{
          name: '견줘 보기',
          title: `이미 있는 ‘${twin.name}’ 그대로예요`,
          sub: '똑같은 것을 하나 더 만들 필요는 없어요. 값을 하나라도 바꾸면 새 RAG가 됩니다.',
          isMiddle: true,
          body: <p className="lab-quiet">{twin.id === null ? '기본 RAG는 처음부터 들어 있는 방법이에요.' : '이미 저장해 둔 RAG예요.'}</p>,
          next: { label: '값 바꿔 보기', to: again },
          second: { label: '그 RAG 보기', to: ragPath(twin.id) },
        }}
      />
    )
  }
  const [was, is] = scores
  const total = exam?.n_questions ?? 90
  const marks = (score: typeof was) => (isError ? '채점하지 못했어요' : score ? `시험 ${total}문제 중 ${score.right}개` : '채점하는 중…')
  const gap = was && is ? is.right - was.right : 0
  const verdict = was && is && verdictOf(is.right, was.right)
  return (
    <Frame
      look={{
        name: '견줘 보기',
        title: '새 RAG가 더 잘 찾는지 견줘 봐요',
        sub: '같은 질문을 두 RAG에 물어볼 수 있어요. 묻지 않고 넘어가도 됩니다.',
        body: (
          <>
            <Question busy={trial !== undefined && !right.isOver} onAsk={(question) => setTrial(newTrial(question))} />
            {leftOut > 0 && <p className="lab-small">오래된 글 {leftOut}편은 빼고, 최근 것만으로 견줘요.</p>}
            <div className="lab-duel">
              <Side title={rags.with_posts ? '지금 쓰는 것' : '골라 둔 것'} name={used.name} mark={marks(was)} {...left} isAsked={trial !== undefined} isTurn />
              <Side title="방금 만든 것" name="새 RAG" mark={marks(is)} {...right} isAsked={trial !== undefined} isTurn={left.isOver} isNew />
            </div>
            {isError && <ErrorState message="채점을 끝내지 못했어요. 점수를 보지 않고 넘어가도 됩니다." onRetry={retry} />}
          </>
        ),
        warn: verdict === 'bad',
        say:
          verdict === 'good' ? (
            <>
              시험에서는 새 RAG가 <b>{gap}개를 더 맞혔어요.</b>
            </>
          ) : verdict === 'bad' ? (
            <>
              시험에서는 새 RAG가 <b>{-gap}개를 덜 맞혔어요.</b> ‘다시 조절하기’를 눌러 값을 바꿀 수 있어요.
            </>
          ) : verdict === 'same' ? (
            <>
              시험에서는 <b>{gap === 0 ? '똑같이 맞혔어요.' : '거의 똑같이 맞혔어요.'}</b> {LUCK}개까지는 우연일 수 있어요.
            </>
          ) : undefined,
        second: { label: '다시 조절하기', to: again },
      }}
    />
  )
}

function Question({ busy, onAsk }: { busy: boolean; onAsk: (question: string) => void }) {
  const { question } = useQuestion()
  // As long as nobody has asked anything there are the example texts, or posts that nobody has asked about.
  const { data } = useTry(START)
  const [typed, setTyped] = useState<string>()
  const id = useId()
  const text = typed ?? question ?? (data ? (data.source === 'example' ? TURNING : data.question) : '')
  const send = (e: FormEvent) => {
    e.preventDefault()
    const asked = tidyQuestion(text)
    if (asked && !busy) onAsk(asked)
  }
  return (
    <form className="lab-asked" onSubmit={send}>
      <label htmlFor={id}>질문</label>
      {/* Whoever has begun to type gets no example into the box any more. */}
      <input id={id} type="text" maxLength={MAX_QUESTION} autoComplete="off" value={text} onFocus={() => setTyped(text)} onChange={(e) => setTyped(e.target.value)} />
      <button type="submit" className="lab-asked-go" disabled={!text.trim()} aria-disabled={busy || undefined}>
        {busy ? '답하는 중…' : '두 RAG에 물어보기'}
      </button>
    </form>
  )
}

interface SideProps {
  title: string
  name: string
  mark: string
  answer: LabAnswer | undefined
  error: Error | null
  isAsked: boolean
  isTurn: boolean
  isNew?: boolean
}
function Side({ title, name, mark, answer, error, isAsked, isTurn, isNew }: SideProps) {
  const isDone = answer?.state === 'DONE'
  return (
    <section className={isNew ? 'lab-side lab-side--new' : 'lab-side'} aria-label={`${title}: ${name}`}>
      <p className="lab-side-head">
        <span className={isNew ? 'lab-tag lab-tag--new' : 'lab-tag'}>{title}</span> <b>{name}</b>
      </p>
      <strong className="lab-side-mark">{mark}</strong>
      {isAsked && (
        <div className="lab-side-answer" aria-busy={!isDone && !error}>
          {error ? (
            <p role="alert">{errorMessage(error)}</p>
          ) : isDone ? (
            <Answered answer={answer} />
          ) : answer?.text ? (
            <p className="lab-bubble">{withoutNumbers(answer.text)}</p>
          ) : (
            <p className="lab-muted">{!isTurn ? '앞의 답이 끝나면 이어서 답해요…' : answer ? ASK.waits[answer.state] : '글에서 찾고 있어요…'}</p>
          )}
          <p className="sr-only" role="status">
            {isDone ? `${title}의 답이 나왔어요. ${answer.text ? withoutNumbers(answer.text) : ASK.notFoundTitle}` : ''}
          </p>
        </div>
      )}
    </section>
  )
}

function Answered({ answer }: { answer: LabAnswer }): ReactNode {
  const { result, trouble, text, best, seconds, read, source } = answer
  return (
    <>
      <p className="lab-bubble">{text ? withoutNumbers(text) : source === 'example' ? '예제 글에서 답을 찾지 못했어요' : ASK.notFoundTitle}</p>
      {trouble && <p className="lab-small">{result === 'QUOTED' ? ASK.troubles[trouble] : ASK.nothingToQuote[trouble]}</p>}
      {best && (
        <p>
          <span className="lab-muted">{text ? '답을 찾은 글' : '가장 가까운 글'}</span> <b>{best.name}</b>
        </p>
      )}
      <p className="lab-small">
        조각 {read}개를 읽고{seconds !== null && ` ${Math.max(1, Math.round(seconds))}초 만에`} 답했어요
      </p>
    </>
  )
}

// "질문 하나가 답이 되기까지": what happens with one question now, a small screen for each step (B02 8.5). The AI is not
// asked here; an answer that there is already is shown.
import { useEffect, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { askPath, tidyQuestion } from '../../../shared/ask'
import { answerQuery } from '../answers'
import type { AskAnswer } from '../api'
import { withoutNumbers } from '../parts'
import { idFrom, talkPath } from '../paths'
import { BASIC_NAME, chosenOf, ragsQuery } from '../rags'
import { ASK } from '../text'
import { Say } from './controls'
import { grouped } from './format'
import { Looks, type Look } from './Looks'
import { Prompt } from './tune/answer'
import { Cutting } from './tune/cut'
import { useQuestion, useTry, type LabTry } from './tune/data'
import { givenOf, trialOf } from './tune/mix'
import { Asked, Numbers } from './tune/parts'
import { Funnel } from './tune/pick'
import { Found, Places } from './tune/pieces'
import { START } from './tune/recipe'
import { tunePath } from './tune/views'
import { Counted } from './tune/words'
import './tune/tune.css'

export default function HowPage() {
  const { n } = useParams()
  const [params] = useSearchParams()
  const given = tidyQuestion(params.get('q') ?? '')
  const answer = given ? idFrom(params.get('a')) : undefined
  const { question, ask } = useQuestion(given)
  useEffect(() => {
    if (given) ask(given, given)
  }, [given, ask])
  // Once another question was typed, the answer in the address belongs to the one before.
  const isSame = answer !== undefined && question === given
  const { data: known, isError: isLost } = useQuery({ ...answerQuery(answer ?? ''), enabled: answer !== undefined })
  // The way that this answer was found; without an answer, the one that is chosen now.
  const rags = useQuery(ragsQuery)
  const used = known?.rag ?? (rags.data && chosenOf(rags.data))
  const recipe = used?.recipe ?? START
  const waits = (answer !== undefined && !known && !isLost) || (!used && !rags.isError)
  const tried = useTry(recipe, { instead: given ? (question ?? undefined) : undefined, waits })
  const { share } = recipe.meaning
  const told = isSame && known?.state === 'DONE' ? known : undefined
  const data = tried.data
  const view = data && trialOf(data)
  const query = params.size > 0 ? `?${params}` : ''
  const looks: Look[] = [
    {
      name: '글 자르기',
      title: '글을 작은 조각으로 잘라 둬요',
      sub: data && `${data.source === 'mine' ? '내가 쓴 글' : '예제 글'} ${data.n_texts}편이 ${grouped(trialOf(data).n_pieces)}조각이 됐어요.`,
      body: <Numbers of={tried}>{(d) => <Cutting data={d} view={trialOf(d)} />}</Numbers>,
    },
    share === 0
      ? {
          name: '견주기',
          title: '질문과 같은 낱말이 있는지 견줘요',
          sub: '같은 낱말이 많이 든 조각일수록 점수가 높아요.',
          body: <Numbers of={tried}>{(d) => <Counted data={d} view={trialOf(d)} />}</Numbers>,
        }
      : {
          name: '견주기',
          title: share === 100 ? '질문과 뜻이 가까운지 견줘요' : '같은 낱말이 있는지, 뜻도 가까운지 견줘요',
          sub: share === 100 ? '뜻이 가까운 조각일수록 점수가 높아요. 글자가 달라도 괜찮아요.' : `낱말 점수를 ${100 - share}%, 뜻 점수를 ${share}% 섞어서 순위를 정해요.`,
          body: (
            <Numbers of={tried}>
              {(d) => (
                <>
                  <Asked data={d} />
                  <Found data={d}>{(v) => <Places title="점수가 높은 순서" pieces={v.ranked.slice(0, 3)} />}</Found>
                </>
              )}
            </Numbers>
          ),
        },
    {
      name: '고르기',
      title: '점수가 높은 조각만 골라요',
      sub: view && `그래서 AI에게는 ${givenOf(view).length}조각만 건네요.`,
      body: <Numbers of={tried}>{(d) => <Funnel view={trialOf(d)} />}</Numbers>,
    },
    {
      name: '건네기',
      title: '고른 조각과 질문을 AI에게 건네요',
      sub: 'AI는 이 종이에 적힌 것만 보고 답해요.',
      body: <Numbers of={tried}>{(d) => <Prompt data={d} view={trialOf(d)} />}</Numbers>,
    },
    {
      name: '답하기',
      title: titleOf(told),
      sub: data && `“${data.question}”`,
      body: <Numbers of={tried}>{(d) => <Told data={d} answer={told} />}</Numbers>,
      say: told && noteOf(told),
      next: { label: '값을 직접 바꿔 보기', to: tunePath() },
    },
  ]
  return (
    <Looks
      looks={looks}
      place={{
        flow: 'how',
        id: 'how',
        head: '질문 하나가 답이 되기까지',
        name: used?.name ?? BASIC_NAME,
        up: known ? { label: '답으로 돌아가기', to: talkPath(known.conversation_id) } : given ? { label: '내 글에 물어보기', to: askPath(given) } : { label: 'RAG 실험실', to: '/lab' },
        n,
        path: (k) => `/lab/how/${k + 1}${query}`,
        after: { label: '값을 직접 바꿔 보기', to: tunePath() },
      }}
    />
  )
}

/** Not every answer is one that the AI has written. */
function titleOf(answer?: AskAnswer): string {
  if (answer?.result === 'QUOTED') return 'AI를 쓸 수 없어서 글의 문장을 옮겼어요'
  if (answer?.result === 'NOT_IN_POSTS') return answer.trouble ? 'AI를 쓸 수 없었고, 옮길 문장도 없었어요' : 'AI가 읽었지만 글에 답이 없었어요'
  return 'AI가 읽고 새 문장으로 답해요'
}

function noteOf({ result, trouble, other_words }: AskAnswer): ReactNode {
  if (trouble) return result === 'QUOTED' ? ASK.troubles[trouble] : ASK.nothingToQuote[trouble]
  if (other_words) {
    return (
      <>
        질문의 낱말로는 답이 보이지 않아서, AI가 떠올린 <b>다른 낱말로 한 번 더</b> 찾았어요. 그래서 앞 화면의 조각과 다른 조각도 읽었어요.
      </>
    )
  }
  return result === 'NOT_IN_POSTS' ? '모르는 것을 지어내지 않고, 없으면 없다고 말하게 했어요.' : undefined
}

/** The answer that there is already; without one, the nearest sentence, and the way to have it answered. */
function Told({ data, answer }: { data: LabTry; answer?: AskAnswer }) {
  if (answer) return <p className="lab-bubble">{answer.text ? withoutNumbers(answer.text) : ASK.notFoundTitle}</p>
  if (!data.best) return <Say warn>내 글에서 가까운 조각을 찾지 못했어요. 이럴 때 AI는 모른다고 답합니다.</Say>
  return (
    <div className="lab-told">
      <p className="lab-muted">AI가 읽을 가장 가까운 문장</p>
      <p className="lab-bubble">{data.best.text}</p>
      <p className="lab-muted">찾은 글: {data.best.name}</p>
      {data.source === 'mine' && (
        <Link className="lab-more" to={askPath(data.question)}>
          AI에게 진짜로 물어보기 ›
        </Link>
      )}
    </div>
  )
}

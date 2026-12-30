// "새 RAG 만들기", the easy way: three questions, one on each screen (B02 10.5). The values are those of lab/tune, so that
// both ways can be mixed.
import { useQuery } from '@tanstack/react-query'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { ragsQuery } from '../../rags'
import { useTitle } from '../hooks'
import { Looks, type Look } from '../Looks'
import { grouped } from '../format'
import { Tiles } from '../tune/cut'
import { useMeaning, useTry } from '../tune/data'
import { Share, Turn } from '../tune/meaning'
import { trialOf } from '../tune/mix'
import { Asked, Numbers, Options, Source } from '../tune/parts'
import { Given } from '../tune/pick'
import { Found } from '../tune/pieces'
import { useRecipe, withShare } from '../tune/recipe'
import { sayOf } from '../tune/say'
import { tunePath } from '../tune/views'
import { Ranks } from './Ranks'
import { LAB, makePath, QUESTIONS, useIsBegun, useMakeAnew, useWay } from './way'
import '../lab.css'
import '../flow.css'
import '../tune/tune.css'
import './make.css'

export default function MakePage() {
  const { n } = useParams()
  const rags = useQuery(ragsQuery)
  if (rags.data && rags.data.items.length >= rags.data.most) return <Full most={rags.data.most} />
  if (n === undefined) return <Begin />
  const at = Number(n) - 1
  if (!QUESTIONS[at]) return <Navigate to={makePath(1)} replace />
  const Question = [Cutting, Weighing, Picking][at]
  return <Question key={at} />
}

/** Said before anybody answers questions for a RAG that could not be kept. */
function Full({ most }: { most: number }) {
  const title = useTitle('full')
  const isBegun = useIsBegun()
  return (
    <div className="page lab lab-alone">
      <div className="lab-start-page">
        <h1 ref={title} tabIndex={-1}>
          RAG는 {most}개까지 만들 수 있어요
        </h1>
        <p className="lab-sub">쓰지 않는 것을 지우면 새로 만들 수 있어요.{isBegun && ' 만들던 값은 그대로 남아 있어요.'}</p>
        <Link className="lab-button" data-lab-next to={LAB.to}>
          지울 것 고르기
        </Link>
      </div>
    </div>
  )
}

function Begin() {
  const isBegun = useIsBegun()
  const { stops } = useWay()
  const makeAnew = useMakeAnew()
  const navigate = useNavigate()
  const title = useTitle('make')
  if (!isBegun) return <Navigate to={makePath(1)} replace />
  const open = stops.find((s) => !s.done) ?? stops[0]
  return (
    <div className="page lab lab-alone">
      <div className="lab-start-page">
        <h1 ref={title} tabIndex={-1}>
          만들던 RAG가 있어요
        </h1>
        <p className="lab-sub">하던 곳부터 이어서 할까요?</p>
        <button type="button" className="lab-button" data-lab-next onClick={() => void navigate(open.to, { replace: true })}>
          이어서 하기: {open.name}
        </button>
        <button
          type="button"
          className="lab-button lab-button--grey"
          onClick={() => {
            makeAnew()
            void navigate(makePath(1), { replace: true })
          }}
        >
          처음부터 새로 만들기
        </button>
      </div>
    </div>
  )
}

function Question({ at, look }: { at: number; look: Omit<Look, 'name' | 'why'> }) {
  const { stops } = useWay()
  return (
    <Looks
      looks={[{ ...look, name: `질문 ${at + 1} / ${QUESTIONS.length}`, why: { label: '자세히 보며 만들기', to: tunePath() } }]}
      place={{
        flow: 'make',
        id: String(at + 1),
        head: '새 RAG 만들기',
        name: '새 RAG 만들기',
        up: LAB,
        stops,
        at,
        n: '1',
        path: () => makePath(at + 1),
        before: at > 0 ? makePath(at) : LAB.to,
        after: { label: '다음', to: at + 1 < QUESTIONS.length ? makePath(at + 2) : '/lab/compare' },
      }}
    />
  )
}

function Cutting() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  return (
    <Question
      at={0}
      look={{
        title: '글을 얼마나 길게 자를까요?',
        sub: '긴 글은 잘라 두어야 답이 있는 곳을 찾기 쉬워요. 하나를 누르면 그림이 바로 바뀝니다.',
        controls: <Options part="cut" isPlain />,
        body: (
          <Numbers of={tried}>
            {(data) => (
              <>
                <Tiles data={data} />
                <Source data={data} />
              </>
            )}
          </Numbers>
        ),
        say: sayOf(recipe),
      }}
    />
  )
}

/** Any share between the two ends has both scores of every piece: the slider needs no answer of the server. */
const BOTH = 50

function Weighing() {
  const { recipe } = useRecipe()
  const { share } = recipe.meaning
  const tried = useMeaning(withShare(recipe, BOTH))
  const view = tried.data && trialOf(tried.data)
  return (
    <Question
      at={1}
      look={{
        title: '무엇을 더 중요하게 볼까요?',
        sub: '왼쪽으로 밀면 글자가 똑같은 낱말을, 오른쪽으로 밀면 뜻이 비슷한 말을 더 봐요.',
        controls: <Share />,
        body: (
          <Numbers of={tried}>
            {(data) => (
              <>
                <Asked data={data} />
                <Found data={data}>{(v) => <Ranks view={v} share={share} />}</Found>
              </>
            )}
          </Numbers>
        ),
        say: view && view.pool.length > 0 ? <Turn view={view} share={share} /> : undefined,
      }}
    />
  )
}

function Picking() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const view = tried.data && trialOf(tried.data)
  return (
    <Question
      at={2}
      look={{
        title: 'AI에게 조각을 몇 개 줄까요?',
        sub: '많이 주면 정답을 덜 놓치고, 적게 주면 AI가 빨리 읽어요.',
        controls: <Options part="pick" isPlain />,
        body: <Numbers of={tried}>{(data) => <Given data={data} was={undefined} />}</Numbers>,
        say: view && (
          <>
            이 질문에서 AI가 읽는 글은 <b>{grouped(view.letters)}자</b>예요.
          </>
        ),
      }}
    />
  )
}

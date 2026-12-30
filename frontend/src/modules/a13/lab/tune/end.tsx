// After the five parts: all values in one table, and what they do to the marks together (B02 8.5).
import { Link } from 'react-router'
import { Looks, type Look } from '../Looks'
import { grouped } from '../format'
import { ErrorState } from '../../../../shared/ui/StateViews'
import { useExam, useMarks } from './data'
import { MovedList } from './trial'
import { fullOf } from './options'
import { changesOf, PART_NAMES, PARTS, START, textOf, useRecipe, valueOf, withValue } from './recipe'
import { useStops } from './stops'
import { Aside } from './TuneFlow'
import { LUCK, sidePath, tunePath, verdictOf } from './views'

/** How the AI writes has no part in the exam: it asks whether the right sentence was found. */
const searching = (recipe: Parameters<typeof changesOf>[0]) => changesOf(recipe).filter((k) => k.part !== 'answer')
const VERDICTS = { good: '더 잘 찾아요', bad: '더 못 찾아요', same: '비슷해요' } as const

export function End() {
  const { recipe, changes, reset } = useRecipe()
  const stops = useStops()
  const open = PARTS.filter((_, i) => !stops[i].done)
  const exam = useExam(recipe)
  const is = exam.data?.scores[0].right
  const look: Look = {
    name: '모두 확인',
    title: open.length ? '아직 확인하지 않은 단계가 있어요' : '다섯 단계를 모두 확인했어요',
    sub: changes.length ? '이 값으로 RAG를 만들면 ‘물어보기’에서 골라 쓸 수 있어요. 아직은 답이 달라지지 않아요.' : '아무것도 바꾸지 않아서 기본 RAG와 똑같아요. 바꾸고 싶은 단계를 눌러 고쳐 보세요.',
    isMiddle: true,
    body: (
      <>
        <table className="lab-table lab-values">
          <thead className="sr-only">
            <tr>
              <th scope="col">단계</th>
              <th scope="col">값</th>
              <th scope="col">바꿨나요</th>
              <th scope="col">고치기</th>
            </tr>
          </thead>
          <tbody>
            {PARTS.map((part, i) => {
              const isNew = changes.some((k) => k.part === part)
              return (
                <tr key={part}>
                  <th scope="row">{PART_NAMES[part].title}</th>
                  <td>
                    <b>{fullOf(recipe, part)}</b>
                  </td>
                  <td>
                    <span className={isNew ? 'lab-tag lab-tag--new' : 'lab-tag'}>{!stops[i].done ? '확인 전' : isNew ? '바꿈' : '그대로'}</span>
                  </td>
                  <td>
                    <Link to={tunePath(part, stops[i].done ? 2 : 1)} aria-label={`${PART_NAMES[part].title} ${stops[i].done ? '고치기' : '확인하기'}`}>
                      {stops[i].done ? '고치기' : '확인하기'}
                    </Link>
                  </td>
                </tr>
              )
            })}
            <tr>
              <th scope="row">시험 결과</th>
              <td colSpan={3} aria-live="polite">
                {exam.isError ? (
                  <>
                    채점하지 못했어요.{' '}
                    <button type="button" className="lab-link-button" onClick={() => void exam.refetch()}>
                      다시 하기
                    </button>
                  </>
                ) : exam.data && is !== undefined && !exam.isPlaceholderData ? (
                  <>
                    <b>
                      {exam.data.n_questions}문제 중 {is}개
                    </b>{' '}
                    <span className="lab-muted">{searching(recipe).length ? `기본 값은 ${exam.data.base.right}개 · ${VERDICTS[verdictOf(is, exam.data.base.right)]}` : '기본 값과 똑같아요'}</span>
                  </>
                ) : (
                  <span role="status">문제 90개를 풀어 보는 중…</span>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </>
    ),
    why: searching(recipe).length ? { label: '어느 것이 도움이 됐나요?', to: sidePath('end', 'marks') } : undefined,
    next: open.length ? { label: `이어서 하기: ${PART_NAMES[open[0]].title}`, to: tunePath(open[0]) } : changes.length ? { label: '이 값으로 RAG 만들기', to: '/lab/compare' } : { label: '실험실로 가기', to: '/lab' },
    second: changes.length ? { label: '모두 처음 값으로', to: tunePath('end'), onClick: () => reset() } : { label: '이전', to: tunePath('answer', 3) },
  }
  return (
    <Looks
      looks={[look]}
      place={{
        flow: 'tune',
        id: 'end',
        head: 'RAG 만들기',
        name: 'RAG 만들기',
        up: { label: '처음 화면', to: tunePath() },
        stops,
        at: PARTS.length,
        n: '1',
        path: () => tunePath('end'),
        after: { label: '처음 화면으로', to: tunePath() },
      }}
    />
  )
}

/** Which of the changes helps and which does harm: each of them taken back alone. */
export function EndMarks() {
  const { recipe } = useRecipe()
  const changes = searching(recipe)
  const exam = useExam(recipe)
  const { scores, isError, retry } = useMarks([recipe, ...changes.map((knob) => withValue(recipe, knob, valueOf(START, knob)))])
  const [all, ...others] = scores
  const moved = exam.data?.moved
  const looks: Look[] = [
    {
      name: '채점이 바뀐 문제',
      title: moved ? (moved.length ? `채점이 바뀐 문제는 ${moved.length}개예요` : '맞고 틀린 문제가 모두 그대로예요') : '채점이 바뀐 문제를 찾고 있어요',
      sub: '기본 값과 내가 고른 값으로 같은 문제를 풀어 견줬어요.',
      body: exam.isError ? <ErrorState message="채점을 끝내지 못했어요." onRetry={() => void exam.refetch()} /> : moved ? <MovedList moved={moved} /> : <p role="status">문제 90개를 풀어 보는 중…</p>,
    },
    {
      name: '하나씩 되돌리기',
      title: '하나만 처음 값으로 되돌려 봤어요',
      sub: '되돌렸더니 점수가 떨어진다면, 그 값은 바꾸기를 잘한 거예요.',
      body: isError ? (
        <ErrorState message="채점을 끝내지 못했어요." onRetry={retry} />
      ) : (
        <table className="lab-table">
          <thead>
            <tr>
              <th scope="col">되돌린 것</th>
              <th scope="col">맞힌 문제</th>
              <th scope="col">AI가 읽는 글자</th>
              <th scope="col">그래서</th>
            </tr>
          </thead>
          <tbody>
            <tr className="lab-changed">
              <th scope="row">없음 (고른 값 그대로)</th>
              <td>{all ? `${all.right}개` : '…'}</td>
              <td>{all ? `${grouped(all.letters)}자` : '…'}</td>
              <td />
            </tr>
            {changes.map((knob, i) => {
              const mark = others[i]
              const gain = mark && all ? mark.right - all.right : 0
              return (
                <tr key={knob.name}>
                  <th scope="row">
                    {knob.label} <span className="lab-muted">{textOf(START, knob)}</span>
                  </th>
                  <td>{mark ? `${mark.right}개` : '…'}</td>
                  <td>{mark ? `${grouped(mark.letters)}자` : '…'}</td>
                  <td>{!mark || !all ? '…' : Math.abs(gain) <= LUCK ? '별 차이가 없어요' : gain > 0 ? '되돌리는 편이 나아요' : '바꾼 편이 나아요'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ),
      say: '한두 문제 차이는 우연일 수 있어서, ‘별 차이가 없어요’라고 적었어요.',
    },
  ]
  return <Aside part="end" side="marks" from={1} name="어느 것이 도움이 됐나요?" looks={looks} after={{ label: '알겠어요', to: tunePath('end') }} />
}

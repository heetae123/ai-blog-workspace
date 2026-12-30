// "시험하기", the third small step of a part: 90 questions of which the answer is known, solved with the values of before
// and with those that were chosen.
import { ErrorState, LoadingState } from '../../../../shared/ui/StateViews'
import { grouped } from '../format'
import type { Look } from '../Looks'
import { useMarks } from './data'
import { OPTIONS, saidOf, wordsFor } from './options'
import { changesOf, knobOf, START, useRecipe, valueOf, withValue, type Part, type Recipe } from './recipe'
import { afterOf } from './stops'
import { Compared, Marked } from './trial'
import { LUCK, sidePath, verdictOf } from './views'

const letters = (was: number, is: number) => (is === was ? `AI가 읽는 글은 질문 하나에 ${grouped(is)}자로 그대로예요.` : `AI가 읽는 글은 질문 하나에 ${grouped(was)}자에서 ${grouped(is)}자로 ${is < was ? '줄었어요' : '늘었어요'}.`)

/** Does it find better? Only this part is compared; what was chosen elsewhere stays. */
export function useTrial(part: Exclude<Part, 'answer'>): Look {
  const { recipe, reset } = useRecipe()
  const before: Recipe = { ...recipe, [part]: START[part] }
  const mineIsNew = changesOf(recipe).some((k) => k.part === part)
  const isAlone = changesOf(before).every((k) => k.part === 'answer')
  const { options } = OPTIONS[part]
  const knob = knobOf(OPTIONS[part].knob)
  // Without a change the three cards are compared.
  const { exam, scores, isError, retry } = useMarks(mineIsNew ? [before, recipe] : options.map((o) => withValue(recipe, knob, o.value)))
  const total = exam?.n_questions ?? 90
  const about = { name: '시험하기', sub: `정답을 아는 문제 ${total}개를 ${mineIsNew ? '두 방법으로' : '세 카드로 똑같이'} 풀어 봤어요.` }
  if (isError) return { ...about, title: '정말 잘 찾는지 시험해요', body: <ErrorState message="채점을 끝내지 못했어요. 시험하지 않고 넘어가도 됩니다." onRetry={retry} /> }
  const known = scores.flatMap((s) => (s ? [s] : []))
  if (known.length < scores.length) return { ...about, title: '정말 잘 찾는지 시험해요', body: <LoadingState label={`문제 ${total}개를 풀어 보는 중…`} /> }
  if (!mineIsNew) {
    const now = options.findIndex((o) => o.value === valueOf(START, knob))
    const best = known.reduce((top, s, i) => (s.right > known[top].right ? i : top), now)
    const more = known[best].right - known[now].right
    return {
      ...about,
      title: `기본 값은 ${total}개 가운데 ${known[now].right}개를 맞혀요`,
      body: <Compared marks={options.map((o, i) => ({ title: o.title, right: known[i].right }))} now={now} total={total} unit="개 맞힘" />,
      say:
        more > LUCK ? (
          <>
            <b>‘{options[best].title}’ 카드가 {more}개를 더 맞혀요.</b> 바꾸고 싶으면 ‘이전’을 눌러 그 카드를 고르세요.
          </>
        ) : (
          <>
            <b>기본 값보다 뚜렷하게 잘 찾는 카드가 없어요.</b> 그대로 넘어가도 됩니다. 한두 문제 차이는 우연일 수 있어요.
          </>
        ),
      why: { label: '어떻게 채점하나요?', to: sidePath(part, 'marks') },
    }
  }
  const [was, is] = known
  const now = isAlone ? '기본 값' : '바꾸기 전'
  const startSaid = options.find((o) => o.value === valueOf(START, knob))!.said
  const kind = verdictOf(is.right, was.right)
  const gap = Math.abs(is.right - was.right)
  const words = wordsFor(recipe, part)
  const after = afterOf(part)
  return {
    ...about,
    title: { good: '바꾸니 더 잘 찾아요', bad: '바꾸니 더 못 찾아요', same: '바꿔도 비슷하게 찾아요' }[kind],
    body: <Marked before={{ title: `${now} · ${startSaid}`, right: was.right }} mine={{ title: `내가 고른 값 · ${saidOf(recipe, part)}`, right: is.right }} total={total} unit="개 맞힘" />,
    warn: kind === 'bad',
    say: {
      good: (
        <>
          <b>{gap}개를 더 맞혔어요.</b> {letters(was.letters, is.letters)}
        </>
      ),
      bad: (
        <>
          <b>{gap}개를 덜 맞혔어요.</b> 정답 문장이 든 조각을 그만큼 놓쳤다는 뜻이에요. {letters(was.letters, is.letters)}
        </>
      ),
      same: (
        <>
          <b>{gap === 0 ? '맞힌 개수가 똑같아요.' : `차이가 ${gap}개뿐이라 우연일 수 있어요.`}</b> {letters(was.letters, is.letters)}
        </>
      ),
    }[kind],
    why: { label: kind === 'bad' ? '틀린 문제 보기' : '맞고 틀린 문제 보기', to: sidePath(part, 'marks') },
    ...(kind === 'bad' && { next: { label: words.back, to: after.to, onClick: () => reset(part) }, second: { label: words.on, to: after.to } }),
  }
}

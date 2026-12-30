// 4 picking: how many pieces the AI is given, and how pieces that are alike are left out.
import type { ReactNode } from 'react'
import { bracketed, grouped, num } from '../format'
import type { Look } from '../Looks'
import { M, Rule, Step, Symbols } from '../screens/math'
import { useTry, type LabTry, type LabView } from './data'
import { givenOf, nameOf, roundsOf, trialOf, type Bid } from './mix'
import { Asked, KnobControl, Numbers, Options } from './parts'
import { Found, GivenList } from './pieces'
import { idle, START, useRecipe, type Recipe } from './recipe'
import { Aside, Main } from './TuneFlow'
import { useTrial } from './useTrial'
import { sidePath, tunePath } from './views'

export function Pick() {
  const { recipe } = useRecipe()
  const before = useTry({ ...recipe, pick: START.pick })
  const tried = useTry(recipe)
  const trial = useTrial('pick')
  const was = before.data && trialOf(before.data)
  const view = tried.data && trialOf(tried.data)
  const looks: Look[] = [
    {
      name: '보기',
      title: '점수가 높은 조각만 골라요',
      sub: '모든 글을 다 주면 읽을 것이 너무 많아서, 질문과 가까운 것만 추립니다.',
      body: (
        <Numbers of={tried}>
          {(data) => (
            <>
              <Asked data={data} />
              <Funnel view={trialOf(data)} />
            </>
          )}
        </Numbers>
      ),
      why: { label: '비슷한 조각은 어떻게 빼나요?', to: sidePath('pick', 'why') },
    },
    {
      name: '정하기',
      title: 'AI에게 조각을 몇 개 줄까요?',
      sub: '많이 주면 정답을 덜 놓치고, 적게 주면 AI가 빨리 읽어요.',
      controls: <Options part="pick" />,
      body: <Numbers of={tried}>{(data) => <Given data={data} was={was} />}</Numbers>,
      say:
        view && was ? (
          <>
            AI가 읽는 글은 <b>{grouped(view.letters)}자</b>예요.
            {view.letters !== was.letters && ` 5개를 주면 ${grouped(was.letters)}자예요.`}
          </>
        ) : undefined,
      next: { label: '이렇게 고르기', to: tunePath('pick', 3) },
    },
    trial,
  ]
  return <Main part="pick" looks={looks} />
}

/** The pieces with the settings on trial, next to those (`was`) with the ones that are in use for picking. */
export function Given({ data, was }: { data: LabTry; was: LabView | undefined }) {
  const view = trialOf(data)
  return (
    <>
      <Asked data={data} />
      <Found data={data} view={view}>
        {(v) => <GivenList pieces={givenOf(v)} was={was ? givenOf(was) : []} />}
      </Found>
    </>
  )
}

/** From all pieces to the few that the AI is given. */
export function Funnel({ view }: { view: LabView }) {
  const given = givenOf(view).length
  const candidates = Math.min(view.n_found, view.recipe.pick.candidates)
  const stages = [
    ['모든 글의 조각', view.n_pieces],
    ['질문과 이어지는 조각', view.n_found],
    // Without leaving out what is alike the candidates are only the first of those.
    ...(view.recipe.pick.variety > 0 ? [['먼저 뽑은 후보', candidates] as const] : []),
    ['AI에게 줄 조각', given],
  ] as const
  return (
    <ol className="lab-funnel">
      {stages.map(([name, n]) => (
        <li key={name}>
          <span aria-hidden="true" style={{ width: `${Math.max(3, (n / Math.max(1, view.n_pieces)) * 100)}%` }} />
          <p>
            {name} <b>{grouped(n)}개</b>
          </p>
        </li>
      ))}
    </ol>
  )
}

// ---- round after round ----

const SHOWN = 5
/** With this it is shown how pieces are left out while that is switched off. */
const SAMPLE = 30

export function PickWhy() {
  const { recipe } = useRecipe()
  const isOff = recipe.pick.variety === 0
  const sample: Recipe = isOff ? { ...recipe, pick: { ...recipe.pick, variety: SAMPLE } } : recipe
  const tried = useTry(sample)
  const view = tried.data && { ...trialOf(tried.data), recipe: sample }
  const rounds = view ? roundsOf(view) : []
  const second = rounds[1]
  const weight = 1 - sample.pick.variety / 100
  const shown = (body: (view: LabView) => ReactNode, needs = 1) => (
    <Numbers of={tried}>
      {(data) => (
        <Found data={data}>
          {(v) => (rounds.length >= needs ? body({ ...v, recipe: sample }) : <p className="lab-quiet">{sample.pick.pieces === 1 ? '지금은 AI에게 조각을 1개만 줘서, 두 번째를 고르지 않아요.' : '이 질문에서는 고를 조각이 하나뿐이라, 견줄 것이 없어요.'}</p>)}
        </Found>
      )}
    </Numbers>
  )
  const note = isOff ? `지금은 이 기능이 꺼져 있어요. ${SAMPLE}%로 켰을 때를 보여 드려요.` : undefined
  const looks: Look[] = [
    {
      name: '첫 번째 고르기',
      title: '처음에는 점수가 가장 높은 조각을 골라요',
      sub: note ?? '아직 고른 것이 없으니 견줄 것도 없어요.',
      body: shown((v) => <Bids view={v} bids={rounds[0].bids.slice(0, SHOWN)} taken={rounds[0].taken} isFirst />),
    },
    {
      name: '두 번째 고르기',
      title: '두 번째부터는 이미 고른 것과 비슷한지도 봐요',
      sub: '비슷한 이야기를 두 번 주는 것보다, 다른 이야기를 하나 더 주는 편이 나을 때가 있어요.',
      body: shown((v) => <Bids view={v} bids={second.bids.slice(0, SHOWN)} taken={second.taken} />, 2),
      say: '맞는 점수가 높아도, 이미 고른 조각과 많이 겹치면 남은 값이 작아져요. 남은 값이 가장 큰 조각을 고릅니다.',
    },
    {
      name: '수식',
      title: '잘 맞는 만큼 더하고, 겹치는 만큼 빼요',
      sub: (
        <>
          이름은 <span lang="en">MMR</span>이에요. 두 번째로 고른 조각으로 계산해 볼게요.
        </>
      ),
      body: shown((v) => {
        const bid = second.bids[0]
        return (
          <>
            <Rule>
              <M c={0}>λ</M> × <M c={1}>맞음</M> − (1 − <M c={0}>λ</M>) × <M c={2}>겹침</M>
            </Rule>
            <Symbols
              rows={[
                ['λ', 0, '람다. 잘 맞는 것을 얼마나 믿을지', num(weight, 2)],
                ['맞음', 1, '질문과 맞는 점수. 가장 좋은 후보가 1', num(bid.fit, 2)],
                ['겹침', 2, `이미 고른 ‘${bid.twin === undefined ? '' : nameOf(v.ranked[bid.twin])}’과 비슷한 정도`, num(bid.alike, 2)],
              ]}
            />
            <ol className="lab-lines">
              <Step no={1} what="잘 맞는 몫" calc={`${num(weight, 2)} × ${num(bid.fit)}`} result={num(weight * bid.fit)} />
              <Step no={2} what="겹치는 몫" calc={`(1 − ${num(weight, 2)}) × ${num(bid.alike)}`} result={num((1 - weight) * bid.alike)} />
              <Step no={3} what="빼면 남은 값" calc={`${num(weight * bid.fit)} − ${bracketed((1 - weight) * bid.alike)}`} result={num(bid.value)} />
            </ol>
          </>
        )
      }, 2),
      say: '셋째 자리까지만 적어서, 계산기로 하면 끝자리가 1쯤 다를 수 있어요.',
    },
    {
      name: '고른 결과',
      title: '이렇게 하나씩 골랐어요',
      sub: note,
      body: shown((v) => <LeftOut view={v} />),
    },
  ]
  return <Aside part="pick" side="why" from={1} name="비슷한 조각은 어떻게 빼나요?" looks={looks} after={{ label: '이제 정하기', to: tunePath('pick', 2) }} />
}

function Bids({ view, bids, taken, isFirst }: { view: LabView; bids: readonly Bid[]; taken: number; isFirst?: boolean }) {
  return (
    <table className="lab-table">
      <thead>
        <tr>
          <th scope="col">남은 조각</th>
          <th scope="col">질문과 맞는 점수</th>
          {!isFirst && <th scope="col">고른 것과 비슷함</th>}
          {!isFirst && <th scope="col">남은 값</th>}
        </tr>
      </thead>
      <tbody>
        {bids.map((bid) => (
          <tr key={bid.at} className={bid.at === taken ? 'lab-changed' : undefined}>
            <th scope="row">
              {nameOf(view.ranked[bid.at])} {bid.at === taken && <span className="lab-tag">고름</span>}
            </th>
            <td>{num(bid.fit, 2)}</td>
            {!isFirst && <td>{num(bid.alike, 2)}</td>}
            {!isFirst && <td>{num(bid.value, 2)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** What was picked, and what had a place by its score and was left out for being like another. */
function LeftOut({ view }: { view: LabView }) {
  const given = givenOf(view)
  const places = given.map((p) => view.ranked.indexOf(p))
  const out = view.ranked.map((p, at) => ({ p, at })).filter(({ p }) => p.rank <= view.recipe.pick.pieces && p.given === null)
  return (
    <>
      <GivenList pieces={given} was={[]} />
      {out.length === 0 && <p className="lab-quiet">이 질문에서는 비슷해서 밀려난 조각이 없어요.</p>}
      {out.length > 0 && (
        <ul className="lab-moved">
          {out.map(({ p, at }) => {
            const twin = places.reduce((best, g) => (view.same[at][g] > view.same[at][best] ? g : best))
            return (
              <li key={p.id}>
                <b className="lab-bad">밀려남</b>
                <span>
                  <b>{nameOf(p)}</b>
                  <small>
                    점수로는 {p.rank}등인데, 고른 조각 ‘{nameOf(view.ranked[twin])}’과 낱말이 {(view.same[at][twin] * 100).toFixed(0)}% 비슷해요.
                  </small>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

// ---- by their numbers ----

export function PickKnobs() {
  const { recipe } = useRecipe()
  const before = useTry({ ...recipe, pick: START.pick })
  const tried = useTry(recipe)
  const was = before.data && trialOf(before.data)
  const looks: Look[] = [
    {
      name: '줄 조각의 수',
      title: 'AI에게 조각을 몇 개 줄까요?',
      controls: <KnobControl name="pieces" hint="많으면 놓치는 것이 줄지만, AI가 읽을 글도 늘어요" />,
      body: <Numbers of={tried}>{(data) => <Given data={data} was={was} />}</Numbers>,
    },
    {
      name: '비슷한 조각 빼기',
      title: '비슷한 조각은 얼마나 뺄까요?',
      controls: <KnobControl name="variety" hint="크면 이미 고른 것과 비슷한 조각을 뒤로 미뤄요" />,
      body: <Numbers of={tried}>{(data) => <Given data={data} was={was} />}</Numbers>,
      say: '비슷한 이야기만 여러 개 담기는 것을 막아 줘요.',
    },
    {
      name: '먼저 뽑을 후보',
      title: '후보를 몇 개까지 뽑아 둘까요?',
      controls: <KnobControl name="candidates" hint={idle('candidates', recipe) ?? '점수가 높은 차례로 이만큼 먼저 뽑아 둬요'} />,
      body: <Numbers of={tried}>{(data) => <Funnel view={{ ...trialOf(data), recipe }} />}</Numbers>,
      say: '비슷한 조각을 뺄 때, 이 후보들 가운데에서 대신할 조각을 찾아요.',
    },
  ]
  return <Aside part="pick" side="knobs" from={2} looks={looks} after={{ label: '이 값으로 시험하기', to: tunePath('pick', 3) }} />
}

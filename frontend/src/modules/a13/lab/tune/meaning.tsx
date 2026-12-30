// 3 the score of the meaning: what it finds that words do not, how much it counts, and how it is measured and mixed.
import { useId, type CSSProperties, type ReactNode } from 'react'
import { Say } from '../controls'
import { bracketed, num } from '../format'
import { useTall, useWidth } from '../hooks'
import type { Look } from '../Looks'
import { Angle } from '../pictures/Angle'
import { Chart } from '../pictures/Chart'
import { Frac, M, Rule, Step } from '../screens/math'
import { quoted } from '../words'
import { TURNING, TURNING_QUOTES, useMeaning, type LabPiece, type LabTry, type LabView } from './data'
import { mixedOf, nameOf, ranksAt, trialOf, turnFor, turnsOf } from './mix'
import { Asked, KnobControl, Numbers, Options } from './parts'
import { Found, Places } from './pieces'
import { idle, START, useRecipe, withShare } from './recipe'
import { Aside, Main } from './TuneFlow'
import { useTrial } from './useTrial'
import { sidePath, tunePath } from './views'

const FIRST = 2

export function Meaning() {
  const { recipe } = useRecipe()
  const { share } = recipe.meaning
  // With the words alone, and with the meaning alone. What was chosen in the parts before is in all of them.
  const before = useMeaning(withShare(recipe, START.meaning.share))
  const alone = useMeaning(withShare(recipe, 100))
  const tried = useMeaning(recipe)
  const trial = useTrial('meaning')
  const [was, is] = [before, tried].map((t) => t.data && trialOf(t.data).ranked[0])
  const isKnown = was !== undefined && is !== undefined && !before.isLate && !tried.isLate
  const hasTurned = isKnown && was.id !== is.id
  const looks: Look[] = [
    {
      name: '보기',
      title: '글자가 달라도 뜻이 가까우면 찾아요',
      sub: '낱말만 볼 때와 뜻만 볼 때, 1등이 서로 다를 수 있어요.',
      body: <Numbers of={pairOf(before, alone)}>{(both) => <Two {...both} titles={['낱말만 보면', '뜻만 보면']} />}</Numbers>,
      why: { label: '뜻이 가까운지 어떻게 아나요?', to: sidePath('meaning', 'why') },
    },
    {
      name: '정하기',
      title: '같은 낱말만 볼까요, 뜻도 볼까요?',
      sub: '하나를 누르면 찾아오는 조각이 바로 바뀝니다.',
      controls: <Options part="meaning" />,
      body: <Numbers of={pairOf(before, tried)}>{(both) => <Two {...both} titles={['기본 값', '바꾸면']} />}</Numbers>,
      say:
        share === START.meaning.share ? (
          <>
            <b>기본 값</b>이에요. 다른 카드를 눌러 1등이 달라지는지 보세요.
          </>
        ) : hasTurned && tried.data ? (
          <Turned data={tried.data} was={was} is={is} />
        ) : (
          isKnown && (
            <>
              이 질문에서는 <b>1등이 그대로</b>예요. 뜻도 보았지만, 같은 조각이 가장 가까워요.
            </>
          )
        ),
      why: { label: hasTurned ? '왜 바뀌었나요?' : '어떻게 섞나요?', to: sidePath('meaning', 'more') },
      next: { label: '이렇게 섞기', to: tunePath('meaning', 3) },
    },
    trial,
  ]
  return <Main part="meaning" looks={looks} />
}

/** Of the example question it is known which piece has the answer. */
function Turned({ data, was, is }: { data: LabTry; was: LabPiece; is: LabPiece }) {
  if (data.source === 'example' && data.question === TURNING && is.body.includes('비가 오면')) {
    return (
      <>
        <b>진짜 답이 1등으로 올라왔어요.</b> ‘비행기’의 ‘비’는 글자만 같고 뜻은 달라요.
      </>
    )
  }
  return (
    <>
      <b>1등이 바뀌었어요.</b> {quoted(nameOf(was), '은')} 밀려나고 {quoted(nameOf(is), '이')} 올라왔어요.
    </>
  )
}

type Tried = ReturnType<typeof useMeaning>
/** Two results that are told together: they come, and fail, as one. */
const pairOf = (before: Tried, tried: Tried) => ({
  data: before.data && tried.data && { before: before.data, data: tried.data },
  isLate: before.isLate || tried.isLate,
  isError: before.isError || tried.isError,
  retry: () => [before, tried].forEach((t) => t.isError && t.retry()),
})

/** The first places with the share that is in use now, and beside them those with the one on trial. */
function Two({ before, data, titles }: { before: LabTry; data: LabTry; titles: readonly [string, string] }) {
  const [was, is] = [trialOf(before), trialOf(data)]
  const quotes = data.source === 'example' && data.question === TURNING ? TURNING_QUOTES : undefined
  return (
    <>
      <Asked data={data} />
      <Found data={data} view={was.ranked.length ? was : is}>
        {() => (
          <div className="lab-row">
            <Places title={titles[0]} pieces={was.ranked.slice(0, FIRST)} quotes={quotes} />
            {is.recipe.meaning.share !== was.recipe.meaning.share && <Places title={titles[1]} isNew pieces={is.ranked.slice(0, FIRST)} quotes={quotes} />}
          </div>
        )}
      </Found>
    </>
  )
}

// ---- how the meaning is told ----

const NoNumbers = ({ data }: { data: LabTry }) => (
  <>
    <Asked data={data} />
    <Say warn>질문의 낱말이 글에 하나도 없어서 뜻을 숫자로 적을 수 없어요. 다른 질문을 적어 보세요.</Say>
  </>
)
const lengthOf = (numbers: readonly number[]) => Math.hypot(...numbers)
/** The best piece of which the numbers are told. */
const pieceOf = (view: LabView) => (view.question_numbers.some(Boolean) ? view.ranked.find((p) => p.numbers.length > 0) : undefined)

export function MeaningWhy() {
  const { recipe } = useRecipe()
  const tried = useMeaning(recipe.meaning.share === 0 ? withShare(recipe, 100) : recipe)
  const view = tried.data && trialOf(tried.data)
  const it = view && pieceOf(view)
  const shown = (body: (view: LabView, piece: LabPiece, data: LabTry) => ReactNode) => (
    <Numbers of={tried}>
      {(data) => {
        const v = trialOf(data)
        const piece = pieceOf(v)
        return piece ? body(v, piece, data) : <NoNumbers data={data} />
      }}
    </Numbers>
  )
  const dot = view && it ? view.question_numbers.reduce((sum, value, i) => sum + value * it.numbers[i], 0) : 0
  const cos = (now: readonly number[]) => (
    <Rule now={now}>
      <M c={0}>cos</M> ={' '}
      <Frac
        top={
          <M c={1}>
            Σ Q × D
          </M>
        }
        under={
          <M c={2}>
            |Q| × |D|
          </M>
        }
      />
    </Rule>
  )
  const looks: Look[] = [
    {
      name: '숫자로 적기',
      title: '질문과 조각을 숫자로 적어요',
      sub: '내 글에서 자주 함께 나오는 낱말끼리 묶어 번호를 붙이고, 번호마다 얼마나 관계있는지 적어요.',
      body: shown((v, piece, data) => (
        <>
          <Asked data={data} />
          <ul className="lab-legend">
            <li>
              <i className="lab-key" style={{ background: 'var(--lab-g0)' }} />
              질문
            </li>
            <li>
              <i className="lab-key" style={{ background: 'var(--lab-g1)' }} />
              {nameOf(piece)}
            </li>
          </ul>
          <Twins question={v.question_numbers} piece={piece.numbers} />
        </>
      )),
      say: '같은 번호의 두 막대가 같은 쪽으로 뻗어 있으면, 그 번호에서는 뜻이 통한다는 말이에요.',
    },
    {
      name: '숫자의 뜻',
      title: '큰 숫자는 이런 낱말과 관계있어요',
      sub: '질문에서 가장 큰 숫자 세 개만 골라 봤어요.',
      body: shown((v) => (
        <ul className="lab-axes">
          {v.axes.map((axis) => (
            <li key={axis.number}>
              <b>{axis.number + 1}번 숫자</b>
              <span>{axis.words.length ? axis.words.map((w) => `${w}…`).join(', ') : '딱 떨어지는 낱말이 없어요'}</span>
            </li>
          ))}
        </ul>
      )),
      say: '낱말의 앞 두 글자만 적었어요. 사람이 이름 붙인 것이 아니라 계산으로 나온 묶음이라, 어색한 것도 있어요.',
    },
    {
      name: '화살표로 보기',
      title: '두 화살표가 같은 쪽을 보는지 재요',
      sub: '숫자 묶음 하나는 화살표 하나로 볼 수 있어요. 같은 쪽을 볼수록 뜻이 가까워요.',
      value: it && num(it.meaning_raw, 2),
      body: shown((_, piece) => (
        <div className="lab-one-angle">
          <Angle one="질문" two="조각" value={piece.meaning_raw} tone="lab-text-fast" />
        </div>
      )),
      say: '똑같은 쪽이면 1, 아무 상관이 없으면 0이에요.',
    },
    {
      name: '곱해서 더하기',
      title: '같은 번호끼리 곱해서 모두 더해요',
      sub: '둘 다 크고 방향이 같으면 큰 수가 나와요.',
      value: num(dot),
      body: shown((v, piece) => {
        const [q, d] = [v.question_numbers, piece.numbers]
        // The two pairs that count most are written out.
        const top = q.map((_, k) => k).sort((x, y) => Math.abs(q[y] * d[y]) - Math.abs(q[x] * d[x])).slice(0, 2).sort((x, y) => x - y)
        const rest = dot - top.reduce((sum, k) => sum + q[k] * d[k], 0)
        return (
          <>
            {cos([1])}
            <ol className="lab-lines">
              {top.map((k, i) => (
                <Step key={k} no={i + 1} what={`${k + 1}번 숫자끼리 곱해요`} calc={`${bracketed(q[k])} × ${bracketed(d[k])}`} result={num(q[k] * d[k])} />
              ))}
              {q.length > top.length && <Step no={top.length + 1} what={`나머지 ${q.length - top.length}개도 똑같이 곱해서 더해요`} calc="…" result={num(rest)} />}
              <Step no={top.length + (q.length > top.length ? 2 : 1)} what="모두 더해요" calc={[...top.map((k) => bracketed(q[k] * d[k])), ...(q.length > top.length ? [bracketed(rest)] : [])].join(' + ')} result={num(dot)} />
            </ol>
          </>
        )
      }),
      say: (
        <>
          <b>Q</b>는 질문의 숫자, <b>D</b>는 조각의 숫자, <b>Σ(시그마)</b>는 ‘모두 더하기’라는 뜻이에요.
        </>
      ),
    },
    {
      name: '길이로 나누기',
      title: '화살표의 길이로 나누면 끝이에요',
      sub: '글이 길고 짧은 것은 빼고, 방향만 견주려는 거예요.',
      value: it && num(it.meaning_raw),
      body: shown((v, piece) => {
        const [a, b] = [lengthOf(v.question_numbers), lengthOf(piece.numbers)]
        return (
          <>
            {cos([2])}
            <ol className="lab-lines">
              <Step no={1} what="질문 화살표의 길이" calc="제곱해서 모두 더하고 √" result={num(a)} />
              <Step no={2} what="조각 화살표의 길이" calc="제곱해서 모두 더하고 √" result={num(b)} />
              <Step no={3} what="앞에서 더한 값을 두 길이로 나눠요" calc={`${num(dot)} ÷ (${num(a)} × ${num(b)})`} result={num(piece.meaning_raw)} />
            </ol>
          </>
        )
      }),
      say: '이 값의 이름은 코사인(cos)이에요. 1에 가까울수록 뜻이 가까워요.',
    },
  ]
  return <Aside part="meaning" side="why" from={1} name="뜻이 가까운지 어떻게 아나요?" looks={looks} after={{ label: '이제 정하기', to: tunePath('meaning', 2) }} />
}

/** Two rows of numbers as bars beside each other, up from the line or down from it. */
function Twins({ question, piece }: { question: readonly number[]; piece: readonly number[] }) {
  const [ref, width] = useWidth()
  const height = useTall(210, 440) - 20
  const top = Math.max(1e-9, ...[...question, ...piece].map(Math.abs))
  const room = width / question.length
  const bar = Math.min(16, room * 0.36)
  const box = (value: number) => ({ y: value > 0 ? height / 2 - (value / top) * (height / 2 - 8) : height / 2, height: (Math.abs(value) / top) * (height / 2 - 8) })
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={height} role="img" aria-label={`질문과 조각의 숫자 ${question.length}쌍을 나란히 그린 막대. 같은 번호에서 같은 쪽으로 뻗을수록 뜻이 비슷합니다.`}>
        {question.map((value, i) => (
          <g key={i} transform={`translate(${room * (i + 0.5)} 0)`}>
            <rect className="lab-twin lab-g0" x={-bar - 0.5} width={bar} {...box(value)} />
            <rect className="lab-twin lab-g1" x={0.5} width={bar} {...box(piece[i] ?? 0)} />
          </g>
        ))}
        <line className="lab-axis" x1={0} x2={width} y1={height / 2} y2={height / 2} />
      </svg>
    </div>
  )
}

// ---- how the two scores are mixed ----

export function MeaningMore() {
  const { recipe } = useRecipe()
  const tried = useMeaning(recipe)
  const view = tried.data && trialOf(tried.data)
  const first = view?.ranked[0]
  const share = recipe.meaning.share / 100
  const shown = (body: (view: LabView, data: LabTry) => ReactNode) => <Numbers of={tried}>{(data) => (pieceOf(trialOf(data)) ? body(trialOf(data), data) : <NoNumbers data={data} />)}</Numbers>
  const looks: Look[] = [
    {
      name: '점수 맞추기',
      title: '두 점수를 0부터 1까지로 맞춰요',
      sub: '낱말 점수는 10점을 넘기도 하고 뜻 점수는 1을 넘지 않아요. 그대로 더하면 낱말만 이겨요.',
      body: shown((v) => (
        <table className="lab-table">
          <thead>
            <tr>
              <th scope="col">조각</th>
              <th scope="col">낱말 점수</th>
              <th scope="col">맞추면</th>
              <th scope="col">뜻 점수</th>
              <th scope="col">맞추면</th>
            </tr>
          </thead>
          <tbody>
            {v.ranked.slice(0, 5).map((p, i) => (
              <tr key={p.id} className={i === 0 ? 'lab-changed' : undefined}>
                <th scope="row">{nameOf(p)}</th>
                <td>{num(p.words_raw, 2)}</td>
                <td>
                  <b>{num(p.words, 2)}</b>
                </td>
                <td>{num(p.meaning_raw, 2)}</td>
                <td>
                  <b>{num(p.meaning, 2)}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )),
      say: '후보 가운데 가장 좋은 점수를 1, 가장 나쁜 점수를 0으로 놓고, 나머지는 그 사이에 줄 세웁니다.',
    },
    {
      name: '섞기',
      title: '정한 비중만큼 곱해서 더해요',
      sub: first && `1등인 ‘${nameOf(first)}’으로 계산해 볼게요.`,
      value: first && num(first.mixed),
      body: shown((v) => {
        const p = v.ranked[0]
        const s = v.recipe.meaning.share / 100
        return (
          <>
            <Rule>
              점수 = (1 − <M c={3}>s</M>) × <M c={4}>낱말</M> + <M c={3}>s</M> × <M c={5}>뜻</M>
            </Rule>
            <ol className="lab-lines">
              <Step no={1} what="낱말의 몫" calc={`(1 − ${num(s, 2)}) × ${num(p.words)}`} result={num((1 - s) * p.words)} />
              <Step no={2} what="뜻의 몫" calc={`${num(s, 2)} × ${num(p.meaning)}`} result={num(s * p.meaning)} />
              <Step no={3} what="더하면 점수" calc={`${num((1 - s) * p.words)} + ${num(s * p.meaning)}`} result={num(p.mixed)} />
            </ol>
          </>
        )
      }),
      say: (
        <>
          <b>s</b>는 뜻의 비중이에요. 지금 고른 값은 {num(share, 2)}, 곧 {recipe.meaning.share}%입니다.
        </>
      ),
    },
    {
      name: '밀어 보기',
      title: '비중을 밀면 순위가 이렇게 바뀌어요',
      sub: '선 하나가 글 조각 하나예요. 맨 위에 있는 선이 1등입니다.',
      controls: <Share />,
      body: shown((v) => <Lines view={v} share={recipe.meaning.share} />),
      say: view && <Turn view={view} share={recipe.meaning.share} />,
    },
  ]
  return <Aside part="meaning" side="more" from={2} looks={looks} after={{ label: '알겠어요', to: tunePath('meaning', 2) }} />
}

/** How much each of the two counts: both shares stand above the slider. */
export function Share() {
  const { recipe, change } = useRecipe()
  const id = useId()
  const { share } = recipe.meaning
  return (
    <div className="lab-knob lab-share">
      <div className="lab-share-head">
        <label htmlFor={id}>
          <span>똑같은 낱말</span>
          <b>{100 - share}%</b>
          <span className="sr-only">과 비슷한 뜻의 비중</span>
        </label>
        <span aria-hidden="true">
          <span>비슷한 뜻</span>
          <b className="lab-blue">{share}%</b>
        </span>
      </div>
      <div className="lab-range">
        <i aria-hidden="true" style={{ '--at': START.meaning.share / 100 } as CSSProperties} />
        <input id={id} type="range" min={0} max={100} step={5} value={share} aria-valuetext={`똑같은 낱말 ${100 - share}%, 비슷한 뜻 ${share}%`} onChange={(e) => change('share', Number(e.target.value))} />
      </div>
      <p className="lab-hint">회색 눈금은 기본 값(뜻 {START.meaning.share}%)이에요</p>
    </div>
  )
}

const DRAWN = 5
/** Those that are first anywhere, then the best at the chosen share. */
function drawn(pool: LabView['pool'], share: number): number[] {
  const firsts = [ranksAt(pool, 0)[0], ...turnsOf(pool).map((t) => t.to)].filter((at) => at !== undefined)
  return [...new Set([...firsts, ...ranksAt(pool, share)])].slice(0, DRAWN)
}
const short = (piece: { name: string; number: number }) => `${piece.name.length > 11 ? `${piece.name.slice(0, 10)}…` : piece.name} ${piece.number}번째`

function Lines({ view, share }: { view: LabView; share: number }) {
  const { pool } = view
  const height = useTall(280, 520)
  const pieces = drawn(pool, share)
  const first = ranksAt(pool, share)[0]
  return (
    <Chart
      label={`비슷한 뜻의 비중에 따른 조각의 점수. ${pieces.map((at) => `${nameOf(pool[at])}: 뜻 0%에서 ${(mixedOf(pool[at], 0) * 100).toFixed(0)}점, 100%에서 ${(mixedOf(pool[at], 100) * 100).toFixed(0)}점`).join('. ')}.`}
      lines={pieces.map((at, i) => ({ xs: [0, 100], ys: [mixedOf(pool[at], 0) * 100, mixedOf(pool[at], 100) * 100], tone: `lab-g${i}`, thick: at === first, name: short(pool[at]) }))}
      x={[0, 100]}
      y={[0, 100]}
      xTicks={[0, 25, 50, 75, 100].map((v) => [v, `${v}%`] as const)}
      yTicks={[0, 25, 50, 75, 100].map((v) => [v, String(v)] as const)}
      xName="비슷한 뜻의 비중"
      height={height}
      names={250}
      mark={share}
      spots={[
        ...pieces.map((at, i) => ({ x: share, y: mixedOf(pool[at], share) * 100, tone: `lab-g${i}` })),
        ...turnsOf(pool)
          .slice(0, 2)
          .map((t) => ({ x: t.share, y: mixedOf(pool[t.to], t.share) * 100, tone: 'lab-tone-ink lab-spot--ring', text: `뜻 ${t.share}%에서 1등이 바뀜`, dy: 34, anchor: t.share < 30 ? ('start' as const) : t.share > 70 ? ('end' as const) : ('middle' as const) })),
      ]}
    />
  )
}

export function Turn({ view, share }: { view: LabView; share: number }) {
  const turn = turnFor(view.pool, share)
  if (!turn) {
    return (
      <>
        이 질문에서는 뜻의 비중을 끝까지 올려도 <b>1등이 그대로</b>예요.
      </>
    )
  }
  return (
    <>
      뜻의 비중이 <b>{turn.share}%가 되면</b> {quoted(nameOf(view.pool[turn.to]), '이')} 1등이 됩니다. 지금 고른 값은 {share}%라서 {share >= turn.share ? '바뀌었어요.' : '아직 그대로예요.'}
    </>
  )
}

// ---- by their numbers ----

export function MeaningKnobs() {
  const { recipe } = useRecipe()
  const before = useMeaning(withShare(recipe, START.meaning.share))
  const tried = useMeaning(recipe)
  const looks: Look[] = [
    {
      name: '낱말과 뜻의 비중',
      title: '낱말과 뜻을 얼마씩 섞을까요?',
      controls: <Share />,
      body: <Numbers of={pairOf(before, tried)}>{(both) => <Two {...both} titles={['기본 값', '바꾸면']} />}</Numbers>,
      say: '왼쪽으로 밀면 글자가 똑같은 조각이, 오른쪽으로 밀면 뜻이 가까운 조각이 올라와요.',
    },
    {
      name: '숫자의 개수',
      title: '뜻을 숫자 몇 개로 적을까요?',
      controls: <KnobControl name="numbers" hint={idle('numbers', recipe) ?? '많으면 자세히 적지만, 글이 적을 때는 오히려 헷갈려요'} />,
      body: (
        <Numbers of={tried}>
          {(data) => {
            const view = trialOf(data)
            const piece = pieceOf(view)
            if (!piece) return <NoNumbers data={data} />
            return (
              <>
                <h2 className="lab-picture-head">
                  지금은 숫자 <span className="lab-blue">{view.question_numbers.length}개</span>로 적었어요{' '}
                  {view.question_numbers.length < view.recipe.meaning.numbers && <small>조각이 적어서 {view.recipe.meaning.numbers}개를 다 쓰지 못했어요</small>}
                </h2>
                <Twins question={view.question_numbers} piece={piece.numbers} />
              </>
            )
          }}
        </Numbers>
      ),
      say: '파란 막대는 질문, 주황 막대는 1등 조각이에요.',
    },
  ]
  return <Aside part="meaning" side="knobs" from={2} looks={looks} after={{ label: '이 값으로 시험하기', to: tunePath('meaning', 3) }} />
}

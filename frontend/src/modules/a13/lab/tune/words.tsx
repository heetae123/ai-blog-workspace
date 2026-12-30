// 2 the score of the words (BM25): what it is, how much a repeated word counts, and its formula one part at a time.
import { useState, type ReactNode } from 'react'
import { Choice, Say } from '../controls'
import { grouped, num } from '../format'
import { useTall } from '../hooks'
import type { Look } from '../Looks'
import { Chart } from '../pictures/Chart'
import { Frac, M, Rule, Step, Symbols } from '../screens/math'
import { quoted } from '../words'
import { useTry, type LabPiece, type LabTry, type LabView } from './data'
import { nameOf, tint, trialOf, worth } from './mix'
import { Asked, KnobControl, Numbers, Options } from './parts'
import { Found, PieceText, QuestionWords } from './pieces'
import { changesOf, START, useRecipe, type Recipe } from './recipe'
import { Aside, Main } from './TuneFlow'
import { useTrial } from './useTrial'
import { sidePath, tunePath } from './views'

const isNew = (recipe: Recipe) => changesOf(recipe).some((k) => k.part === 'words')
/** The pieces that have a word of the question, the best by their words first. */
const byWords = (view: LabView) => view.ranked.filter((p) => p.words_raw > 0).sort((a, b) => b.words_raw - a.words_raw)

export function Words() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const trial = useTrial('words')
  const often = (words: Recipe['words']) => worth(MANY, 1, words).toFixed(2)
  const looks: Look[] = [
    {
      name: '보기',
      title: '질문과 같은 낱말이 있는지 세요',
      sub: '같은 낱말이 많이 든 조각일수록 점수가 높아요.',
      body: <Numbers of={tried}>{(data) => <Counted data={data} view={trialOf(data)} />}</Numbers>,
      why: { label: '점수는 어떻게 매기나요?', to: sidePath('words', 'why') },
    },
    {
      name: '정하기',
      title: '같은 낱말이 또 나오면 점수를 더 줄까요?',
      sub: '낱말이 여러 번 나온 조각에 점수를 얼마나 줄지 정합니다.',
      controls: <Options part="words" />,
      body: <Often words={recipe.words} />,
      say: isNew(recipe) ? (
        <>
          <b>{MANY}번 나온 조각의 점수</b>가 {often(START.words)}점에서 {often(recipe.words)}점으로 바뀌어요.
        </>
      ) : (
        <>
          <b>기본 값</b>이에요. 처음 몇 번만 점수가 크게 올라서, 같은 말만 되풀이한 글이 1등이 되지 않아요.
        </>
      ),
      next: { label: '이렇게 세기', to: tunePath('words', 3) },
    },
    trial,
  ]
  return <Main part="words" looks={looks} />
}

// ---- pictures ----

const CLIPPED = 2

/** The question, and two pieces: one with much of it and one with little. */
export function Counted({ data, view }: { data: LabTry; view: LabView }) {
  const pieces = byWords(view)
  const two = pieces.length > CLIPPED ? [pieces[0], pieces[Math.min(3, pieces.length - 1)]] : pieces
  return (
    <>
      <Asked data={data} />
      <Found data={data} view={view}>
        {() =>
          two.length === 0 ? (
            <Say warn>질문과 같은 낱말이 든 조각이 없어요. 위에서 다른 질문을 적어 보세요.</Say>
          ) : (
            <>
              <QuestionWords data={data} />
              <div className="lab-row lab-counted">
                {two.map((piece, i) => (
                  <section key={piece.id} className={i === 0 ? 'lab-places lab-places--new' : 'lab-places'}>
                    <h2>
                      {pieces.indexOf(piece) + 1}등 <span className="lab-blue">{num(piece.words_raw, 1)}점</span>
                      <small>{nameOf(piece)}</small>
                    </h2>
                    <PieceText piece={piece} />
                  </section>
                ))}
              </div>
            </>
          )
        }
      </Found>
    </>
  )
}

const MANY = 10
const TIMES = [1, 2, 3, 5, MANY]
const TOP = worth(MANY, 1, { repeat: 3, length: 0.75 })

/** What a piece gets for a word that stands in it once, twice, …, ten times. */
function Often({ words }: { words: Recipe['words'] }) {
  return (
    <ul className="lab-often">
      {TIMES.map((times) => {
        const value = worth(times, 1, words)
        return (
          <li key={times}>
            <span>{times}번 나옴</span>
            <span className="lab-meter" aria-hidden="true">
              <i style={{ width: `${(value / TOP) * 100}%` }} />
            </span>
            <b>{value.toFixed(2)}점</b>
          </li>
        )
      })}
    </ul>
  )
}

// ---- by their numbers ----

const MORE = Array.from({ length: 41 }, (_, i) => i / 4)
const LONG = Array.from({ length: 31 }, (_, i) => 0.25 + i / 8)
const LONGEST = 4

/** The line of now, and that of the settings on trial. */
function Curves({ xs, of, x, y, xTicks, xName, label }: { xs: readonly number[]; of: (x: number, words: Recipe['words']) => number; x: [number, number]; y: [number, number]; xTicks: number[]; xName: string; label: string }) {
  const { recipe } = useRecipe()
  const height = useTall(260, 520)
  const end = (words: Recipe['words']) => of(xs[xs.length - 1], words).toFixed(2)
  const mine = isNew(recipe)
  return (
    <Chart
      label={`${label} 기본 값은 ${end(START.words)}점${mine ? `, 바꾸면 ${end(recipe.words)}점` : ''}.`}
      lines={[
        { xs, ys: xs.map((v) => of(v, START.words)), tone: 'lab-tone-other', thick: !mine, name: `기본 값 ${end(START.words)}점` },
        ...(mine ? [{ xs, ys: xs.map((v) => of(v, recipe.words)), tone: 'lab-tone-base', thick: true, name: `바꾸면 ${end(recipe.words)}점` }] : []),
      ]}
      x={x}
      y={y}
      xTicks={xTicks.map((v) => [v, String(v)] as const)}
      yTicks={[0, 1, 2, 3].filter((v) => v <= y[1]).map((v) => [v, `${v}점`] as const)}
      xName={xName}
      height={height}
      names={140}
    />
  )
}

export function WordsKnobs() {
  const { recipe } = useRecipe()
  const looks: Look[] = [
    {
      name: '여러 번 나오면',
      title: '여러 번 나오면 점수를 얼마나 더 줄까요?',
      controls: <KnobControl name="repeat" hint="0이면 한 번 나온 것과 열 번 나온 것이 같아요" />,
      body: <Curves xs={MORE} of={(times, words) => worth(times, 1, words)} x={[0, MANY]} y={[0, 3.2]} xTicks={[0, 2, 4, 6, 8, 10]} xName="조각 안에 낱말이 나온 횟수(번)" label="낱말이 10번 나온 조각의 점수." />,
      say: '처음 몇 번은 크게 오르고 그 뒤로는 조금씩만 올라요. 값이 클수록 끝까지 많이 오릅니다.',
    },
    {
      name: '긴 조각이면',
      title: '긴 조각은 점수를 깎을까요?',
      controls: <KnobControl name="length" hint="0이면 길이를 보지 않아요" />,
      body: <Curves xs={LONG} of={(long, words) => worth(1, long, words)} x={[0, LONGEST]} y={[0, 2.4]} xTicks={[0, 1, 2, 3, 4]} xName="보통 길이의 몇 배인가(배)" label="보통보다 4배 긴 조각의 점수." />,
      say: recipe.words.repeat === 0 ? '지금은 ‘여러 번 나오면’이 0이라서, 이 값을 바꿔도 점수가 같아요.' : '긴 조각에는 아무 낱말이나 들어 있기 쉬워요. 그래서 길수록 점수를 깎습니다.',
    },
  ]
  return <Aside part="words" side="knobs" from={2} looks={looks} after={{ label: '이 값으로 시험하기', to: tunePath('words', 3) }} />
}

// ---- the formula, one part at a time ----

interface Worked {
  piece: LabPiece
  term: LabPiece['terms'][number]
  view: LabView
  k1: number
  b: number
  long: number // the length of the piece over the mean one
  heavy: number // k1 times how much the length counts
  times: number // what the number of times is worth
}
function workedOf(data: LabTry, token: string | undefined): Worked | undefined {
  const view = trialOf(data)
  const piece = byWords(view).find((p) => p.terms.length > 0)
  if (!piece) return undefined
  const term = piece.terms.find((t) => t.token === token) ?? piece.terms.reduce((best, t) => (t.score > best.score ? t : best))
  const { repeat: k1, length: b } = view.recipe.words
  const long = piece.tokens / view.mean_tokens
  const heavy = k1 * (1 - b + b * long)
  return { piece, term, view, k1, b, long, heavy, times: (term.times * (k1 + 1)) / (term.times + heavy) }
}

/** The formula with the parts that are known filled in, and the one that this screen is about framed. */
function Strip({ of, at }: { of: Worked; at: 'rarity' | 'long' | 'times' | 'score' }) {
  const order = ['rarity', 'long', 'times', 'score']
  const isDone = (part: string) => order.indexOf(part) < order.indexOf(at)
  const chip = (part: string) => (part === at ? 'lab-chip lab-chip--now' : isDone(part) ? 'lab-chip lab-chip--done' : 'lab-chip')
  return (
    <div className="lab-strip">
      <span className={chip('rarity')}>
        드문 정도 <b>{isDone('rarity') ? num(of.term.rarity) : '?'}</b>
      </span>
      <b aria-label="곱하기">×</b>
      {isDone('times') ? (
        <span className={chip('times')}>
          나온 만큼 <b>{num(of.times)}</b>
        </span>
      ) : (
        <span className={at === 'times' ? chip('times') : 'lab-chip'}>
          <Frac
            top={<>나온 횟수 × {num(of.k1 + 1, 1)}</>}
            under={
              <>
                나온 횟수 + <span className={at === 'long' ? 'lab-chip-now' : undefined}>긴 정도{isDone('long') ? ` ${num(of.heavy)}` : ''}</span>
              </>
            }
          />
        </span>
      )}
      <b aria-label="는">=</b>
      <span className={at === 'score' ? chip('score') : 'lab-chip lab-chip--open'}>
        점수 <b>{at === 'score' ? num(of.term.score) : '?'}</b>
      </span>
    </div>
  )
}

export function WordsWhy() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const [token, setToken] = useState<string>()
  const it = tried.data && workedOf(tried.data, token)
  /** The screens need a piece with a word of the question. */
  const shown = (body: (of: Worked, data: LabTry) => ReactNode) => (
    <Numbers of={tried}>
      {(data) => {
        const of = workedOf(data, token)
        return of ? (
          body(of, data)
        ) : (
          <>
            <Asked data={data} />
            <Say warn>이 질문과 같은 낱말이 든 조각이 없어서 계산할 것이 없어요. 다른 질문을 적어 보세요.</Say>
          </>
        )
      }}
    </Numbers>
  )
  const none = it ? it.view.n_pieces - it.term.in_pieces + 0.5 : 0
  const share = it ? none / (it.term.in_pieces + 0.5) : 0
  const looks: Look[] = [
    {
      name: '낱말을 토막 내기',
      title: '질문을 작은 토막으로 잘라요',
      sub: '한국어는 ‘콩이’, ‘콩이는’처럼 뒤에 다른 말이 붙어서, 통째로 견주면 놓쳐요.',
      body: shown((of, data) => (
        <>
          <Asked data={data} />
          <QuestionWords data={data} parts />
          <div className="lab-follow">
            <Choice label="점수를 끝까지 따라가 볼 토막" value={of.term.token} options={of.piece.terms.map((t) => [t.token, `‘${t.token}’`] as const)} onChange={setToken} />
          </div>
        </>
      )),
      say: it && (
        <>
          <b>{nameOf(it.piece)}</b>에서 {quoted(it.term.token, '이')} 몇 점을 받는지 한 줄씩 구해 볼게요.
        </>
      ),
    },
    {
      name: '드문 낱말인가',
      title: `${it ? quoted(it.term.token, '은') : '이 낱말은'} 드문 낱말인가요?`,
      sub: '모든 조각에 나오는 낱말은 도움이 안 돼요. 몇 군데에만 나오는 낱말이 진짜 힌트예요.',
      value: it && num(it.term.rarity),
      body: shown((of) => (
        <>
          <Strip of={of} at="rarity" />
          <ol className="lab-lines">
            <Step no={1} what={`${grouped(of.view.n_pieces)}조각 가운데 ${of.term.in_pieces}조각에만 있어요. 없는 쪽을 세면`} calc={`${of.view.n_pieces} − ${of.term.in_pieces} + 0.5`} result={num(none, 1)} />
            <Step no={2} what="있는 쪽으로 나눠요" calc={`${num(none, 1)} ÷ (${of.term.in_pieces} + 0.5)`} result={num(share)} />
            <Step no={3} what="1을 더하고, ln으로 작게 줄여요" calc={`ln(1 + ${num(share)})`} result={num(of.term.rarity)} />
          </ol>
        </>
      )),
      say: 'ln은 큰 수를 작게 줄여 주는 계산이에요. 100배 드물다고 점수까지 100배가 되지 않게 해요.',
    },
    {
      name: '긴 조각인가',
      title: '이 조각은 긴 편인가요?',
      sub: '긴 조각에는 아무 낱말이나 들어 있기 쉬워서, 길면 점수를 깎아요.',
      value: it && num(it.heavy),
      body: shown((of) => (
        <>
          <Strip of={of} at="long" />
          <ol className="lab-lines">
            <Step no={1} what="조각들의 보통 길이와 견줘요 (토막 수)" calc={`${of.piece.tokens} ÷ ${num(of.view.mean_tokens, 1)}`} result={`${num(of.long)}배`} />
            <Step no={2} what={`길이를 ${num(of.b, 2)}만큼만 셈에 넣어요`} calc={`1 − ${num(of.b, 2)} + ${num(of.b, 2)} × ${num(of.long)}`} result={num(1 - of.b + of.b * of.long)} />
            <Step no={3} what={`‘여러 번 나오면 더 줄까’의 값(${num(of.k1, 1)})을 곱해요`} calc={`${num(of.k1, 1)} × ${num(1 - of.b + of.b * of.long)}`} result={num(of.heavy)} />
          </ol>
        </>
      )),
      say: it && (it.long > 1 ? '보통보다 긴 조각이라 점수가 조금 깎여요.' : '보통보다 짧은 조각이라 점수가 덜 깎여요.'),
    },
    {
      name: '몇 번 나왔나',
      title: `${it ? quoted(it.term.token, '은') : '이 낱말은'} 이 조각에 몇 번 나왔나요?`,
      sub: '여러 번 나올수록 점수가 커져요. 다만 끝없이 커지지는 않습니다.',
      value: it && num(it.times),
      body: shown((of) => (
        <>
          <Strip of={of} at="times" />
          <ol className="lab-lines">
            <Step no={1} what={`‘${of.term.token}’ 토막은 ${of.term.times}번 나왔어요`} calc={`${of.term.times} × ${num(of.k1 + 1, 1)}`} result={num(of.term.times * (of.k1 + 1), 1)} />
            <Step no={2} what="앞에서 구한 긴 정도를 더해요" calc={`${of.term.times} + ${num(of.heavy)}`} result={num(of.term.times + of.heavy)} />
            <Step no={3} what="위를 아래로 나눠요" calc={`${num(of.term.times * (of.k1 + 1), 1)} ÷ ${num(of.term.times + of.heavy)}`} result={num(of.times)} />
          </ol>
        </>
      )),
    },
    {
      name: '곱하면 점수',
      title: it ? `곱하면 ${num(it.term.score, 2)}점이에요` : '곱하면 점수예요',
      sub: '드물수록, 많이 나올수록, 조각이 짧을수록 점수가 높아요.',
      value: it && `${num(it.term.score)}점`,
      body: shown((of) => (
        <>
          <Strip of={of} at="score" />
          <ol className="lab-lines">
            <Step no={1} what="드문 정도와 나온 만큼을 곱해요" calc={`${num(of.term.rarity)} × ${num(of.times)}`} result={num(of.term.rarity * of.times)} />
            {of.term.asked > 1 && <Step no={2} what={`질문에 ${of.term.asked}번 나오니 그만큼 곱해요`} calc={`${num(of.term.rarity * of.times)} × ${of.term.asked}`} result={num(of.term.score)} />}
          </ol>
        </>
      )),
      say: '셋째 자리까지만 적어서, 계산기로 하면 끝자리가 1쯤 다를 수 있어요.',
    },
    {
      name: '기호로 적으면',
      title: '책에는 이렇게 적혀 있어요',
      sub: (
        <>
          이름은 <span lang="en">BM25</span>예요. 방금 한 계산을 기호로 짧게 적은 거예요.
        </>
      ),
      body: shown((of) => (
        <>
          <Rule>
            <M c={0}>idf</M> ×{' '}
            <Frac
              top={
                <>
                  <M c={1}>tf</M> × (<M c={2}>k₁</M> + 1)
                </>
              }
              under={
                <>
                  <M c={1}>tf</M> + <M c={2}>k₁</M> × (1 − <M c={3}>b</M> + <M c={3}>b</M> × <M c={4}>L</M>)
                </>
              }
            />
          </Rule>
          <Symbols
            rows={[
              ['idf', 0, '드문 정도. 적은 조각에만 있는 낱말일수록 커요', num(of.term.rarity, 2)],
              ['tf', 1, '이 조각에 나온 횟수', `${of.term.times}번`],
              ['k₁', 2, '여러 번 나오면 얼마나 더 줄지. 내가 고르는 값', num(of.k1, 1)],
              ['b', 3, '긴 조각을 얼마나 깎을지. 내가 고르는 값', num(of.b, 2)],
              ['L', 4, '이 조각의 길이 ÷ 조각들의 보통 길이', num(of.long, 2)],
            ]}
          />
        </>
      )),
    },
    {
      name: '모두 더하기',
      title: it ? `모두 더하면 이 조각은 ${num(it.piece.words_raw, 2)}점이에요` : '모두 더하면 조각의 점수예요',
      sub: '토막마다 똑같이 구해서 더해요. 가장 높은 조각이 1등입니다.',
      value: it && `${num(it.piece.words_raw, 2)}점`,
      body: shown((of) => <Terms view={of.view} piece={of.piece} chosen={of.term.token} />),
    },
  ]
  return <Aside part="words" side="why" from={1} name="점수는 어떻게 매기나요?" looks={looks} after={{ label: '이제 정하기', to: tunePath('words', 2) }} />
}

function Terms({ view, piece, chosen }: { view: LabView; piece: LabPiece; chosen: string }) {
  return (
    <table className="lab-table">
      <thead>
        <tr>
          <th scope="col">토막</th>
          <th scope="col">이 조각에</th>
          <th scope="col">모두 {grouped(view.n_pieces)}조각 중</th>
          <th scope="col">드문 정도</th>
          <th scope="col">점수</th>
        </tr>
      </thead>
      <tbody>
        {piece.terms.map((term) => (
          <tr key={term.token} className={term.token === chosen ? 'lab-changed' : undefined}>
            <th scope="row">
              <span className={`lab-token ${tint(term.word)}`}>{term.token}</span>
            </th>
            <td>{term.times}번</td>
            <td>{grouped(term.in_pieces)}조각에</td>
            <td>{num(term.rarity, 2)}</td>
            <td>{num(term.score, 2)}</td>
          </tr>
        ))}
        <tr className="lab-total">
          <th scope="row">더하면</th>
          <td colSpan={4}>{num(piece.words_raw, 2)}점</td>
        </tr>
      </tbody>
    </table>
  )
}

// 5 how the AI writes: how freely it picks the next word, and how much it can read. The chances are real ones of the AI
// of the workspace (nextword.json).
import { useState } from 'react'
import { Choice } from '../controls'
import { grouped, num, percent } from '../format'
import { useTall } from '../hooks'
import type { Look } from '../Looks'
import stored from '../nextword.json'
import { Chart } from '../pictures/Chart'
import { Frac, M, Rule, Step, Symbols } from '../screens/math'
import { useTry, type LabTry, type LabView } from './data'
import { freed, givenOf, linesOf, trialOf } from './mix'
import { OPTIONS } from './options'
import { KnobControl, Numbers, Options, Source } from './parts'
import { START, useRecipe } from './recipe'
import { afterOf } from './stops'
import { Compared, Marked } from './trial'
import { Aside, Main } from './TuneFlow'
import { sidePath, tunePath, verdictOf } from './views'

const EXAMPLES = stored.examples
/** With which the right answer begins ("2주에 한 번"; "다섯 권", "5권"). */
const RIGHT = [['2', '격'], ['5', '다']] as const
/** Letters of Korean to a token of this AI, measured with the example texts on 2026-12-30: 1.46 to 1.69. */
const LETTERS_PER_TOKEN = 1.6
const MOST = 1.5
type Given = 'with' | 'without'

const chancesOf = (next: readonly (readonly (string | number)[])[]) => next.map(([, log]) => Math.exp(Number(log)))
const wordsOf = (next: readonly (readonly (string | number)[])[]) => next.map(([text]) => String(text))
/** How likely the answer begins right. */
function rightAt(which: number, given: Given, freedom: number): number {
  const { next } = EXAMPLES[which][given]
  const words = wordsOf(next)
  return freed(chancesOf(next), freedom).reduce((sum, p, i) => sum + ((RIGHT[which] as readonly string[]).includes(words[i]) ? p : 0), 0)
}

const chanceText = (p: number) => (p === 0 || p === 1 ? percent(p, 0) : p < 0.0005 ? '거의 0' : percent(p))
const freeText = (freedom: number) => (freedom === 0 ? '0' : freedom.toFixed(1))

const Measured = () => (
  <p className="lab-small">
    이 워크스페이스가 쓰는 AI({stored.model})에게 직접 물어서 잰 진짜 확률이에요. 가장 그럴듯한 말 12개로만 계산해서, 끝자리는 실제와 조금 다를 수 있어요.
  </p>
)

export function Answer() {
  const { recipe, reset } = useRecipe()
  const { freedom } = recipe.answer
  const [draw, setDraw] = useState(1)
  const isNew = freedom !== START.answer.freedom
  const often = (f: number) => Math.round(rightAt(0, 'with', f) * 100)
  const [was, is] = [often(START.answer.freedom), often(freedom)]
  const sure = freed(chancesOf(EXAMPLES[0].without.next), freedom)[0] // of the first word, without a piece
  const { options } = OPTIONS.answer
  const kind = verdictOf(is, was)
  const after = afterOf('answer')
  const looks: Look[] = [
    {
      name: '보기',
      title: 'AI는 다음에 올 말을 하나씩 골라요',
      sub: '고른 조각을 읽고, 다음 말마다 얼마나 그럴듯한지 확률을 매깁니다.',
      body: (
        <>
          <p className="lab-quiz">“{EXAMPLES[0].question}”</p>
          <NextWord given="with" />
          <Measured />
        </>
      ),
      say: '가장 그럴듯한 말을 골라 붙이고, 처음부터 다시 읽고, 또 다음 말을 골라요. 그렇게 한 문장이 됩니다.',
      why: { label: '답은 어떻게 만들어지나요?', to: sidePath('answer', 'why') },
    },
    {
      name: '정하기',
      title: '답을 얼마나 자유롭게 쓰게 할까요?',
      sub: '자유롭게 할수록 1등이 아닌 말도 가끔 고릅니다.',
      controls: <Options part="answer" />,
      body: (
        <>
          <Draws freedom={freedom} seed={draw} />
          <button type="button" className="lab-small-button" onClick={() => setDraw(draw + 1)}>
            {DRAWS}번씩 다시 물어보기
          </button>
          <Measured />
        </>
      ),
      say:
        freedom === 0 ? (
          <>
            <b>내 글에서 사실을 찾을 때는 이 값이 좋아요.</b> 같은 질문에는 늘 같은 말로 시작합니다.
          </>
        ) : (
          <>
            조각을 받으면 거의 흔들리지 않아요. 조각이 없으면 {sure < 0.9 ? <b>물을 때마다 다른 숫자</b> : sure < 0.995 ? <b>가끔 다른 숫자</b> : <b>아주 드물게 다른 숫자</b>}가 나와요. 색칠한 것이 1등이 아닌 말이에요.
          </>
        ),
      why: { label: '자유로움은 어떻게 계산하나요?', to: sidePath('answer', 'more') },
      next: { label: '이렇게 쓰게 하기', to: tunePath('answer', 3) },
    },
    {
      name: '시험하기',
      title: !isNew ? `기본 값은 100번 물으면 ${was}번 맞게 시작해요` : kind === 'bad' ? '자유롭게 하니 가끔 틀리게 시작해요' : '이만큼은 자유로워도 괜찮아요',
      sub: `“${EXAMPLES[0].question}”를 100번 물으면 몇 번 맞게 시작할까요?`,
      body: (
        <>
          {isNew ? (
            <Marked before={{ title: `기본 값 · ${options[0].said}`, right: was }} mine={{ title: `내가 고른 값 · ${options.find((o) => o.value === freedom)?.said ?? `자유로움 ${freeText(freedom)}`}`, right: is }} total={100} unit="번 맞음" />
          ) : (
            <Compared marks={options.map((o) => ({ title: o.title, right: often(o.value) }))} now={0} total={100} unit="번 맞음" />
          )}
          <p className="lab-small">AI({stored.model})에게서 잰 확률로 계산했어요. 답의 첫 말이 ‘2’나 ‘격’이면 맞은 것으로 셌어요. 정답은 “2주에 한 번”이에요.</p>
        </>
      ),
      warn: kind === 'bad',
      say: !isNew ? (
        <>
          <b>기본 값이 가장 안전해요.</b> 그대로 넘어가도 됩니다.
        </>
      ) : kind === 'bad' ? (
        <>
          <b>100번에 {was - is}번은 틀린 숫자로 시작해요.</b> 자유로움은 답을 더 똑똑하게 만들지 않아요.
        </>
      ) : (
        <>
          <b>거의 달라지지 않아요.</b> 정답이 든 조각을 받으면, 조금 자유롭게 해도 맞는 말을 골라요.
        </>
      ),
      why: { label: '조각을 안 주면 어떻게 되나요?', to: sidePath('answer', 'marks') },
      ...(kind === 'bad' && { next: { label: '되돌리고 끝내기', to: after.to, onClick: () => reset('answer') }, second: { label: '이대로 계속하기', to: after.to } }),
    },
  ]
  return <Main part="answer" looks={looks} />
}

// ---- pictures ----

const SHOWN = 5
/** The most likely next words, with their chances. */
function NextWord({ given, which = 0 }: { given: Given; which?: number }) {
  const { next } = EXAMPLES[which][given]
  const [chances, words] = [chancesOf(next), wordsOf(next)]
  return (
    <ul className="lab-often lab-often--words">
      {chances.slice(0, SHOWN).map((p, i) => (
        <li key={i} className={i === 0 ? 'lab-often-on' : undefined}>
          <span>{words[i]}</span>
          <span className="lab-meter" aria-hidden="true">
            <i style={{ width: `${p * 100}%` }} />
          </span>
          <b>{chanceText(p)}</b>
        </li>
      ))}
    </ul>
  )
}

const DRAWS = 10
/** Which word comes when it is asked again and again: the same draws every time for the same `seed`. */
function drawsOf(chances: readonly number[], seed: number): number[] {
  let state = seed * 2654435761
  return Array.from({ length: DRAWS }, () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x6d2b79f5) | 0
    let left = ((state ^ (state >>> 13)) >>> 0) / 2 ** 32
    const at = chances.findIndex((p) => (left -= p) < 0)
    return at < 0 ? 0 : at
  })
}

/** Ten answers with the pieces and ten without them. */
function Draws({ freedom, seed }: { freedom: number; seed: number }) {
  return (
    <div className="lab-drawn">
      <h2 className="lab-picture-head">
        “{EXAMPLES[0].question}” <small>{DRAWS}번씩 물으면 나오는 첫 말</small>
      </h2>
      {(['with', 'without'] as const).map((given, k) => {
        const { next } = EXAMPLES[0][given]
        const words = wordsOf(next)
        const drawn = drawsOf(freed(chancesOf(next), freedom), seed * 7 + k)
        return (
          <section key={given}>
            <h3>{given === 'with' ? '글 조각을 줬을 때' : '글 조각을 안 줬을 때'}</h3>
            <p className="lab-draws">
              {drawn.map((i, n) => (
                <span key={n} className={i === 0 ? undefined : 'lab-draw--other'}>
                  {words[i]}
                </span>
              ))}
            </p>
          </section>
        )
      })}
    </div>
  )
}

// ---- how an answer grows ----

/** "2주에 한 번": "2", "2주에", "2주에 한", "2주에 한 번". */
function growing(answer: string): string[] {
  const ends = [1, ...[...answer.matchAll(/\s|$/g)].map((m) => m.index)]
  return [...new Set(ends)].filter((end) => end > 0).map((end) => answer.slice(0, end))
}

export function AnswerWhy() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const said = growing(EXAMPLES[0].with.answer)
  const [at, setAt] = useState(0)
  const looks: Look[] = [
    {
      name: '종이 건네기',
      title: '조각과 질문을 한 장에 적어 건네요',
      sub: 'AI는 이 종이에 적힌 것만 보고 답해요.',
      body: <Numbers of={tried}>{(data) => <Prompt data={data} view={trialOf(data)} />}</Numbers>,
      say: '그래서 여기에 정답이 든 조각이 꼭 있어야 해요. 앞의 네 단계는 모두 이 종이를 잘 만들려는 거예요.',
    },
    {
      name: '한 말씩 붙이기',
      title: '한 말을 붙이고, 처음부터 다시 봐요',
      sub: 'AI는 문장을 통째로 떠올리지 않아요. 다음 말만 고르고, 또 고릅니다.',
      body: (
        <>
          <p className="lab-quiz">“{EXAMPLES[0].question}”</p>
          <p className="lab-grown" aria-live="polite">
            {said[at]}
            <span aria-hidden="true" />
          </p>
          <div className="lab-turn">
            <button type="button" className="lab-small-button" disabled={at === 0} onClick={() => setAt(0)}>
              처음부터
            </button>
            <button type="button" className="lab-small-button" disabled={at + 1 >= said.length} onClick={() => setAt(at + 1)}>
              다음 말 고르기 ›
            </button>
          </div>
        </>
      ),
      say: at + 1 < said.length ? '붙인 말까지 다시 읽고, 다음 말의 확률을 새로 매겨요.' : '더 쓸 말이 없으면 ‘끝’을 골라요. 이것이 AI가 쓴 진짜 답이에요.',
    },
  ]
  return <Aside part="answer" side="why" from={1} name="답은 어떻게 만들어지나요?" looks={looks} after={{ label: '이제 정하기', to: tunePath('answer', 2) }} />
}

/** What the AI is given to read. */
export function Prompt({ data, view }: { data: LabTry; view: LabView }) {
  return (
    <>
      <div className="lab-sheet lab-prompt" tabIndex={0} role="region" aria-label="AI에게 건네는 종이">
        <p>
          <b>[자료]</b>
        </p>
        {givenOf(view).map((piece, i) => (
          <p key={piece.id}>
            <b>
              [{i + 1}] {piece.name}
            </b>
            <br />
            <span>{linesOf(piece)}</span>
          </p>
        ))}
        <p>
          <b>[질문]</b>
          <br />
          {data.question}
        </p>
      </div>
      <Source data={data} />
    </>
  )
}

// ---- how the freedom is calculated ----

const SOME = 0.7

export function AnswerMore() {
  const { recipe } = useRecipe()
  const isZero = recipe.answer.freedom === 0
  const freedom = isZero ? SOME : recipe.answer.freedom
  const { next } = EXAMPLES[0].without
  const [chances, words] = [chancesOf(next), wordsOf(next)]
  const raised = chances.map((p) => p ** (1 / freedom))
  const sum = raised.reduce((a, b) => a + b, 0)
  const note = isZero ? `지금 고른 값 0으로는 나눌 수 없어서, 늘 1등만 고르기로 약속했어요. 여기서는 ${SOME}일 때를 봅니다.` : `지금 고른 값 ${freedom.toFixed(1)}로 계산해요.`
  const rule = (now?: readonly number[]) => (
    <Rule now={now}>
      새 확률 ={' '}
      <Frac
        top={
          <>
            <M c={0}>P</M>
            <sup>
              1/<M c={1}>T</M>
            </sup>
          </>
        }
        under={
          <>
            <M c={2}>Σ</M> <M c={0}>P</M>
            <sup>
              1/<M c={1}>T</M>
            </sup>
          </>
        }
      />
    </Rule>
  )
  const looks: Look[] = [
    {
      name: '수식 읽기',
      title: '확률의 차이를 벌리거나 좁혀요',
      sub: note,
      body: (
        <>
          {rule()}
          <Symbols
            rows={[
              ['P', 0, 'AI가 처음 매긴 확률', percent(chances[0], 1)],
              ['T', 1, '온도. 답의 자유로움. 내가 고르는 값', freedom.toFixed(1)],
              ['Σ', 2, '모든 말의 값을 더한 것. 나누면 합이 100%가 돼요', num(sum, 3)],
            ]}
          />
        </>
      ),
      say: '조각을 안 줬을 때의 첫 말로 계산해요. 말마다 확률이 비슷해서 차이가 잘 보입니다.',
    },
    {
      name: '한 말 계산하기',
      title: `첫 말 ‘${words[0]}’의 새 확률을 구해요`,
      value: percent(raised[0] / sum, 1),
      body: (
        <>
          {rule([1])}
          <ol className="lab-lines">
            <Step no={1} what="몇 번 거듭 곱할까요" calc={`1 ÷ ${freedom.toFixed(1)}`} result={num(1 / freedom)} />
            <Step no={2} what="처음 확률을 그만큼 거듭 곱해요" calc={`${num(chances[0], 4)}의 ${num(1 / freedom)}제곱`} result={num(raised[0], 4)} />
            <Step no={3} what="다른 말도 똑같이 해서 모두 더해요" calc={`${num(raised[0], 4)} + ${num(raised[1], 4)} + … ${words.length}개`} result={num(sum, 4)} />
            <Step no={4} what="나누면 새 확률이에요" calc={`${num(raised[0], 4)} ÷ ${num(sum, 4)}`} result={percent(raised[0] / sum, 1)} />
          </ol>
        </>
      ),
    },
    {
      name: '견주기',
      title: freedom < 1 ? '1등은 더 커지고, 나머지는 더 작아졌어요' : freedom > 1 ? '차이가 줄어서, 드문 말도 자주 뽑혀요' : '1이면 처음 확률과 거의 같아요',
      sub: `자유로움이 ${freedom.toFixed(1)}일 때예요.${freedom === 1 ? ` 자주 나오는 말 ${words.length}개만 남기고 다시 나누어서, 처음보다 아주 조금 커요.` : ''}`,
      body: (
        <table className="lab-table">
          <thead>
            <tr>
              <th scope="col">다음 말</th>
              <th scope="col">처음 확률</th>
              <th scope="col">새 확률</th>
            </tr>
          </thead>
          <tbody>
            {words.slice(0, SHOWN).map((word, i) => (
              <tr key={i} className={i === 0 ? 'lab-changed' : undefined}>
                <th scope="row">{word}</th>
                <td>{percent(chances[i], 1)}</td>
                <td>
                  <b>{percent(raised[i] / sum, 1)}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ),
      say: '1보다 작으면 1등이 더 유리해지고, 1보다 크면 서로 비슷해져요.',
    },
  ]
  return <Aside part="answer" side="more" from={2} name="자유로움은 어떻게 계산하나요?" looks={looks} after={{ label: '알겠어요', to: tunePath('answer', 2) }} />
}

// ---- with the piece and without it ----

const FREEDOMS = Array.from({ length: 16 }, (_, i) => i / 10)

export function AnswerMarks() {
  const { recipe } = useRecipe()
  const { freedom } = recipe.answer
  const [which, setWhich] = useState(0)
  const height = useTall(260, 460)
  const example = EXAMPLES[which]
  const isLucky = rightAt(which, 'without', 0) === 1
  const looks: Look[] = [
    {
      name: '조각이 있을 때와 없을 때',
      title: '같은 AI에게 같은 질문을 했어요',
      sub: `“${example.question}”`,
      body: (
        <>
          <div className="lab-row">
            {(['with', 'without'] as const).map((given) => (
              <section key={given} className={given === 'with' ? 'lab-said lab-said--good' : 'lab-said'}>
                <h2>{given === 'with' ? '조각을 줬을 때' : '조각을 안 줬을 때'}</h2>
                <p className="lab-quiz">“{example[given].answer}”</p>
                <p>
                  답이 맞게 시작할 확률 <b>{percent(rightAt(which, given, 1), 0)}</b>
                </p>
              </section>
            ))}
          </div>
          <div className="lab-follow">
            <Choice label="질문 고르기" value={which} options={EXAMPLES.map((e, i) => [i, e.question] as const)} onChange={setWhich} />
          </div>
          <Measured />
        </>
      ),
      say: isLucky ? (
        <>
          조각이 없는데도 맞혔지만, 확신은 {percent(rightAt(which, 'without', 1), 0)}뿐이에요. 도서관에서 흔한 숫자라 <b>운 좋게</b> 맞은 거예요.
        </>
      ) : (
        <>
          조각이 없으면 AI는 콩이가 누구인지 몰라요. 그래서 흔한 답을 짐작해 <b>틀렸습니다.</b> RAG를 쓰는 까닭이 바로 이거예요.
        </>
      ),
    },
    {
      name: '자유로움을 바꾸면',
      title: '자유로움보다 조각이 훨씬 중요해요',
      sub: `“${example.question}”에 맞게 시작할 확률이에요. 점선이 지금 고른 자유로움(${freeText(freedom)})입니다.`,
      body: (
        <Chart
          label={`자유로움에 따라 답이 맞게 시작할 확률. 조각을 주면 0에서 ${percent(rightAt(which, 'with', 0), 0)}, 1.5에서 ${percent(rightAt(which, 'with', MOST), 0)}. 안 주면 0에서 ${percent(rightAt(which, 'without', 0), 0)}, 1.5에서 ${percent(rightAt(which, 'without', MOST), 0)}.`}
          lines={(['with', 'without'] as const).map((given) => ({
            xs: FREEDOMS,
            ys: FREEDOMS.map((f) => rightAt(which, given, f) * 100),
            tone: given === 'with' ? 'lab-tone-base' : 'lab-tone-fast',
            thick: given === 'with',
            name: given === 'with' ? '조각을 줬을 때' : '안 줬을 때',
          }))}
          x={[0, MOST]}
          y={[0, 100]}
          xTicks={[0, 0.5, 1, 1.5].map((v) => [v, String(v)] as const)}
          yTicks={[0, 25, 50, 75, 100].map((v) => [v, `${v}%`] as const)}
          xName="답의 자유로움"
          height={height}
          names={150}
          mark={freedom}
        />
      ),
      say: isLucky ? '조각이 없으면 0에서는 운 좋게 맞지만, 조금만 자유로워져도 틀리기 시작해요. 조각을 주면 끝까지 거의 흔들리지 않아요.' : '자유로움을 아무리 바꿔도, 조각이 없으면 맞히기 어려워요.',
    },
  ]
  return <Aside part="answer" side="marks" from={3} name="조각을 안 주면?" looks={looks} after={{ label: '알겠어요', to: tunePath('answer', 3) }} />
}

// ---- by their numbers ----

export function AnswerKnobs() {
  const { recipe } = useRecipe()
  const tried = useTry(recipe)
  const looks: Look[] = [
    {
      name: '답의 자유로움',
      title: '답을 얼마나 자유롭게 쓰게 할까요?',
      controls: <KnobControl name="freedom" hint="0이면 늘 같은 답, 크면 물을 때마다 다른 답" />,
      body: (
        <>
          <Draws freedom={recipe.answer.freedom} seed={1} />
          <Measured />
        </>
      ),
      say: '색칠한 것이 1등이 아닌 말이에요.',
    },
    {
      name: '한 번에 읽는 양',
      title: 'AI가 한 번에 얼마나 읽게 할까요?',
      controls: <KnobControl name="reads" hint="단위는 토큰이에요. 한글은 1토큰이 1.6자쯤입니다. 크면 메모리를 더 써요" />,
      body: <Numbers of={tried}>{(data) => <Room view={trialOf(data)} reads={recipe.answer.reads} />}</Numbers>,
      say: `AI는 지금 이 컴퓨터에 깔려 있는 ${stored.model.split(':')[0].replace('gemma', 'Gemma ')} 하나를 써요.`,
    },
  ]
  return <Aside part="answer" side="knobs" from={2} looks={looks} after={{ label: '이 값으로 시험하기', to: tunePath('answer', 3) }} />
}

/** How much of what the AI can read the pieces take. */
function Room({ view, reads }: { view: LabView; reads: number }) {
  const tokens = Math.round(view.letters / LETTERS_PER_TOKEN)
  const share = tokens / reads
  const isTight = share > 0.6
  return (
    <div className="lab-aside-facts">
      <p className="lab-huge">
        약 {grouped(tokens)} <small>/ {grouped(reads)}토큰</small>
      </p>
      <span className="lab-meter" aria-hidden="true">
        <i style={{ width: `${Math.min(100, share * 100)}%` }} />
      </span>
      <p>
        조각 {givenOf(view).length}개, {grouped(view.letters)}자가 이만큼을 차지해요.
      </p>
      <p>
        {isTight ? (
          <>
            <b className="lab-bad">자리가 빠듯해요.</b> 안내 말과 앞의 대화, 답을 쓸 자리도 있어야 해요. 한 번에 읽는 양을 늘리거나 조각을 줄이세요.
          </>
        ) : (
          <>
            <b className="lab-good">넉넉해요.</b> 남은 자리에는 안내 말과 앞의 대화, AI가 쓸 답이 들어갑니다.
          </>
        )}
      </p>
    </div>
  )
}

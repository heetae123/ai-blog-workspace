// The network itself, then one wire of it changed.
import { useMemo, useState } from 'react'
import { Box, Choice, Slider } from '../controls'
import { best, forward, ranked, ROUNDS } from '../engine'
import { num, percent } from '../format'
import { useRounds, useTall } from '../hooks'
import { Chart } from '../pictures/Chart'
import { NetGraph } from '../pictures/NetGraph'
import { Screen } from '../Screen'
import type { Lab } from '../start'
import { josa, V, WORDS, written } from '../words'
import { type Wire, roundsText, strongestWire, wireName, wireValue, withWire } from '../helpers'

/** The likeliest words of a look, as bars. */
function Top({ title, p, strong }: { title: string; p: Float64Array; strong?: boolean }) {
  return (
    <section className={strong ? 'lab-top lab-top--strong' : 'lab-top'} aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {ranked(p)
          .slice(0, 3)
          .map((w) => (
            <li key={w}>
              <span>{WORDS[w]}</span>
              <span className="lab-meter" aria-hidden="true">
                <i style={{ width: `${Math.max(1, p[w] * 100)}%` }} />
              </span>
              <b>{percent(p[w], 0)}</b>
            </li>
          ))}
      </ul>
    </section>
  )
}

export function Network({ lab }: { lab: Lab }) {
  const { round, playing, choose, play } = useRounds()
  const [x, y] = lab.problem
  const trained = lab.base.history[ROUNDS]
  const before = forward(lab.base.history[0], x, y).p
  const now = forward(lab.base.history[round], x, y).p
  const parts = written(lab.problem)
  const guessing = before[best(before)] < 0.1
  const answer = WORDS[best(forward(trained, x, y).p)]
  return (
    <Screen
      step="network"
      looks={[
        {
          name: '그림 보기',
          title: '두 낱말을 보고 빈칸을 맞혀요',
          sub: (
            <>
              “{parts[0]} {parts[1]} ___”를 보여 주면, 신경망은 <b>‘{answer}’</b>
              {josa(answer, '을').slice(answer.length)} 골라요.
            </>
          ),
          body: (
            <Box>
              <NetGraph net={trained} shown={[x, y]} />
            </Box>
          ),
          say: (
            <>
              원리를 보는 <b>연습용</b>이에요. 여기서 무엇을 바꿔도 내 글에 대한 답은 달라지지 않아요.
            </>
          ),
          warn: true,
        },
        {
          name: '연습 전과 뒤',
          title: guessing ? '처음에는 찍기만 했어요' : '처음에는 잘 몰랐어요',
          sub: '같은 문제를 되풀이해서 풀면 점점 잘 맞혀요. 막대를 밀어 보세요.',
          controls: (
            <>
              <Slider label="연습한 횟수" en="rounds" value={round} min={0} max={ROUNDS} onChange={choose} text={roundsText(round)} hint="왼쪽 끝까지 밀면 배우기 전이에요" />
              <button type="button" className="lab-small-button" onClick={play} disabled={playing}>
                ▶ 처음부터 연습시키기
              </button>
            </>
          ),
          body: (
            <>
              <p className="lab-question">
                {parts[0]} {parts[1]} <span className="lab-blank">{WORDS[best(now)]}</span>
              </p>
              <div className="lab-row">
                <Top title={guessing ? '배우기 전: 찍는 수준' : '배우기 전'} p={before} />
                <Top title={round === 0 ? '지금: 아직 연습 전' : `${round}바퀴 연습한 뒤`} p={now} strong />
              </div>
            </>
          ),
        },
      ]}
    />
  )
}

/** "로" or "으로" after a word that stands in quotes. */
const towards = (word: string) => josa(word, '으로').slice(word.length)

export function OneWire({ lab }: { lab: Lab }) {
  const trained = lab.base.history[ROUNDS]
  const [x, y, answer] = lab.problem
  const start = useMemo(() => strongestWire(trained, lab.problem), [trained, lab.problem])
  const [wire, setWire] = useState<Wire>(start)
  const was = wireValue(trained, wire)
  // Until it is moved, the first wire shows what turning it round does; a wire that is picked starts as it is.
  const [moved, setMoved] = useState<number | null>(() => -wireValue(trained, start))
  const [picking, setPicking] = useState(false)
  const tall = useTall(260, 460)
  const value = moved ?? was
  const changed = value !== was
  const net = withWire(trained, wire, value)
  const before = forward(trained, x, y).p
  const after = forward(net, x, y).p
  const [from, to] = [best(before), best(after)]
  const range = Math.max(3, Math.ceil(Math.abs(was)))
  const pick = (next: Wire) => {
    setWire(next)
    setMoved(null)
  }
  const sweep = Array.from({ length: 61 }, (_, i) => -range + (2 * range * i) / 60)
  const chances = sweep.map((v) => forward(withWire(trained, wire, v), x, y).p[answer] * 100)
  const unused = wire.side === 'in' && wire.word !== x && wire.word !== y
  const hint = !changed
    ? '처음 값이에요. 밀어서 바꿔 보세요'
    : Math.sign(value) !== Math.sign(was)
      ? was > 0
        ? '켜던 전선을 끄는 전선으로 바꿨어요'
        : '끄던 전선을 켜는 전선으로 바꿨어요'
      : Math.abs(value) > Math.abs(was)
        ? '같은 쪽으로 더 세게 바꿨어요'
        : '같은 쪽이지만 더 약하게 바꿨어요'
  const count = (trained.a.length + trained.out.length).toLocaleString('en-US')
  const knob = (
    <>
      <Slider label={wireName(wire)} en="weight" value={value} min={-range} max={range} step={0.01} onChange={setMoved} text={num(value, 2)} was={changed ? num(was, 2) : undefined} hint={unused ? '이 낱말은 이번 문제에 나오지 않아서, 바꿔도 답은 그대로예요' : hint} />
      <button type="button" className="lab-small-button" onClick={() => setMoved(null)} disabled={!changed}>
        처음 값으로
      </button>
    </>
  )
  return (
    <Screen
      step="wire"
      looks={[
        {
          name: '하나만 바꾸기',
          title: '전선 하나를 바꿔 볼까요?',
          sub: `전선마다 세기가 있고, 이 숫자를 ‘가중치’라고 해요. ${count}개 중 굵은 것 하나만 바꿉니다.`,
          controls: (
            <>
              {knob}
              <button type="button" className="lab-small-button" aria-expanded={picking} onClick={() => setPicking(!picking)}>
                다른 전선 고르기
              </button>
              {picking && (
                <fieldset className="lab-choices">
                  <legend>바꿀 전선 (그림의 전선을 눌러도 됩니다)</legend>
                  <Choice label="어느 쪽" value={wire.side} options={[['in', '낱말 → 가운데 칸'], ['out', '가운데 칸 → 낱말']]} onChange={(side) => pick({ ...wire, side })} />
                  <Choice label="낱말" value={wire.word} options={Array.from({ length: V }, (_, w) => [w, WORDS[w]] as const)} onChange={(word) => pick({ ...wire, word })} />
                  <Choice label="가운데 칸" value={wire.cell} options={Array.from({ length: trained.cells }, (_, c) => [c, `${c + 1}번`] as const)} onChange={(cell) => pick({ ...wire, cell })} />
                </fieldset>
              )}
            </>
          ),
          body: (
            <Box>
              <NetGraph net={net} shown={[x, y]} wire={wire} onPick={pick} />
            </Box>
          ),
          say: !changed ? (
            <>
              지금은 배운 그대로예요. 답은 <b>‘{WORDS[from]}’</b> {percent(before[from], 0)}입니다.
            </>
          ) : to === from ? (
            <>
              <b>딱 하나</b>를 바꿨어요. 답은 그대로 <b>‘{WORDS[to]}’</b>이고, 확률은 {percent(before[from], 0)}에서 {percent(after[to], 0)}가 됐어요.
            </>
          ) : lab.fits(x, y, to) ? (
            <>
              <b>딱 하나</b>를 바꿨는데 답이 ‘{WORDS[from]}’에서 <b>‘{WORDS[to]}’</b>
              {towards(WORDS[to])} 바뀌었어요. ‘{WORDS[to]}’도 맞는 답이에요.
            </>
          ) : (
            <>
              <b>딱 하나</b>를 바꿨는데 답이 ‘{WORDS[from]}’에서 <b>‘{WORDS[to]}’</b>
              {towards(WORDS[to])} 틀려졌어요.
            </>
          ),
        },
        {
          name: '세기마다 견주기',
          title: '세기에 따라 답이 이렇게 흔들려요',
          sub: `같은 전선을 약하게부터 세게까지 바꾸며 ‘${WORDS[answer]}’라고 답할 확률(%)을 그렸어요.`,
          controls: knob,
          body: (
            <Box>
              <Chart
                label={`전선의 값을 ${num(-range, 0)}부터 ${range}까지 바꾸면 ‘${WORDS[answer]}’의 확률이 ${Math.min(...chances).toFixed(0)}%에서 ${Math.max(...chances).toFixed(0)}% 사이로 달라집니다. 처음 값 ${num(was, 2)}에서는 ${(before[answer] * 100).toFixed(0)}%, 지금 값 ${num(value, 2)}에서는 ${(after[answer] * 100).toFixed(0)}%입니다.`}
                lines={[{ xs: sweep, ys: chances, tone: 'lab-tone-base', thick: true }]}
                x={[-range, range]}
                y={[0, 100]}
                xTicks={[[-range, num(-range, 0)], [0, '0'], [range, `+${range}`]]}
                yTicks={[[0, '0'], [50, '50'], [100, '100']]}
                xName="전선의 세기"
                height={tall}
                spots={[
                  { x: was, y: before[answer] * 100, tone: 'lab-tone-base', text: '처음', dy: before[answer] > 0.5 ? 26 : -14 },
                  ...(changed ? [{ x: value, y: after[answer] * 100, tone: 'lab-tone-mine', text: '바꾼 뒤', dy: -14 }] : []),
                ]}
              />
            </Box>
          ),
          say: (
            <>
              신경망이 배운다는 것은 <b>전선마다 알맞은 세기를 찾는 일</b>이에요.
            </>
          ),
        },
      ]}
    />
  )
}

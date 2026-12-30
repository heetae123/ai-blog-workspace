// How the learning is done: its speed, the number of middle cells; and the map of the words that comes of it.
import { useDeferredValue, useState } from 'react'
import { Box, Slider } from '../controls'
import { CELLS, RATE, ROUNDS, type Run } from '../engine'
import { useTall } from '../hooks'
import { Chart } from '../pictures/Chart'
import { Kinds } from '../pictures/marks'
import { WordMap } from '../pictures/WordMap'
import { placesOf, together, TOGETHER } from '../projection'
import { Screen } from '../Screen'
import type { Lab } from '../start'
import { countText, LATEST, lossCurve, RATES, reach, rightAnswers, rounds } from '../helpers'

const rateText = (rate: number) => (rate === 1 ? '1.0' : String(rate))
const FEW = 3

interface Shown {
  run: Run
  name: string
  tone: string
  dash?: string
}

export function Ways({ lab }: { lab: Lab }) {
  const [rateAt, setRateAt] = useState(RATES.indexOf(RATE))
  const [cells, setCells] = useState(FEW)
  const tall = useTall(260, 480)
  const rate = RATES[rateAt]
  // The sliders stay smooth: the training for a new value follows them.
  const slowRate = useDeferredValue(rate)
  const slowCells = useDeferredValue(cells)
  const total = lab.problems.length
  const right = (run: Run) => rightAnswers(lab, run, ROUNDS)

  const speeds: Shown[] = [
    { run: lab.run(CELLS, 0.01), name: '0.01 느림', tone: 'lab-tone-slow' },
    { run: lab.run(CELLS, RATE), name: '0.1 알맞음', tone: 'lab-tone-base' },
    { run: lab.run(CELLS, 1), name: '1.0 너무 빠름', tone: 'lab-tone-fast' },
    ...([0.01, RATE, 1].includes(slowRate) ? [] : [{ run: lab.run(CELLS, slowRate), name: `내 값 ${rateText(slowRate)}`, tone: 'lab-tone-mine', dash: '8 4' }]),
  ]
  const sizes: Shown[] = [
    { run: lab.run(CELLS, RATE), name: `${CELLS}칸 (처음 값)`, tone: 'lab-tone-base' },
    ...(slowCells === CELLS ? [] : [{ run: lab.run(slowCells, RATE), name: `${slowCells}칸 (내 값)`, tone: 'lab-tone-mine' }]),
  ]
  const top = Math.max(4, Math.ceil(Math.max(...speeds.flatMap((r) => lossCurve(r.run))) / 4) * 4)
  const fast = right(lab.run(CELLS, 1))
  const few = right(lab.run(FEW, RATE)).now

  const bars = (shown: readonly Shown[]) => {
    const scores = shown.map((r) => ({ ...r, right: right(r.run) }))
    return (
      <Box title={`${total}문제 중 맞힌 것`}>
        <ul className="lab-scores">
          {scores.map((r) => (
            <li key={r.name} className={r.tone}>
              <span>{r.name}</span>
              <b>{countText(r.right)}개</b>
              <span className="lab-meter" aria-hidden="true">
                <i style={{ width: `${(r.right.low / total) * 100}%` }} />
                <i className="lab-meter-unsure" style={{ width: `${((r.right.high - r.right.low) / total) * 100}%` }} />
              </span>
            </li>
          ))}
        </ul>
        {scores.some((r) => r.right.low < r.right.high) && <p className="lab-small">‘~’는 바퀴마다 오르내린다는 뜻이에요. 마지막 {LATEST}바퀴의 가장 적은 개수와 가장 많은 개수입니다.</p>}
      </Box>
    )
  }
  const speed = <Slider label="배우는 속도" en="learning rate" value={rateAt} min={0} max={RATES.length - 1} onChange={setRateAt} text={rateText(rate)} hint="틀릴 때마다 전선을 얼마나 크게 고칠지" />

  const before = placesOf(lab.base.history[0], lab.basis)
  const after = placesOf(lab.base.history[ROUNDS], lab.basis)
  const mixed = together(lab.base.history[0]) < TOGETHER
  const gathered = together(lab.base.history[ROUNDS]) >= TOGETHER

  return (
    <Screen
      step="ways"
      looks={[
        {
          name: '배우는 속도',
          title: '얼마나 크게 고치며 배울까요?',
          sub: '선이 아래로 내려갈수록 덜 틀리는 거예요. 속도를 바꿔 보세요.',
          controls: speed,
          body: (
            <Box title="얼마나 틀리나">
              <Chart
                label={`바퀴마다 평균으로 틀린 정도. ${speeds.map((r) => `${r.name}: 처음 ${lossCurve(r.run)[0].toFixed(2)}, 마지막 ${lossCurve(r.run)[ROUNDS].toFixed(2)}`).join('. ')}.`}
                lines={speeds.map((r) => ({ ys: lossCurve(r.run), tone: r.tone, name: r.name, dash: r.dash }))}
                x={[0, ROUNDS]}
                y={[0, top]}
                xTicks={rounds}
                yTicks={[0, 1, 2, 3].map((i) => [(top / 3) * i, String(Math.round((top / 3) * i))] as const)}
                xName="연습한 횟수(바퀴)"
                height={tall}
                names={140}
              />
            </Box>
          ),
          say: (
            <>
              <b>너무 느리면</b> 천천히 내려가고, <b>너무 빠르면</b> 선이 심하게 흔들려요.
            </>
          ),
        },
        {
          name: '맞힌 문제',
          title: '빠르다고 좋은 것이 아니에요',
          sub: `${ROUNDS}바퀴를 연습한 뒤, 속도마다 몇 문제를 맞혔는지 세어 봤어요.`,
          controls: speed,
          body: bars(speeds),
          say:
            fast.low < fast.high ? (
              <>
                속도 1.0은 한 문제를 고치다가 다른 문제를 망가뜨려요. 그래서 맞힌 개수가 <b>{fast.low}개와 {fast.high}개 사이</b>를 오르내립니다.
              </>
            ) : (
              '속도 1.0은 매번 아주 크게 고쳐서, 한 문제를 고치다가 다른 문제를 망가뜨리기 쉬워요.'
            ),
        },
        {
          name: '가운데 칸',
          title: '가운데 칸은 몇 개가 좋을까요?',
          sub: '가운데 칸은 신경망이 기억할 수 있는 자리예요. 수를 바꿔 보세요.',
          controls: <Slider label="가운데 칸의 수" en="hidden" value={cells} min={1} max={30} onChange={setCells} text={`${cells}칸`} hint="적으면 기억할 자리가 모자라요" />,
          body: bars(sizes),
          say: few < total ? `${FEW}칸으로 줄이면 ${total}문제 중 ${few}문제만 맞혀요.` : `${FEW}칸으로 줄여도 ${total}문제를 모두 맞혀요.`,
        },
        {
          name: '낱말 지도',
          title: gathered ? '배우고 나면 비슷한 낱말끼리 모여요' : '배우고 나면 낱말의 자리가 바뀌어요',
          sub: '낱말 하나가 점 하나예요. 두 그림은 저마다 크게 키워 그렸어요.',
          body: (
            <>
              <Kinds />
              <div className="lab-row">
                <Box title="배우기 전">
                  <WordMap label={`배우기 전의 낱말 지도. ${mixed ? '종류가 다른 낱말이 섞여 있습니다.' : '처음부터 몇몇은 가까이 있습니다.'}`} places={before} scale={reach(before)} ratio={0.75} maxHeight={tall} font={13} />
                </Box>
                <Box title={`${ROUNDS}바퀴 배운 뒤`}>
                  <WordMap label={`배운 뒤의 낱말 지도. ${gathered ? '같은 종류의 낱말끼리 가까이 모여 있습니다.' : '종류별로 잘 모이지 않았습니다.'}`} places={after} scale={reach(after)} ratio={0.75} maxHeight={tall} font={13} />
                </Box>
              </div>
            </>
          ),
          say: (
            <>
              이것이 RAG가 쓰는 <b>‘뜻 점수’의 원리</b>예요. 왜 이렇게 모이는지 이제부터 하나씩 볼게요.
            </>
          ),
        },
      ]}
    />
  )
}

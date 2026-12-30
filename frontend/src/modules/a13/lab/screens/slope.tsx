// The loss, then the slope of one wire and one step against it.
import { useMemo, useState } from 'react'
import { Box, Slider } from '../controls'
import { copyNet, forward, gradient, lossOf, meanLoss, ranked, RATE, ROUNDS, type Net } from '../engine'
import { lowestLoss } from '../experiments'
import { bracketed, num, percent, shown, signed } from '../format'
import { useTall, useWidth } from '../hooks'
import { Chart } from '../pictures/Chart'
import { Screen } from '../Screen'
import type { Lab } from '../start'
import { word, WORDS, written } from '../words'
import { Step } from './math'

const rabbit = word('토끼')
const WIRE = 3 // the fourth wire of 토끼

/** The curve of -ln p with the three moments of the first problem on it. */
function LossCurve({ moments, label }: { moments: { p: number; name: string; tone: string }[]; label: string }) {
  const [ref, width] = useWidth(720)
  const height = 340
  const x = (p: number) => 40 + p * (width - 56)
  const y = (v: number) => height - 46 - (v / 5) * (height - 66)
  const curve = Array.from({ length: 201 }, (_, i) => 0.0068 + (1 - 0.0068) * (i / 200))
  // Names stand at fixed heights with a line to their point: two of the points are very close.
  const at = [
    { x: x(0.12), y: y(4.55), end: false },
    { x: x(0.18), y: y(3.75), end: false },
    { x: x(0.97), y: y(1.55), end: true },
  ]
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={height} role="img" aria-label={label}>
        {[0, 1, 2, 3, 4, 5].map((v) => (
          <g key={v}>
            <line className={v ? 'lab-grid' : 'lab-axis'} x1="40" x2={width - 16} y1={y(v)} y2={y(v)} />
            <text className="lab-tick" x="30" y={y(v) + 5} textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <text key={v} className="lab-tick" x={x(v)} y={height - 24} textAnchor={v === 1 ? 'end' : 'middle'}>
            {v * 100}%
          </text>
        ))}
        <text className="lab-tick" x={width - 16} y={height - 4} textAnchor="end">
          정답 ‘먹는다’에 준 확률
        </text>
        <path className="lab-line lab-line--thick lab-tone-base" d={curve.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)} ${y(-Math.log(p)).toFixed(1)}`).join('')} />
        {moments.map((m, i) => (
          <g key={m.name}>
            <line className="lab-lead" x1={x(m.p)} y1={y(-Math.log(m.p))} x2={at[i].x + (at[i].end ? -44 : -4)} y2={at[i].y + (at[i].end ? 28 : 2)} />
            <circle className={`lab-spot ${m.tone}`} cx={x(m.p)} cy={y(-Math.log(m.p))} r="8" />
            <text className="lab-spot-name" x={at[i].x} y={at[i].y} textAnchor={at[i].end ? 'end' : 'start'} fontSize={width < 480 ? 13 : 16}>
              {m.name}
              <tspan className="lab-spot-more" x={at[i].x} dy="1.3em">
                {percent(m.p)} → 손실 {(-Math.log(m.p)).toFixed(2)}
              </tspan>
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}

export function Loss({ lab }: { lab: Lab }) {
  const [x, y, answer] = lab.problem
  const start = forward(lab.start, x, y).p
  const p0 = start[answer]
  const p1 = forward(lab.first, x, y).p[answer]
  const last = lab.base.history[ROUNDS]
  const end = forward(last, x, y).p[answer]
  const rows = [answer, ...ranked(start).filter((w) => w !== answer).slice(0, 3)]
  const mean = useMemo(() => [meanLoss(lab.start, lab.problems), meanLoss(last, lab.problems)], [lab, last])
  const floor = useMemo(() => lowestLoss(lab.problems), [lab])
  const cat = word('고양이')
  const eats = word('먹는다')
  const manyAnswers = lab.problems.filter(([a, b]) => (a === cat && b === eats) || (a === eats && b === cat)).length
  const parts = written(lab.problem)
  const moments = [
    { p: p0, name: '배우기 전', tone: 'lab-tone-other' },
    { p: p1, name: '한 번 고친 뒤', tone: 'lab-tone-fast' },
    { p: end, name: '다 배운 뒤', tone: 'lab-tone-base' },
  ]
  return (
    <Screen
      step="loss"
      looks={[
        {
          name: '벌점 매기기',
          title: '틀린 정도를 숫자 하나로 바꿔요',
          sub: (
            <>
              이 벌점을 <b>손실</b>이라고 해요. 정답에 준 확률이 높을수록 벌점이 작아요.
            </>
          ),
          body: (
            <Box title={`“${parts[0]} ${parts[1]} ( ${parts[2]} )”의 손실`} aside="손실 = −ln(정답에 준 확률)">
              <LossCurve moments={moments} label={`정답에 준 확률이 클수록 손실이 작아지는 곡선. ${moments.map((m) => `${m.name} ${percent(m.p)}, 손실 ${(-Math.log(m.p)).toFixed(2)}`).join('. ')}.`} />
            </Box>
          ),
          say: (
            <>
              <b>엉뚱한 답을 믿으면 벌점이 커요.</b> 정답에 1%만 주면 손실이 {(-Math.log(0.01)).toFixed(2)}, 50%를 주면 {(-Math.log(0.5)).toFixed(2)}입니다.
            </>
          ),
        },
        {
          name: '틀린 만큼',
          title: '낱말마다 얼마나 틀렸는지 재요',
          sub: '찍은 확률에서 정답(맞는 낱말은 1, 나머지는 0)을 뺀 것이 ‘틀린 만큼’이에요.',
          body: (
            <Box>
              <table className="lab-table">
                <thead>
                  <tr>
                    <th scope="col">낱말</th>
                    <th scope="col">찍은 확률</th>
                    <th scope="col">정답</th>
                    <th scope="col">틀린 만큼</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((w) => (
                    <tr key={w} className={w === answer ? 'lab-answer' : undefined}>
                      <th scope="row">{WORDS[w]}</th>
                      <td>{num(start[w])}</td>
                      <td>{w === answer ? 1 : 0}</td>
                      <td>{signed(start[w] - (w === answer ? 1 : 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Box>
          ),
          say: (
            <>
              <b>많이 틀릴수록 크게 고칩니다.</b> 앞에 −가 붙으면 확률을 더 올리라는 뜻이에요.
            </>
          ),
        },
        {
          name: '평균 손실',
          title: '연습할수록 평균 벌점이 줄어요',
          sub: `${lab.problems.length}문제의 손실을 모두 더해 평균을 냈어요.`,
          body: (
            <div className="lab-verdict-big">
              <p>
                {mean[0].toFixed(2)} <span className="lab-blue">→ {mean[1].toFixed(2)}</span>
              </p>
              <span>배우기 전 → {ROUNDS}바퀴 배운 뒤</span>
            </div>
          ),
          say: (
            <>
              <b>0까지는 못 내려가요.</b> {manyAnswers > 1 && '“고양이는 ___를 먹는다”처럼 정답이 여럿인 문제가 있어서, '}아무리 잘해도 가장 낮은 값은 {floor.toFixed(2)}예요.
            </>
          ),
        },
      ]}
    />
  )
}

const withWire = (net: Net, value: number) => {
  const next = copyNet(net)
  next.a[rabbit * net.cells + WIRE] = value
  return next
}
const PUSH = 0.001
const DIGITS = 7 // of the losses before and after the push: enough for three right digits of the slope

export function Slope({ lab }: { lab: Lab }) {
  const at = rabbit * lab.start.cells + WIRE
  const v0 = lab.start.a[at]
  const [moved, setMoved] = useState<number | null>(null)
  const tall = useTall(260, 440)
  const v = moved ?? v0
  const atStart = moved === null
  const here = withWire(lab.start, v)
  const loss = lossOf(here, lab.problem)
  const slope = gradient(here, lab.problem).a[at]
  const pushed = lossOf(withWire(lab.start, v + PUSH), lab.problem)
  const measured = (shown(pushed, DIGITS) - shown(loss, DIGITS)) / PUSH
  const next = v - RATE * slope
  const curve = useMemo(() => {
    const xs = Array.from({ length: 81 }, (_, i) => -4 + i / 10)
    return { xs, ys: xs.map((x) => lossOf(withWire(lab.start, x), lab.problem)) }
  }, [lab])
  const low = Math.floor(Math.min(...curve.ys) * 5) / 5
  const high = Math.ceil(Math.max(...curve.ys) * 5) / 5
  const around = (d: number) => loss + slope * d
  // The arrow runs beside the tangent, from just next to the point towards the low side; it stays inside the picture.
  const side = slope > 0 ? -1 : 1
  const onChart = (x: number) => Math.min(4, Math.max(-4, x))
  const [from, downhillTo] = [onChart(v + side * 0.15), onChart(v + side * 1.3)]
  const lift = (high - low) * 0.08
  // The name of the point stands on the side of the curve that is empty.
  const atRight = v <= 2
  const below = atRight === slope >= 0
  const knob = (
    <>
      <Slider label={`${WIRE + 1}번 전선 밀어 보기`} en="weight" value={v} min={-4} max={4} step={0.01} onChange={setMoved} text={num(v, 2)} hint={`지금 손실 ${num(loss)}, 기울기 ${num(slope)}`} />
      <button type="button" className="lab-small-button" onClick={() => setMoved(null)} disabled={atStart}>
        처음 자리로
      </button>
    </>
  )
  return (
    <Screen
      step="slope"
      looks={[
        {
          name: '언덕 보기',
          title: '어느 쪽으로 밀어야 덜 틀릴까요?',
          sub: (
            <>
              ‘{WORDS[rabbit]}’의 {WIRE + 1}번 전선만 움직여 본 손실이에요. 언덕의 가파르기를 <b>기울기</b>라고 해요.
            </>
          ),
          controls: knob,
          body: (
            <Box>
              <Chart
                label={`전선 값에 따른 손실 곡선. 지금 값 ${num(v)}에서 손실 ${num(loss)}, 기울기 ${num(slope)}. 내리막은 값이 ${slope > 0 ? '작아지는' : '커지는'} 쪽입니다.`}
                lines={[
                  { xs: curve.xs, ys: curve.ys, tone: 'lab-tone-base', thick: true, name: '손실' },
                  { xs: [v - 1.6, v + 1.8], ys: [around(-1.6), around(1.8)], tone: 'lab-tone-fast', dash: '7 5', name: `기울기 ${num(slope)}` },
                  { xs: [from, downhillTo], ys: [around(from - v) + lift, around(downhillTo - v) + lift], tone: 'lab-tone-strong', thick: true, arrow: true, name: '내리막은 이쪽' },
                ]}
                x={[-4, 4]}
                y={[low, high]}
                xTicks={[-4, -2, 0, 2, 4].map((t) => [t, num(t, 0)] as const)}
                yTicks={Array.from({ length: Math.round((high - low) * 5) + 1 }, (_, i) => low + i / 5).map((t) => [t, t.toFixed(1)] as const)}
                xName={`${WIRE + 1}번 전선의 숫자`}
                height={tall}
                names={150}
                spots={[
                  { x: v, y: loss, tone: 'lab-tone-ink', text: `지금 자리 ${num(v)}`, anchor: atRight ? 'start' : 'end', dx: atRight ? 14 : -14, dy: below ? 24 : -12 },
                ]}
              />
            </Box>
          ),
          say: slope > 0 ? '이 자리에서는 숫자를 줄이는 쪽이 내리막이에요.' : '이 자리에서는 숫자를 늘리는 쪽이 내리막이에요.',
        },
        {
          name: '읽는 법',
          title: '기울기는 세 가지로 읽어요',
          sub: '기울기의 앞에 붙은 부호만 보면 어느 쪽으로 고칠지 알 수 있어요.',
          body: (
            <ul className="lab-ways">
              <li>
                <b>+ 이면</b>
                <span>밀수록 더 틀려요</span>
                <strong>숫자를 줄여요</strong>
              </li>
              <li>
                <b>− 이면</b>
                <span>밀수록 덜 틀려요</span>
                <strong>숫자를 늘려요</strong>
              </li>
              <li>
                <b>0에 가까우면</b>
                <span>밀어도 거의 그대로예요</span>
                <strong>조금만 고쳐요</strong>
              </li>
            </ul>
          ),
        },
        {
          name: '직접 재기',
          title: '기울기를 직접 재 볼까요?',
          sub: `기울기는 ‘손실이 변한 양 ÷ 민 양’이에요. 전선을 ${PUSH}만 밀어 봅니다.`,
          controls: knob,
          body: (
            <Box>
              <ol className="lab-steps">
                <Step no={1} what="밀기 전 손실" calc="" result={loss.toFixed(DIGITS)} />
                <Step no={2} what={`${PUSH} 민 뒤 손실`} calc="" result={pushed.toFixed(DIGITS)} />
                <Step no={3} what="기울기" calc={`(${pushed.toFixed(DIGITS)} − ${loss.toFixed(DIGITS)}) ÷ ${PUSH}`} result={num(measured)} />
              </ol>
            </Box>
          ),
          say: (
            <>
              공식으로 구한 기울기는 <b>{num(slope)}</b>, {num(measured) === num(slope) ? '똑같아요.' : '거의 같아요.'}
            </>
          ),
        },
        {
          name: '한 걸음',
          title: '기울기의 반대쪽으로 한 걸음 가요',
          sub: '새 값 = 지금 값 − 배우는 속도 × 기울기',
          controls: knob,
          body: (
            <Box>
              <ol className="lab-steps">
                <Step no={1} what="지금 값" calc="" result={num(v)} />
                <Step no={2} what="속도 × 기울기" calc={`${RATE} × ${bracketed(slope)}`} result={num(RATE * slope)} />
                <Step no={3} what="새 값" calc={`${num(v)} − ${RATE} × ${bracketed(slope)}`} result={num(next)} />
              </ol>
            </Box>
          ),
          say: atStart ? (
            <>
              ‘증거’에서 본 표에서 {WIRE + 1}번 전선이 <b>{signed(lab.first.a[at] - v0)}</b> 바뀐 까닭이 바로 이것이에요. 모든 전선을 한꺼번에 이렇게 고칩니다.
            </>
          ) : (
            <>
              막대를 밀어 둔 자리에서 다시 계산한 값이에요. <b>처음 자리로</b> 돌리면 실제로 배울 때의 첫 걸음이 보여요.
            </>
          ),
        },
      ]}
    />
  )
}

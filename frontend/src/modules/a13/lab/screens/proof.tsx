// A point is a calculation, and the correction is checked three ways.
import { useMemo } from 'react'
import { Box } from '../controls'
import { lossOf, ROUNDS, train } from '../engine'
import { nudgeAll } from '../experiments'
import { below, grouped, num, signed } from '../format'
import { useTall, useWidth } from '../hooks'
import { plainTraining } from '../plain'
import { Chart } from '../pictures/Chart'
import { dot, placeOf } from '../projection'
import { Screen } from '../Screen'
import type { Lab } from '../start'
import { V, word, WORDS } from '../words'

const rabbit = word('토끼')
const rowOf = (values: Float64Array, w: number, cells: number) => Array.from(values.subarray(w * cells, (w + 1) * cells))

function Wires({ rows }: { rows: { name: string; values: string[]; className?: string }[] }) {
  const [ref, width] = useWidth(760)
  const count = rows[0].values.length
  const numbers = Array.from({ length: count }, (_, k) => k + 1)
  // Where the twelve columns do not fit, the table is turned: one line for every wire.
  const turned = width < 700
  return (
    <div ref={ref}>
      <table className={turned ? 'lab-table lab-table--turned' : 'lab-table lab-table--wires'}>
        <thead>
          <tr>
            <th scope="col">전선 번호</th>
            {turned
              ? rows.map((r) => (
                  <th key={r.name} scope="col">
                    {r.name}
                  </th>
                ))
              : numbers.map((n) => (
                  <th key={n} scope="col">
                    {n}
                  </th>
                ))}
          </tr>
        </thead>
        <tbody>
          {turned
            ? numbers.map((n) => (
                <tr key={n}>
                  <th scope="row">{n}</th>
                  {rows.map((r) => (
                    <td key={r.name} className={r.className}>
                      {r.values[n - 1]}
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((r) => (
                <tr key={r.name} className={r.className}>
                  <th scope="row">{r.name}</th>
                  {r.values.map((v, k) => (
                    <td key={k}>{v}</td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  )
}

/** Ticks at the multiples of `step` inside of a range. */
const ticks = (low: number, high: number, step: number) =>
  Array.from({ length: Math.floor(high / step) - Math.ceil(low / step) + 1 }, (_, i) => (Math.ceil(low / step) + i) * step).map((v) => [v, num(v, 3)] as const)

export function Calculation({ lab }: { lab: Lab }) {
  const { cells } = lab.start
  const tall = useTall(240, 420)
  const a0 = rowOf(lab.start.a, rabbit, cells)
  const a1 = rowOf(lab.first.a, rabbit, cells)
  const [across] = lab.basis.axes
  const times = Array.from(across, (v) => v / lab.basis.size)
  // Where the middle of the map lies; 0.000 in practice, and then it is not written out.
  const middle = dot(across, lab.basis.mean) / lab.basis.size
  const p0 = placeOf(a0, lab.basis)
  const p1 = placeOf(a1, lab.basis)
  const end = placeOf(rowOf(lab.base.history[ROUNDS].a, rabbit, cells), lab.basis)
  const sum = (values: number[], result: number, tone: string, title: string) => (
    <div className="lab-calc" role="group" aria-label={title}>
      <p>{title}</p>
      <p className="lab-nums">
        ({num(values[0])} × {num(times[0])}) + ({num(values[1])} × {num(times[1])}) + ({num(values[2])} × {num(times[2])}) + … {cells}개{num(middle) !== '0.000' && ` − ${num(middle)}`}
      </p>
      <p>
        = <b className={tone}>{num(result)}</b>
      </p>
    </div>
  )
  const xs = [p0[0], p1[0]]
  const ys = [p0[1], p1[1]]
  const x = [Math.min(...xs) - 0.005, Math.max(...xs) + 0.005] as const
  const y = [Math.min(...ys) - 0.004, Math.max(...ys) + 0.004] as const
  const steps = lab.problems.length * ROUNDS
  return (
    <Screen
      step="calc"
      looks={[
        {
          name: '전선 숫자',
          title: '점은 손으로 옮긴 것이 아니에요',
          sub: `‘${WORDS[rabbit]}’의 전선 ${cells}개예요. 문제 하나를 풀면 숫자가 이만큼 바뀝니다.`,
          body: (
            <Box>
              <Wires
                rows={[
                  { name: '고치기 전', values: a0.map((v) => num(v)) },
                  { name: '고친 양', values: a1.map((v, k) => signed(v - a0[k])), className: 'lab-changed' },
                  { name: '고친 뒤', values: a1.map((v) => num(v)) },
                  { name: '곱하는 수', values: times.map((v) => num(v)), className: 'lab-muted' },
                ]}
              />
            </Box>
          ),
          say: (
            <>
              <b>곱하는 수는 끝까지 바뀌지 않아요.</b> 그러니 점이 움직였다면 전선 숫자가 바뀐 것입니다.
            </>
          ),
        },
        {
          name: '더하기',
          title: '곱해서 모두 더하면 가로 자리예요',
          sub: `전선마다 ‘숫자 × 곱하는 수’를 하고 ${cells}개를 모두 더합니다.`,
          body: (
            <Box>
              {sum(a0, p0[0], 'lab-result', '고치기 전')}
              {sum(a1, p1[0], 'lab-result lab-blue', '고친 뒤')}
            </Box>
          ),
          say: '계산기로 따라 해 볼 수 있어요. 세로 자리도 같은 방법으로 구합니다.',
        },
        {
          name: '점 찍기',
          title: '모눈종이에 점 찍기와 같아요',
          sub: '가로와 세로 숫자를 알면 점의 자리는 딱 하나로 정해져요.',
          body: (
            <Box>
              <Chart
                label={`점이 가로 ${num(p0[0])}, 세로 ${num(p0[1])}에서 가로 ${num(p1[0])}, 세로 ${num(p1[1])}로 움직였습니다.`}
                lines={[{ xs, ys, tone: 'lab-tone-base' }]}
                x={x}
                y={y}
                xTicks={ticks(x[0], x[1], 0.005)}
                yTicks={ticks(y[0], y[1], 0.002)}
                xName="가로 자리"
                height={tall}
                spots={[
                  { x: p0[0], y: p0[1], tone: 'lab-tone-other', text: '고치기 전', dy: 26 },
                  { x: p1[0], y: p1[1], tone: 'lab-tone-base', text: '고친 뒤' },
                ]}
              />
              <p className="lab-small">아주 작은 움직임이라 모눈을 크게 확대했어요</p>
            </Box>
          ),
          say: (
            <>
              이것을 <b>{grouped(steps)}번</b> 되풀이하면 가로 자리가 {num(p0[0])}에서 <b>{num(end[0])}</b>까지 갑니다.
            </>
          ),
        },
      ]}
    />
  )
}

/** The slope of each of twelve wires, measured by pushing (ring) and by the formula (dot). */
function Pushes({ pairs }: { pairs: [number, number][] }) {
  const [ref, width] = useWidth(700)
  const height = 236
  const max = Math.max(...pairs.flat().map(Math.abs)) || 1
  const x = (k: number) => 30 + (k * (width - 46)) / (pairs.length - 1)
  const y = (v: number) => height / 2 - 6 - (v / max) * (height / 2 - 38)
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={height} role="img" aria-label={`‘${WORDS[rabbit]}’ 전선 ${pairs.length}개의 기울기. 밀어 본 결과와 공식의 값: ${pairs.map(([a, b], k) => `${k + 1}번 ${num(a)}와 ${num(b)}`).join(', ')}.`}>
        <line className="lab-axis" x1="10" x2={width - 4} y1={y(0)} y2={y(0)} />
        <text className="lab-tick" x="4" y="14">
          위: 밀면 더 틀림
        </text>
        <text className="lab-tick" x="4" y={height - 24}>
          아래: 밀면 덜 틀림
        </text>
        {pairs.map(([measured, formula], k) => (
          <g key={k}>
            <line className="lab-grid" x1={x(k)} x2={x(k)} y1={y(0)} y2={y(formula)} strokeWidth="2" />
            <circle className="lab-ring" cx={x(k)} cy={y(measured)} r="9" />
            <circle className="lab-spot lab-tone-base" cx={x(k)} cy={y(formula)} r="5" />
            <text className="lab-tick" x={x(k)} y={height - 4} textAnchor="middle">
              {k + 1}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}

export function Checks({ lab }: { lab: Lab }) {
  const { cells } = lab.start
  const nudge = useMemo(() => nudgeAll(lab.start, lab.problem), [lab])
  const pairs = rowOf(nudge.measured.a, rabbit, cells).map((v, k) => [v, nudge.formula.a[rabbit * cells + k]] as [number, number])
  const again = useMemo(() => {
    const table = plainTraining(lab.start, lab.problems, lab.order, lab.base.rate)
    const last = lab.base.history[ROUNDS]
    return table.reduce((worst, line, w) => line.reduce((m, v, k) => Math.max(m, Math.abs(v - last.a[w * cells + k])), worst), 0)
  }, [lab, cells])
  const moved = useMemo(() => {
    const still = train(lab.start, lab.problems, lab.order, 0).history[ROUNDS]
    return still.a.reduce((m, v, i) => Math.max(m, Math.abs(v - lab.start.a[i])), 0)
  }, [lab])
  const digits = again > 0 ? Math.min(15, Math.floor(-Math.log10(again))) : 15
  const same = again < 1e-9
  const loss = [lossOf(lab.start, lab.problem), lossOf(lab.first, lab.problem)]
  const steps = lab.problems.length * ROUNDS
  return (
    <Screen
      step="check"
      looks={[
        {
          name: '하나씩 밀어 보기',
          title: '맞는 쪽으로 고쳤는지 밀어 봐요',
          sub: '전선을 살짝 밀어 봐서 덜 틀리면 맞는 쪽이에요. 고리는 밀어 본 결과, 점은 신경망의 공식입니다.',
          body: (
            <Box>
              <ul className="lab-legend">
                <li>
                  <span className="lab-key-ring" aria-hidden="true" />
                  하나씩 밀어 본 결과(고리)
                </li>
                <li>
                  <span className="lab-key-dot" aria-hidden="true" />
                  신경망의 공식(점)
                </li>
              </ul>
              <Pushes pairs={pairs} />
              <p>
                ‘{WORDS[rabbit]}’ 전선 {cells}개. 고리 안에 점이 쏙 들어가면 같은 값이에요.
              </p>
            </Box>
          ),
          say: (
            <>
              전선 {nudge.wires}개와 기본값 {nudge.bases}개를 모두 확인했어요. 가장 큰 차이도 <b>{below(nudge.worst)}보다 작아요.</b>
            </>
          ),
        },
        {
          name: '다시 풀기',
          title: '새로 만든 계산기로 처음부터 다시 풀었어요',
          sub: `${grouped(steps)}번을 다른 계산기로 다시 풀어, 낱말 ${V}개의 자리를 견주었어요.`,
          body: (
            <div className="lab-verdict-big">
              <p>{again === 0 ? '완전히 같음' : same ? '마지막 자리까지 같음' : '값이 다릅니다'}</p>
              <span>소수점 {digits}자리까지</span>
            </div>
          ),
          say: (
            <>
              한 번 고친 뒤 틀린 정도도 {loss[0].toFixed(2)}에서 <b>{loss[1].toFixed(2)}</b>로 {loss[1] < loss[0] ? '줄었어요' : '늘었어요'}.
            </>
          ),
        },
        {
          name: '배우지 않기',
          title: '배우지 않으면 점도 움직이지 않아요',
          sub: `배우는 속도를 0으로 하고 똑같이 ${ROUNDS}바퀴를 돌렸어요.`,
          body: (
            <div className="lab-verdict-big">
              <p>움직인 거리 {moved === 0 ? '0' : num(moved)}</p>
              <span>점이 움직인 까닭은 ‘배웠기 때문’이에요</span>
            </div>
          ),
        },
      ]}
    />
  )
}

// Down the hill of the loss, then: the same way down leads to the same place.
import { useMemo } from 'react'
import { Box } from '../controls'
import { gradient, RATE, ROUNDS } from '../engine'
import { downhill, lossHill, shake, type Hill } from '../experiments'
import { num } from '../format'
import { useJob, useTall, useWidth } from '../hooks'
import { Chart } from '../pictures/Chart'
import { placeLabels } from '../pictures/labels'
import { Mark } from '../pictures/marks'
import { cosine, dot, placesOf, type Point } from '../projection'
import { Screen } from '../Screen'
import type { Lab } from '../start'
import { GROUP_OF, word, WORDS } from '../words'
import { lossCurve, rounds } from '../helpers'

const STOPS = [0, 3, 5, 10, 20, ROUNDS]
const LEVELS = 10
const stopName = (round: number) => (round === 0 ? '배우기 전' : `${round}바퀴`)

/** The part of a triangle at or above a height, as a path. */
function above(corners: [number, number, number][], level: number): string {
  const kept: [number, number][] = []
  corners.forEach(([x, y, z], i) => {
    const [nx, ny, nz] = corners[(i + 1) % corners.length]
    if (z >= level) kept.push([x, y])
    if (z >= level !== nz >= level) {
      const t = (level - z) / (nz - z)
      kept.push([x + (nx - x) * t, y + (ny - y) * t])
    }
  })
  return kept.length > 2 ? `M${kept.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z` : ''
}

function HillMap({ hill, losses, low, high }: { hill: Hill; losses: number[]; low: number; high: number }) {
  const [ref, width] = useWidth(720)
  const tall = useTall(280, 620) - 90
  const height = Math.round(Math.min(tall, Math.max(280, width * 0.54)))
  const X = (v: number) => ((v - hill.xs[0]) / (hill.xs[hill.xs.length - 1] - hill.xs[0])) * width
  const Y = (v: number) => height - ((v - hill.ys[0]) / (hill.ys[hill.ys.length - 1] - hill.ys[0])) * height
  const bands = useMemo(() => {
    const paths = Array.from({ length: LEVELS }, () => '')
    const x = (i: number) => ((hill.xs[i] - hill.xs[0]) / (hill.xs[hill.xs.length - 1] - hill.xs[0])) * width
    const y = (j: number) => height - ((hill.ys[j] - hill.ys[0]) / (hill.ys[hill.ys.length - 1] - hill.ys[0])) * height
    for (let j = 0; j + 1 < hill.ys.length; j++)
      for (let i = 0; i + 1 < hill.xs.length; i++) {
        const at = (di: number, dj: number): [number, number, number] => [x(i + di), y(j + dj), hill.z[j + dj][i + di]]
        for (const triangle of [
          [at(0, 0), at(1, 0), at(1, 1)],
          [at(0, 0), at(1, 1), at(0, 1)],
        ])
          for (let level = 1; level < LEVELS; level++) paths[level] += above(triangle, low + (level * (high - low)) / LEVELS)
      }
    return paths
  }, [hill, width, height, low, high])
  const points = hill.path.map(([x, y]) => [X(x), Y(y)] as [number, number])
  const stops = STOPS.map((r) => points[r])
  const names = STOPS.map((r) => `${stopName(r)} ${losses[r].toFixed(2)}`)
  // The names keep clear of each other and of the way itself.
  const way = points.filter((_, i) => i % 3 === 0 && !STOPS.includes(i))
  const size = width < 480 ? 12 : 15
  const labels = placeLabels([...stops, ...way], [...names.map((n) => n.slice(0, -2)), ...way.map(() => '')], width, height, size, STOPS.map((_, i) => i))
  return (
    <div ref={ref} className="lab-picture">
      <svg className="lab-hill" width={width} height={height} role="img" aria-label={`손실의 산을 위에서 본 지도. 색이 진할수록 손실이 큽니다. 배우기 전의 높은 곳에서 낮은 곳으로 걸어 내려갔습니다. ${names.join(', ')}.`}>
        <rect className="lab-level0" width={width} height={height} />
        {bands.map((d, level) => level > 0 && <path key={level} className={`lab-level${level}`} d={d} />)}
        <path className="lab-way-edge" d={points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')} />
        <path className="lab-way" d={points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')} />
        {stops.map(([x, y], i) => (
          <circle key={STOPS[i]} className="lab-stop" cx={x} cy={y} r="7" />
        ))}
        {labels.map((l) => (
          <text key={l.i} className="lab-hill-name" x={l.x} y={l.y} fontSize={size}>
            {names[l.i]}
          </text>
        ))}
      </svg>
    </div>
  )
}

function* once<T>(make: () => T): Generator<number, T> {
  yield 0
  return make()
}

function Mountain({ lab }: { lab: Lab }) {
  const { result: hill } = useJob('hill', () => once(() => lossHill(lab.base.history, lab.problems)))
  if (!hill)
    return (
      <p className="lab-working" role="status">
        지도를 그리고 있어요…
      </p>
    )
  const low = Math.floor(Math.min(...hill.z.flat()) * 5) / 5
  const high = Math.ceil(Math.max(...hill.z.flat()) * 5) / 5
  return (
    <Box
      title="위에서 내려다본 손실의 산"
      aside={
        <span className="lab-ramp">
          손실 낮음
          <span aria-hidden="true">
            {Array.from({ length: LEVELS }, (_, i) => (
              <i key={i} className={`lab-level${i}`} />
            ))}
          </span>
          높음
        </span>
      }
    >
      <HillMap hill={hill} losses={lossCurve(lab.base)} low={low} high={high} />
      <p className="lab-small">
        숫자 {hill.numbers}개를 2개로 줄여 그린 지도예요. 걸어간 움직임의 {(hill.held * 100).toFixed(0)}%가 이 두 방향에 담깁니다. 글자 옆은 진짜 평균 손실이에요.
      </p>
    </Box>
  )
}

/** How much one correction shakes the loss of the other problems, at the good speed and at one that is too fast. */
function Shaking({ lab }: { lab: Lab }) {
  const slow = useJob(`shake:${RATE}`, () => shake(lab.start, lab.problems, lab.order, RATE))
  const fast = useJob('shake:1', () => shake(lab.start, lab.problems, lab.order, 1))
  if (slow.result === undefined || fast.result === undefined) {
    const done = [slow, fast].reduce((sum, job) => sum + (job.result !== undefined ? 1 : (job.progress ?? 0)), 0) / 2
    return (
      <p className="lab-working" role="status">
        얼마나 흔들리는지 계산하고 있어요… {Math.round(done * 100)}%
      </p>
    )
  }
  const most = Math.max(slow.result, fast.result)
  const bar = (name: string, value: number, tone: string, digits: number) => (
    <div className={`lab-bar-row ${tone}`}>
      <span>{name}</span>
      <span className="lab-meter" aria-hidden="true">
        <i style={{ width: `${(value / most) * 100}%` }} />
      </span>
      <b>{value.toFixed(digits)}</b>
    </div>
  )
  return (
    <div className="lab-big-bars">
      <h2>한 걸음마다 흔들린 손실</h2>
      {bar(`속도 ${RATE}`, slow.result, 'lab-tone-base', 3)}
      {bar('속도 1.0', fast.result, 'lab-tone-fast', 2)}
    </div>
  )
}

export function Down({ lab }: { lab: Lab }) {
  const losses = lossCurve(lab.base)
  const tall = useTall(240, 420)
  const top = Math.ceil(Math.max(...losses))
  return (
    <Screen
      step="down"
      looks={[
        {
          name: '손실의 산',
          title: '안개 낀 산에서 내려오기와 같아요',
          sub: '골짜기가 어디인지는 안 보여요. 발밑이 기운 쪽만 보고 낮은 곳으로 걸어갑니다.',
          body: <Mountain lab={lab} />,
          say: (
            <>
              <b>처음에는 성큼성큼, 나중에는 조금씩.</b> 가파르면 많이, 평평하면 적게 움직입니다.
            </>
          ),
        },
        {
          name: '줄어든 손실',
          title: '바퀴마다 손실이 이만큼 줄었어요',
          sub: '한 바퀴는 모든 문제를 한 번씩 푼 것이에요.',
          body: (
            <Box>
              <Chart
                label={`평균 손실이 ${losses[0].toFixed(2)}에서 ${losses[ROUNDS].toFixed(2)}로 줄었습니다. ${STOPS.map((r) => `${stopName(r)} ${losses[r].toFixed(2)}`).join(', ')}.`}
                lines={[{ ys: losses, tone: 'lab-tone-fast', thick: true }]}
                x={[0, ROUNDS]}
                y={[0, top]}
                xTicks={rounds}
                yTicks={Array.from({ length: top + 1 }, (_, v) => [v, String(v)] as const)}
                xName="연습한 횟수(바퀴)"
                height={tall}
                spots={STOPS.map((r) => ({ x: r, y: losses[r], tone: 'lab-tone-fast', text: losses[r].toFixed(2), dy: -14 }))}
              />
            </Box>
          ),
        },
        {
          name: '너무 빠르면',
          title: '걸음이 너무 크면 골짜기를 지나쳐요',
          sub: '한 문제를 고칠 때, 다른 문제의 손실이 얼마나 흔들리는지 재 봤어요.',
          body: <Shaking lab={lab} />,
          say: '한 문제를 고치다가 다른 문제를 망가뜨리지 않으려면, 조금씩 고쳐야 해요.',
        },
      ]}
    />
  )
}

const [rice, feed, bus] = ['밥', '사료', '버스'].map(word)
const ARROWS = [
  { w: rice, tone: 'lab-tone-ink' },
  { w: feed, tone: 'lab-tone-base' },
  { w: bus, tone: 'lab-tone-fast' },
]

/** Which way is down for 밥, 사료 and 버스, drawn on the word map with arrows of one length. */
function Downhill({ places, go, label }: { places: Point[]; go: Point[]; label: string }) {
  const [ref, width] = useWidth(720)
  const tall = useTall(300, 560)
  const height = Math.round(Math.min(tall, Math.max(300, width * 0.5)))
  const scale = places.reduce((m, [x, y]) => Math.max(m, Math.abs(x), Math.abs(y)), 0) * 1.25 || 1
  const at = ([x, y]: Point): [number, number] => [width / 2 + (x / scale) * width * 0.36, height / 2 - (y / scale) * height * 0.38]
  const arrow = Math.min(110, width * 0.18)
  const starts = ARROWS.map((a) => at(places[a.w]))
  const tips = ARROWS.map((_, i): [number, number] => {
    const [gx, gy] = go[i]
    const dx = gx * width * 0.36
    const dy = -gy * height * 0.38
    const l = Math.hypot(dx, dy) || 1
    return [starts[i][0] + (dx / l) * arrow, starts[i][1] + (dy / l) * arrow]
  })
  const dots = places.map(at)
  const labels = placeLabels([...tips, ...starts, ...dots], [...ARROWS.map((a) => WORDS[a.w]), ...starts.map(() => ''), ...dots.map(() => '')], width, height, 17, [0, 1, 2])
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={height} role="img" aria-label={label}>
        <defs>
          {ARROWS.map((a) => (
            <marker key={a.w} id={`lab-down-${a.w}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto">
              <path className={`lab-arrow-head ${a.tone}`} d="M0 0L10 5L0 10z" />
            </marker>
          ))}
        </defs>
        {dots.map(([x, y], w) => !ARROWS.some((a) => a.w === w) && <circle key={w} className="lab-dot lab-tone-other" cx={x} cy={y} r="5" />)}
        {ARROWS.map((a, i) => (
          <g key={a.w}>
            <line className={`lab-arrow ${a.tone}`} x1={starts[i][0]} y1={starts[i][1]} x2={tips[i][0]} y2={tips[i][1]} markerEnd={`url(#lab-down-${a.w})`} />
            <Mark group={GROUP_OF[a.w]} x={starts[i][0]} y={starts[i][1]} r={8} />
          </g>
        ))}
        {labels.map((l) => (
          <text key={l.i} className={`lab-line-name ${ARROWS[l.i].tone}`} x={l.x} y={l.y} fontSize="17">
            {WORDS[ARROWS[l.i].w]}
          </text>
        ))}
      </svg>
    </div>
  )
}

/** After about this many rounds nearly everything is learned and the directions get jumbled. */
const CLEAR = 15

export function Together({ lab }: { lab: Lab }) {
  const tall = useTall(240, 420)
  const curves = useMemo(
    () =>
      lab.base.history.slice(0, CLEAR + 1).map((net) => {
        const [a, b, c] = [rice, feed, bus].map((w) => downhill(net, w, lab.problems))
        return { feed: cosine(a, b), bus: cosine(a, c) }
      }),
    [lab],
  )
  // The round at which 밥 and 버스 pull most differently.
  const round = curves.reduce((low, c, r) => (c.bus < curves[low].bus ? r : low), 0)
  const net = lab.base.history[round]
  const places = placesOf(net, lab.basis)
  const go = ARROWS.map((a): Point => {
    const d = downhill(net, a.w, lab.problems)
    return [dot(d, lab.basis.axes[0]), dot(d, lab.basis.axes[1])]
  })
  const single = useMemo(() => {
    const at = (who: string, what: string, does: string) => {
      const [a, b, t] = [who, what, does].map(word)
      const g = gradient(lab.start, [a, b, t]).a
      return Array.from(g.subarray(b * lab.start.cells, (b + 1) * lab.start.cells), (v) => -v)
    }
    return cosine(at('고양이', '밥', '먹는다'), at('고양이', '사료', '먹는다'))
  }, [lab])
  const when = stopName(round)
  const lines = [
    { key: 'feed' as const, tone: 'lab-tone-base', name: '밥과 사료' },
    { key: 'bus' as const, tone: 'lab-tone-fast', name: '밥과 버스' },
  ]
  const lastRound = curves.length - 1
  return (
    <Screen
      step="together"
      looks={[
        {
          name: '내리막 방향',
          title: '낱말마다 내리막이 어느 쪽일까요?',
          sub: '화살표가 손실이 줄어드는 쪽이에요. 낱말은 이 방향으로 걸어갑니다.',
          body: (
            <Box title={`${when} 때`} aside="밥과 버스가 가장 다른 때예요. 화살표는 방향만 보려고 길이를 같게 그렸어요">
              <Downhill
                places={places}
                go={go}
                label={`낱말 지도 위의 화살표. ${when} 때 밥과 사료의 내리막 방향 비슷함은 ${num(curves[round].feed, 2)}, 밥과 버스는 ${num(curves[round].bus, 2)}입니다.`}
              />
            </Box>
          ),
          say: (
            <>
              밥과 사료는 <b>거의 같은 쪽</b>, 밥과 버스는 <b>다른 쪽</b>을 가리켜요. (비슷함 {num(curves[round].feed, 2)}과 {num(curves[round].bus, 2)})
            </>
          ),
        },
        {
          name: '방향 견주기',
          title: '밥과 사료는 내내 같은 쪽으로 가요',
          sub: '1이면 똑같은 쪽, 0이면 상관없음, −1이면 반대쪽이에요.',
          body: (
            <Box>
              <Chart
                label={`내리막 방향의 비슷함, ${lastRound}바퀴까지. ${lines.map((l) => `${l.name}: 처음 ${num(curves[0][l.key], 2)}, ${lastRound}바퀴 ${num(curves[lastRound][l.key], 2)}`).join('. ')}.`}
                lines={lines.map((l) => ({ ys: curves.map((c) => c[l.key]), tone: l.tone, name: `${l.name} ${num(curves[lastRound][l.key], 2)}`, thick: true }))}
                x={[0, CLEAR]}
                y={[-0.65, 1.1]}
                xTicks={[0, 3, 5, 10, 15].map((v) => [v, String(v)] as const)}
                yTicks={[-0.5, 0, 0.5, 1].map((v) => [v, num(v, 1)] as const)}
                xName="연습한 횟수(바퀴)"
                height={tall}
                names={170}
              />
            </Box>
          ),
          say: `${CLEAR}바퀴까지만 그렸어요. 그 뒤에는 거의 다 배워서 움직임이 작아지고, 방향도 들쭉날쭉해져요.`,
        },
        {
          name: '한 줄로 잇기',
          title: '내리막이 같으면 모여요',
          sub: '지금까지 본 것을 한 줄로 이으면 이렇게 돼요.',
          body: (
            <ol className="lab-chain">
              <li>답이 같아요</li>
              <li>틀린 만큼이 비슷해요</li>
              <li>기울기가 비슷해요</li>
              <li>같은 쪽으로 움직여요</li>
              <li>모여요</li>
            </ol>
          ),
          say: (
            <>
              “고양이는 <b>밥</b>을 먹는다”와 “고양이는 <b>사료</b>를 먹는다”의 내리막 방향은 <b>{num(single)}</b>만큼 같아요. 1이면 똑같은 방향입니다.
            </>
          ),
        },
      ]}
    />
  )
}

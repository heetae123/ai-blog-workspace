// If the reason is right, other problems must give another map: three experiments, run here and now.
import { useMemo, useState } from 'react'
import { Box, Cards } from '../controls'
import { ROUNDS, train, type Net, type Run } from '../engine'
import { manyStarts, mixedAnswers, swapped, without, type Experiment } from '../experiments'
import { num } from '../format'
import { useJob, useTall } from '../hooks'
import { WordMap } from '../pictures/WordMap'
import { basisOf, length, likeness, placesOf, rowsOf, together, TOGETHER, type Basis } from '../projection'
import { Screen } from '../Screen'
import { SEEDS } from '../seeds'
import type { Lab } from '../start'
import { josa, word, WORDS } from '../words'
import { reach } from '../helpers'

const made = new WeakMap<Lab, Map<Experiment, Run>>()
function experiment(lab: Lab, kind: Experiment): Run {
  let runs = made.get(lab)
  if (!runs) made.set(lab, (runs = new Map()))
  let run = runs.get(kind)
  if (!run) {
    const gone = kind === 'gone' ? without(lab.problems, lab.order) : undefined
    const problems = gone?.problems ?? (kind === 'swap' ? swapped(lab.problems) : mixedAnswers(lab.problems, 7))
    run = train(lab.start, problems, gone?.order ?? lab.order)
    runs.set(kind, run)
  }
  return run
}

/** How far a word's twelve numbers went during a training. */
const way = (run: Run, w: number) => {
  const row = (net: Net) => net.a.subarray(w * net.cells, (w + 1) * net.cells)
  const from = row(run.history[0])
  return length(row(run.history[ROUNDS]).map((v, k) => v - from[k]))
}

const [rice, feed, bus] = ['밥', '사료', '버스'].map(word)
const THREE = [
  { w: rice, tone: 'lab-tone-ink' },
  { w: feed, tone: 'lab-tone-base' },
  { w: bus, tone: 'lab-tone-fast' },
]

function Three({ run, basis, scale, tall, label }: { run: Run; basis: Basis; scale: number; tall: number; label: string }) {
  const places = run.history.map((net) => placesOf(net, basis))
  return (
    <WordMap
      label={label}
      places={places[ROUNDS]}
      scale={scale}
      ratio={0.75}
      maxHeight={tall}
      names={THREE.map((t) => t.w)}
      font={16}
      trails={THREE.map((t) => ({ word: t.w, tone: t.tone, points: places.map((p) => p[t.w]) }))}
      starts
      toneOf={(w) => THREE.find((t) => t.w === w)?.tone ?? 'lab-tone-other'}
    />
  )
}

/** The three trainings again from many other starts: counted when the reader comes to it. */
function ManyTimes({ lab }: { lab: Lab }) {
  const { result, progress } = useJob(`seeds:${SEEDS}`, () => manyStarts(lab.problems, SEEDS))
  const seen = result ?? progress ?? { tried: 0, normal: 0, swap: 0, shuffle: 0 }
  const share = (count: number) => count / SEEDS
  const bar = (title: string, note: string, count: number) => (
    <li>
      <span>
        <b>{title}</b> <span className="lab-muted">{note}</span>
      </span>
      <span className="lab-meter" aria-hidden="true">
        <i style={{ width: `${(count / SEEDS) * 100}%` }} />
      </span>
      <b>
        {seen.tried}번 중 {count}
      </b>
    </li>
  )
  return (
    <Box>
      {!result && (
        <p className="lab-working">
          <label>
            지금 {SEEDS}번 가운데 {seen.tried}번째까지 해 봤어요
            <progress value={seen.tried} max={SEEDS} />
          </label>
        </p>
      )}
      <ul className="lab-counts">
        {bar('원래 문제', '', seen.normal)}
        {bar('바꿔치기', result && share(result.swap) < 0.1 ? '거꾸로 됨' : '', seen.swap)}
        {bar('정답 뒤섞기', result && share(result.shuffle) >= 0.3 && share(result.shuffle) <= 0.7 ? '동전 던지기와 비슷' : '', seen.shuffle)}
      </ul>
    </Box>
  )
}

export function Swap({ lab }: { lab: Lab }) {
  const [kind, setKind] = useState<Experiment>('swap')
  const tall = useTall(240, 420)
  const other = experiment(lab, kind)
  const base = lab.base
  const basis = useMemo(() => basisOf([...rowsOf(base.history[ROUNDS]), ...rowsOf(other.history[ROUNDS])]), [base, other])
  const scale = useMemo(() => reach([base, other].flatMap((r) => r.history.flatMap((net) => placesOf(net, basis)))), [base, other, basis])
  const sides = (run: Run) => ({ feed: likeness(run.history[ROUNDS], rice, feed), bus: likeness(run.history[ROUNDS], rice, bus) })
  const was = sides(base)
  const now = sides(other)
  const end = placesOf(other.history[ROUNDS], basis)
  const looksNear = Math.hypot(end[rice][0] - end[feed][0], end[rice][1] - end[feed][1]) < 0.35 * scale && now.feed < 0.3
  const gone = way(experiment(lab, 'gone'), feed)
  const goneRice = way(experiment(lab, 'gone'), rice)
  const mixed = together(experiment(lab, 'shuffle').history[ROUNDS]) < TOGETHER
  const titles: Record<Experiment, string> = { swap: '바꿔치기한 문제', gone: '사료를 뺀 문제', shuffle: '정답을 뒤섞은 문제' }
  const likes = (s: typeof was) => (
    <p className="lab-likes-two">
      <span>
        밥과 사료 <b>{num(s.feed, 2)}</b>
      </span>
      <span>
        밥과 버스 <b>{num(s.bus, 2)}</b>
      </span>
    </p>
  )
  const mapLabel = (title: string, s: typeof was) => `${title}의 낱말 지도. 흰 점에서 출발해 밥, 사료, 버스가 움직였습니다. 밥과 사료의 비슷함 ${num(s.feed, 2)}, 밥과 버스 ${num(s.bus, 2)}.`
  return (
    <Screen
      step="swap"
      looks={[
        {
          name: '문제 바꾸기',
          title: '문제를 바꾸면 지도도 바뀔까요?',
          sub: '“같은 문제에 나와서 모인다”가 맞다면, 문제를 바꿨을 때 지도가 달라져야 해요.',
          controls: (
            <Cards
              legend="어떤 실험을 해 볼까요?"
              value={kind}
              onChange={setKind}
              options={[
                {
                  value: 'swap',
                  title: '사료와 버스를 바꿔치기',
                  text: (
                    <>
                      “고양이는 <em>버스</em>를 먹는다”처럼 엉터리로 가르칩니다.
                    </>
                  ),
                },
                {
                  value: 'gone',
                  title: '사료가 나오는 문제 빼기',
                  text: `문제가 ${lab.problems.length}개에서 ${experiment(lab, 'gone').problems.length}개로 줄어요.`,
                },
                { value: 'shuffle', title: '정답을 마구 뒤섞기', text: '따를 수 있는 규칙이 없어져요.' },
              ]}
            />
          ),
          body: (
            <div className="lab-row">
              <Box title="원래 문제">
                <Three run={base} basis={basis} scale={scale} tall={tall} label={mapLabel('원래 문제', was)} />
                {likes(was)}
              </Box>
              <Box title={titles[kind]} className="lab-box--on">
                <Three run={other} basis={basis} scale={scale} tall={tall} label={mapLabel(titles[kind], now)} />
                {likes(now)}
              </Box>
            </div>
          ),
          say: (
            <>
              {kind === 'swap' && (now.bus > now.feed ? '이번에는 밥 옆에 버스가 왔어요. ' : '밥과 버스의 비슷함이 달라졌어요. ')}
              {kind === 'gone' && (gone === 0 ? `사료는 전혀 움직이지 않았어요(거리 0). 밥은 그대로 움직였습니다(거리 ${num(goneRice, 2)}). ` : `사료가 움직인 거리는 ${num(gone, 2)}, 밥은 ${num(goneRice, 2)}입니다. `)}
              {kind === 'shuffle' && (mixed ? '배울 규칙이 없으니 끼리끼리 모이지 않았어요. ' : '배울 규칙이 없는데도 얼마나 모이는지 볼 수 있어요. ')}
              처음 자리는 똑같고 <b>바꾼 것은 문제뿐</b>이에요.
              {looksNear && ` 지도에서 ${josa(WORDS[feed], '이')} 가까워 보여도 숫자로 재면 비슷함이 ${num(now.feed, 2)}뿐입니다.`}
            </>
          ),
        },
        {
          name: '여러 번 하기',
          title: '혹시 우연은 아닐까요?',
          sub: `처음 자리를 바꿔 가며 ${SEEDS}번씩 해 보고, 밥이 버스보다 사료와 더 비슷해진 횟수를 셌어요.`,
          body: <ManyTimes lab={lab} />,
        },
      ]}
    />
  )
}

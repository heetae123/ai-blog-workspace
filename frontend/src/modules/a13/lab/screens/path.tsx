// What one problem does, then the way of every word.
import { useMemo } from 'react'
import { Box, Slider } from '../controls'
import { best, forward, ROUNDS, solved } from '../engine'
import { grouped, percent } from '../format'
import { useRounds, useTall, useWidth } from '../hooks'
import { Kinds, Mark } from '../pictures/marks'
import { WordMap } from '../pictures/WordMap'
import { placesOf, TOGETHER, together, type Point } from '../projection'
import { Screen } from '../Screen'
import type { Lab } from '../start'
import { GROUP_OF, josa, WORDS, written } from '../words'
import { reach, roundsText } from '../helpers'

const FILM = [0, 3, 10, 20, ROUNDS]

export function Path({ lab }: { lab: Lab }) {
  const { round, playing, choose, play } = useRounds()
  const tall = useTall(300, 640)
  const places = useMemo(() => lab.base.history.map((net) => placesOf(net, lab.basis)), [lab])
  const scale = useMemo(() => reach(places.flat()), [places])
  const total = lab.problems.length
  const rightAt = useMemo(() => new Map(FILM.map((r) => [r, solved(lab.base.history[r], lab.problems, lab.fits)])), [lab])
  const gathered = together(lab.base.history[ROUNDS]) >= TOGETHER
  const trails = WORDS.map((_, w) => ({ word: w, points: places.slice(0, round + 1).map((p) => p[w]) }))
  return (
    <Screen
      step="path"
      looks={[
        {
          name: '다섯 장면',
          title: '처음에는 뭉쳐 있다가 제자리를 찾아가요',
          sub: '같은 지도를 다섯 번 찍은 사진이에요. 점 하나가 낱말 하나입니다.',
          body: (
            <Box>
              <Kinds />
              <ol className="lab-film">
                {FILM.map((r) => (
                  <li key={r}>
                    <b>{roundsText(r)}</b>
                    <svg viewBox="0 0 146 112" aria-hidden="true">
                      {places[r].map(([px, py], w) => (
                        <Mark key={w} group={GROUP_OF[w]} x={73 + (px / scale) * 62} y={56 - (py / scale) * 48} r={3.4} />
                      ))}
                    </svg>
                    <span>
                      {total}문제 중 <b>{rightAt.get(r)}개</b> 맞힘
                    </span>
                  </li>
                ))}
              </ol>
            </Box>
          ),
          say: (
            <>
              <b>처음 자리는 제비뽑기예요.</b> 아직 아무것도 모르니 아무 데나 놓습니다.
            </>
          ),
        },
        {
          name: '걸어온 길',
          title: '낱말이 걸어간 길을 따라가 봐요',
          sub: '점은 지금 자리, 선은 걸어온 길이에요.',
          controls: (
            <>
              <Slider label="연습한 횟수" en="rounds" value={round} min={0} max={ROUNDS} onChange={choose} text={roundsText(round)} hint="밀면 점이 길을 따라 움직여요" />
              <button type="button" className="lab-small-button" onClick={play} disabled={playing}>
                ▶ 처음부터 움직여 보기
              </button>
            </>
          ),
          body: (
            <Box>
              <Kinds />
              <WordMap
                label={`낱말 지도, ${roundsText(round)}. 점은 지금 자리이고 선은 처음부터 걸어온 길입니다. ${round === ROUNDS && gathered ? '같은 종류의 낱말끼리 모여 있습니다.' : ''}`}
                places={places[round]}
                scale={scale}
                ratio={0.64}
                maxHeight={tall}
                trails={trails}
                starts
              />
            </Box>
          ),
          say: (
            <>
              <b>종류는 알려 주지 않았어요.</b> 색과 모양은 보기 쉽게 사람이 붙인 것입니다. {gathered ? '신경망은 문제만 풀었는데 저절로 모였어요.' : '신경망은 문제만 풀었어요.'}
            </>
          ),
        },
      ]}
    />
  )
}

/** The two words of the first problem before and after it, close up, with their steps drawn many times longer. */
function Nudged({ before, after, words }: { before: Point[]; after: Point[]; words: [number, number] }) {
  const [ref, width] = useWidth(330)
  const tall = useTall(240, 420)
  const height = Math.round(Math.min(tall, width * 0.8))
  const [a, c] = words
  const span = (Math.max(Math.abs(before[a][0] - before[c][0]), Math.abs(before[a][1] - before[c][1])) || 0.1) * 2.1
  const mid = [(before[a][0] + before[c][0]) / 2, (before[a][1] + before[c][1]) / 2]
  const at = ([x, y]: Point): [number, number] => [width / 2 + ((x - mid[0]) / span) * height, height / 2 - ((y - mid[1]) / span) * height]
  const step = Math.hypot(after[a][0] - before[a][0], after[a][1] - before[a][1])
  const times = Math.max(1, Math.round((0.26 * span) / (step || 1)))
  const others = before.map((p, w) => [w, at(p)] as const).filter(([w, [x, y]]) => w !== a && w !== c && x > 8 && x < width - 8 && y > 8 && y < height - 8)
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={height} role="img" aria-label={`${josa(WORDS[a], '과')} ${WORDS[c]}의 점이 같은 쪽으로 조금 움직였습니다. 화살표는 ${times}배로 키웠습니다.`}>
        <defs>
          <marker id="lab-step" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto">
            <path className="lab-arrow-head" d="M0 0L10 5L0 10z" />
          </marker>
        </defs>
        {others.map(([w, [x, y]]) => (
          <circle key={w} className="lab-dot lab-tone-other" cx={x} cy={y} r="5" />
        ))}
        {words.map((w) => {
          const [x, y] = at(before[w])
          const [tx, ty] = at([before[w][0] + (after[w][0] - before[w][0]) * times, before[w][1] + (after[w][1] - before[w][1]) * times])
          return (
            <g key={w}>
              <line className="lab-arrow" x1={x} y1={y} x2={tx} y2={ty} markerEnd="url(#lab-step)" />
              <Mark group={GROUP_OF[w]} x={x} y={y} r={9} />
              <text className="lab-name" x={x} y={y + 28} textAnchor="middle" fontSize={16}>
                {WORDS[w]}
              </text>
            </g>
          )
        })}
      </svg>
      <p className="lab-small">화살표는 {times}배로 키워 그렸어요. 회색 점은 다른 낱말</p>
    </div>
  )
}

function Bar({ label, share, tone }: { label: string; share: number; tone: string }) {
  return (
    <div className={`lab-bar-row ${tone}`}>
      <span>{label}</span>
      <span className="lab-meter" aria-hidden="true">
        <i style={{ width: `${Math.min(100, share * 1500)}%` }} />
      </span>
      <b>{percent(share)}</b>
    </div>
  )
}

export function OneProblem({ lab }: { lab: Lab }) {
  const [x, y, answer] = lab.problem
  const before = forward(lab.start, x, y).p
  const after = forward(lab.first, x, y).p
  const top = best(before)
  const [rival] = top === answer ? [...before.keys()].filter((w) => w !== answer).sort((a, b) => before[b] - before[a]) : [top]
  const parts = written(lab.problem)
  const steps = lab.problems.length * ROUNDS
  const right = best(after) === answer
  const quiz = (filled?: number) => (
    <p className="lab-quiz">
      {parts[0]} {parts[1]} {filled === undefined ? <span className="lab-quiz-gap">?</span> : <span className="lab-blank">{WORDS[filled]}</span>}
    </p>
  )
  return (
    <Screen
      step="one"
      looks={[
        {
          name: '문제 보기',
          title: '빈칸에 들어갈 말은 무엇일까요?',
          sub: '글에서 낱말 하나를 가리고, 나머지 두 낱말만 보여 줘요.',
          body: quiz(),
          say: (
            <>
              사람은 바로 <b>‘{WORDS[answer]}’</b>라고 답하지만, 신경망은 아직 아무것도 배우지 않았어요.
            </>
          ),
        },
        {
          name: '찍어 보기',
          title: before[top] < 0.1 ? '처음에는 아무거나 찍어요' : '배우기 전에 이렇게 답해요',
          sub: `낱말 ${WORDS.length}개에 저마다 확률을 줘요. 1등과 정답만 견주면 이래요.`,
          body: (
            <div className="lab-big-bars">
              {quiz(top)}
              <Bar label={WORDS[rival]} share={before[rival]} tone="lab-tone-fast" />
              <Bar label={WORDS[answer]} share={before[answer]} tone="lab-tone-base" />
            </div>
          ),
          say: (
            <>
              1등은 <b>{WORDS[top]}</b>, 정답은 <b>{WORDS[answer]}</b>. {top === answer ? <b className="lab-good">맞혔어요.</b> : <b className="lab-bad">틀렸어요.</b>}
            </>
          ),
        },
        {
          name: '전선 고치기',
          title: '틀린 만큼 전선을 조금 고쳐요',
          sub: '정답 쪽 전선은 세게, 다른 쪽 전선은 약하게 고칩니다.',
          body: (
            <div className="lab-big-bars">
              <h2>‘{WORDS[answer]}’라고 답할 확률</h2>
              <Bar label="고치기 전" share={before[answer]} tone="lab-tone-other" />
              <Bar label="고친 뒤" share={after[answer]} tone="lab-tone-base" />
            </div>
          ),
          say: (
            <>
              한 번 고쳐서{' '}
              <b>
                {percent(before[answer])} → {percent(after[answer])}
              </b>
              . {right ? '이제 맞혔어요.' : after[answer] > before[answer] ? '아직 틀리지만 조금 나아졌어요.' : '아직 나아지지 않았어요.'}
            </>
          ),
        },
        {
          name: '점이 움직임',
          title: '전선을 고치면 점이 움직여요',
          sub: (
            <>
              이 문제에 나온{' '}
              <b>
                {josa(WORDS[x], '과')} {WORDS[y]}만
              </b>{' '}
              움직여요. 다른 낱말은 그대로입니다.
            </>
          ),
          body: (
            <Box>
              <Nudged before={placesOf(lab.start, lab.basis)} after={placesOf(lab.first, lab.basis)} words={[x, y]} />
            </Box>
          ),
          say: (
            <>
              한 번에는 아주 조금이에요. {lab.problems.length}문제를 {ROUNDS}바퀴, 모두 <b>{grouped(steps)}번</b> 되풀이하면 크게 옮겨 갑니다.
            </>
          ),
        },
      ]}
    />
  )
}

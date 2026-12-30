// Why 밥 and 사료 come together, then the same for any word on the map.
import { useMemo, useState } from 'react'
import { Box, Choice } from '../controls'
import { ROUNDS } from '../engine'
import { num } from '../format'
import { useTall } from '../hooks'
import type { Look } from '../Looks'
import { Chart } from '../pictures/Chart'
import { Kinds, Mark } from '../pictures/marks'
import { WordMap } from '../pictures/WordMap'
import { likeness, placesOf } from '../projection'
import { Screen } from '../Screen'
import type { Lab } from '../start'
import { GROUP_OF, josa, quoted, role, V, word, WORDS, written } from '../words'
import { contexts, reach, rounds, shared } from '../helpers'


const [rice, feed, bus] = ['밥', '사료', '버스'].map(word)

/** A problem as a sentence, the answer standing in brackets where the blank is. */
function Sentence({ own, other, answer }: { own: number; other: number; answer: number }) {
  const parts = written([own, other, answer])
  return (
    <>
      {parts.map((part, at) => {
        if (at === role(answer))
          return (
            <span key={at} className="lab-filled">
              ( {WORDS[answer]} ){' '}
            </span>
          )
        if (at === role(own))
          return (
            <span key={at}>
              <b>{WORDS[own]}</b>
              {part.slice(WORDS[own].length)}{' '}
            </span>
          )
        return <span key={at}>{part} </span>
      })}
    </>
  )
}

export function Why({ lab }: { lab: Lab }) {
  const tall = useTall(260, 460)
  const pairs = useMemo(() => {
    const mine = [...contexts(lab.problems, rice)].sort(([, a], [, b]) => role(b.answer) - role(a.answer))
    const theirs = contexts(lab.problems, feed)
    return mine.map(([k, context]) => ({ ...context, same: theirs.has(k) }))
  }, [lab])
  const buses = [...contexts(lab.problems, bus).values()].filter((c) => role(c.answer) === 2)
  // Three buses with different places, then how many problems are the same as those of 밥.
  const busRows = buses.filter((c, i) => buses.findIndex((d) => d.other === c.other) === i).filter((_, i) => i % 2 === 0).slice(0, 3)
  const withFeed = pairs.filter((p) => p.same).length
  const withBus = shared(lab.problems, rice, bus)
  const curves = [
    { other: feed, tone: 'lab-tone-base', name: '밥과 사료' },
    { other: bus, tone: 'lab-tone-fast', name: '밥과 버스' },
  ].map((c) => ({ ...c, values: lab.base.history.map((net) => likeness(net, rice, c.other)) }))
  const [near, far] = curves
  const last = (c: typeof near) => c.values[ROUNDS]
  const low = Math.min(-0.5, Math.floor(Math.min(...far.values, ...near.values) * 2) / 2)
  const riceColumn = (rows: typeof pairs) => (
    <div className="lab-column">
      <h3 className="lab-head-base">밥</h3>
      <ul>
        {rows.map((p) => (
          <li key={`${p.other},${p.answer}`}>
            <Sentence own={rice} other={p.other} answer={p.answer} />
          </li>
        ))}
      </ul>
    </div>
  )
  return (
    <Screen
      step="why"
      looks={[
        {
          name: '같은 문제',
          title: '밥과 사료는 같은 문제에 나와요',
          sub: '괄호 안이 정답이에요. 밥 자리에 사료를 넣어도 정답이 똑같아요.',
          body: (
            <div className="lab-same">
              {riceColumn(pairs)}
              <ul className="lab-equals" aria-hidden="true">
                {pairs.map((p) => (
                  <li key={`${p.other},${p.answer}`}>{p.same ? '=' : ''}</li>
                ))}
              </ul>
              <div className="lab-column">
                <h3 className="lab-head-base">사료</h3>
                <ul>
                  {pairs.map((p) => (
                    <li key={`${p.other},${p.answer}`}>{p.same ? <Sentence own={feed} other={p.other} answer={p.answer} /> : '같은 문제 없음'}</li>
                  ))}
                </ul>
              </div>
            </div>
          ),
          say: (
            <>
              밥이 나오는 문제 {pairs.length}개 중 <b>{withFeed}개</b>가 사료에도 있어요. 그때마다 둘이 <b>비슷한 쪽으로</b> 밀립니다.
            </>
          ),
        },
        {
          name: '다른 문제',
          title: withBus === 0 ? '밥과 버스는 겹치는 문제가 없어요' : '밥과 버스는 겹치는 문제가 적어요',
          sub: '버스는 먹는 것이 아니라 타는 것이라서, 정답이 달라요.',
          body: (
            <div className="lab-same">
              {riceColumn(pairs.slice(0, 3))}
              <ul className="lab-equals lab-equals--not" aria-hidden="true">
                {busRows.map((c) => (
                  <li key={c.other}>≠</li>
                ))}
              </ul>
              <div className="lab-column">
                <h3 className="lab-head-fast">버스</h3>
                <ul>
                  {busRows.map((c) => (
                    <li key={c.other}>
                      <Sentence own={bus} other={c.other} answer={c.answer} />
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ),
          say: (
            <>
              함께 있는 문제가 <b>{withBus}개</b>예요. 그래서 둘은 서로 <b>다른 쪽으로</b> 밀립니다.
            </>
          ),
        },
        {
          name: '비슷해진 정도',
          title: '그래서 밥과 사료만 비슷해졌어요',
          sub: '1이면 똑같고, 0이면 상관없고, 그 아래는 반대라는 뜻이에요.',
          body: (
            <Box>
              <Chart
                label={`연습한 횟수에 따른 비슷함. 밥과 사료는 ${num(near.values[0], 2)}에서 ${num(last(near), 2)}로, 밥과 버스는 ${num(far.values[0], 2)}에서 ${num(last(far), 2)}로 바뀌었습니다.`}
                lines={curves.map((c) => ({ ys: c.values, tone: c.tone, name: `${c.name} ${num(last(c), 2)}`, thick: true }))}
                x={[0, ROUNDS]}
                y={[low, 1.05]}
                xTicks={rounds}
                yTicks={[low, 0, 0.5, 1].map((v) => [v, num(v, v % 1 ? 1 : 0)] as const)}
                xName="연습한 횟수(바퀴)"
                height={tall}
                names={160}
                spots={curves.map((c) => ({ x: ROUNDS, y: last(c), tone: c.tone }))}
              />
            </Box>
          ),
          say: (
            <>
              <b>사람도 이렇게 짐작해요.</b> “고양이가 <b>츄릅</b>을 먹는다”를 보면, 츄릅을 몰라도 먹을 것이라고 알게 되지요.
            </>
          ),
        },
      ]}
    />
  )
}

export function AnyWord({ lab }: { lab: Lab }) {
  const [chosen, setChosen] = useState(word('고양이'))
  const tall = useTall(300, 640)
  const last = lab.base.history[ROUNDS]
  const places = useMemo(() => placesOf(last, lab.basis), [lab, last])
  const alike = WORDS.map((_, w) => likeness(last, chosen, w))
  const others = WORDS.map((_, w) => w)
    .filter((w) => w !== chosen)
    .sort((a, b) => alike[b] - alike[a])
  const near = others.slice(0, 3)
  const far = others[others.length - 1]
  // The pair that looks closest on the map although its twelve numbers are not alike.
  const trap = useMemo(() => {
    let found: { a: number; b: number; alike: number; apart: number } | undefined
    for (let a = 0; a < V; a++)
      for (let b = 0; b < a; b++) {
        const value = likeness(last, a, b)
        const apart = Math.hypot(places[a][0] - places[b][0], places[a][1] - places[b][1])
        if (value < 0.3 && (!found || apart < found.apart)) found = { a: b, b: a, alike: value, apart }
      }
    return found && found.apart < 0.25 * reach(places) ? found : undefined
  }, [last, places])
  const item = (w: number) => (
    <li key={w}>
      <span className="lab-alike">
        <svg width="14" height="14" aria-hidden="true">
          <Mark group={GROUP_OF[w]} x={7} y={7} r={5.5} />
        </svg>
        <b>{WORDS[w]}</b>
        <span>
          비슷함 <b>{num(alike[w], 2)}</b>
        </span>
      </span>
      <small>
        똑같은 문제 <b>{shared(lab.problems, chosen, w)}개</b>
      </small>
    </li>
  )
  const looks: Look[] = [
    {
      name: '눌러 보기',
      title: '아무 낱말이나 눌러 보세요',
      sub: '가장 비슷해진 낱말 셋을 줄로 이어 드려요.',
      controls: (
        <>
          <Choice label="낱말 고르기" value={chosen} options={WORDS.map((text, w) => [w, text] as const)} onChange={setChosen} />
          <h2 className="lab-h">{quoted(WORDS[chosen], '과')} 비슷해진 낱말</h2>
          <ul className="lab-likes">{near.map(item)}</ul>
          <h2 className="lab-h">가장 다른 낱말</h2>
          <ul className="lab-likes">{item(far)}</ul>
        </>
      ),
      body: (
        <Box>
          <Kinds />
          <WordMap
            label={`낱말 지도. ${josa(WORDS[chosen], '과')} 가장 비슷한 낱말은 ${near.map((w) => `${WORDS[w]} ${num(alike[w], 2)}`).join(', ')}입니다.`}
            places={places}
            scale={reach(places)}
            ratio={0.6}
            maxHeight={tall}
            selected={chosen}
            strong={near}
            lines={near.map((w) => [chosen, w] as const)}
            onPick={setChosen}
          />
        </Box>
      ),
    },
  ]
  if (trap)
    looks.push({
      name: '조심할 점',
      title: '지도에서 가까워도 다를 수 있어요',
      sub: `신경망은 낱말 하나를 숫자 ${last.cells}개로 적는데, 종이에는 2개만 그릴 수 있어요.`,
      body: (
        <Box>
          <WordMap
            label={`낱말 지도에서 ${josa(WORDS[trap.a], '과')} ${josa(WORDS[trap.b], '은')} 붙어 보이지만 실제 비슷함은 ${num(trap.alike, 2)}뿐입니다.`}
            places={places}
            scale={reach(places)}
            ratio={0.6}
            maxHeight={tall - 60}
            strong={[trap.a, trap.b]}
            selected={trap.a}
            lines={[[trap.a, trap.b]]}
          />
        </Box>
      ),
      say: (
        <>
          ‘{WORDS[trap.a]}’{josa(WORDS[trap.a], '과').slice(WORDS[trap.a].length)} ‘{WORDS[trap.b]}’{josa(WORDS[trap.b], '은').slice(WORDS[trap.b].length)} 붙어 보이지만 실제 비슷함은 <b>{num(trap.alike, 2)}</b>뿐이에요. 그림보다 <b>숫자가 진짜</b>입니다.
        </>
      ),
      warn: true,
    })
  return <Screen step="word" looks={looks} />
}

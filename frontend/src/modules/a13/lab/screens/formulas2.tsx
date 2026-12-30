// The formulas of the loss, the slope, the correction and the likeness.
import { useMemo, useState } from 'react'
import { Box, Choice, Rounding, Slider } from '../controls'
import { forward, meanLoss, ranked, ROUNDS } from '../engine'
import { bracketed, num, percent, signed } from '../format'
import { useWidth } from '../hooks'
import { cosine, dot, length, likeness } from '../projection'
import { Screen } from '../Screen'
import { josa, V, WORDS } from '../words'
import type { FormulaProps } from './formulas'
import { Chooser, Frac, M, Rule, Step, Symbols } from './math'
import { countText, facts, RATES, rightAnswers } from '../helpers'
import { Angle } from '../pictures/Angle'

/** How often e is multiplied to reach a number: the loss on a ruler. */
function Ruler({ loss, times }: { loss: number; times: number }) {
  const [ref, width] = useWidth(700)
  const max = Math.max(4.8, Math.ceil(loss))
  const x = (v: number) => 24 + (v / max) * (width - 70)
  const marks = Array.from({ length: Math.floor(max) + 1 }, (_, v) => v)
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={170} role="img" aria-label={`e를 ${loss.toFixed(2)}번 곱하면 ${times.toFixed(0)}이 됩니다. 이 ${loss.toFixed(2)}가 손실입니다.`}>
        <line className="lab-axis" x1="24" x2={width - 20} y1="84" y2="84" strokeWidth="2" />
        {marks.map((v) => (
          <g key={v}>
            <line className="lab-axis" x1={x(v)} x2={x(v)} y1="76" y2="92" strokeWidth="2" />
            <text className="lab-tick" x={x(v)} y="114" textAnchor="middle">
              {v}번
            </text>
            <text className="lab-name" x={x(v)} y="62" textAnchor="middle" fontSize="16">
              {Math.exp(v).toFixed(v > 2 ? 0 : v ? 1 : 0)}
            </text>
          </g>
        ))}
        <circle className="lab-spot lab-tone-fast" cx={x(loss)} cy="84" r="9" />
        <line className="lab-lead" x1={x(loss)} y1="74" x2={x(loss) + 18} y2="30" />
        <text className="lab-line-name lab-tone-fast" x={x(loss) + 22} y="26" fontSize="17">
          {times.toFixed(0)}
        </text>
        <text className="lab-line-name lab-tone-fast" x={x(loss)} y="142" textAnchor="middle" fontSize="17">
          {loss.toFixed(2)}번 = 손실
        </text>
        <text className="lab-tick" x="4" y="166">
          위는 곱한 결과, 아래는 곱한 횟수
        </text>
      </svg>
    </div>
  )
}

export function FormulaLoss({ lab, picks, onPick }: FormulaProps) {
  const f = facts(lab, picks)
  const p = f.p[f.answer]
  const last = lab.base.history[ROUNDS]
  const end = forward(last, f.x, f.y).p[f.answer]
  const startLoss = useMemo(() => meanLoss(lab.start, lab.problems), [lab])
  const guess = Math.log(V)
  const rows: [string, number][] = [
    ['완벽하게 맞힘', 1],
    ['다 배운 뒤', end],
    ['반반', 0.5],
    ['한 번 고친 뒤', f.p1],
    ['배우기 전', p],
    ['거의 안 믿음', 0.01],
  ]
  const rule = (now?: readonly number[]) => (
    <Rule now={now} read={now ? undefined : '정답에 준 확률에 ln을 씌우고, 앞에 빼기를 붙인다.'}>
      <M c={0}>L</M> = − <M c={1}>ln</M> <M c={2}>p</M>
    </Rule>
  )
  return (
    <Screen
      step="f-loss"
      looks={[
        {
          name: '글자 뜻',
          title: '정답에 준 확률 하나만 보고 채점해요',
          sub: '먼저 식에 나오는 글자가 무엇인지 봐요.',
          controls: <Chooser lab={lab} picks={picks} onPick={onPick} />,
          body: (
            <>
              {rule()}
              <Symbols
                rows={[
                  ['L', 0, <><b>손실.</b> 작을수록 잘 맞힌 거예요</>, f.loss.toFixed(2)],
                  ['ln', 1, <><b>자연로그.</b> e를 몇 번 곱해야 그 수가 되나</>],
                  ['p', 2, `정답 ‘${WORDS[f.answer]}’에 준 확률`, p.toFixed(4)],
                  ['−', undefined, '1보다 작은 수의 ln은 늘 −라서, 앞에 −를 붙여 +로 바꾸기'],
                ]}
              />
            </>
          ),
        },
        {
          name: 'ln 읽기',
          title: 'ln은 “e를 몇 번 곱했나”예요',
          sub: `확률 ${percent(p)}는 ${(1 / p).toFixed(0)}번 중 한 번 꼴이에요. 1에서 시작해 e를 몇 번 곱해야 ${(1 / p).toFixed(0)}까지 갈까요?`,
          body: (
            <>
              {rule([1, 2])}
              <Box>
                <Ruler loss={f.loss} times={1 / p} />
              </Box>
            </>
          ),
          say: (
            <>
              <b>{f.loss.toFixed(2)}번</b>이에요. 이 횟수가 바로 손실입니다.
            </>
          ),
        },
        {
          name: '채점해 보기',
          title: '여러 확률로 채점해 봐요',
          sub: '잘 맞힐수록 0에 가깝고, 못 믿을수록 빠르게 커져요.',
          body: (
            <>
              {rule([0])}
              <Box>
                <table className="lab-table">
                  <thead>
                    <tr>
                      <th scope="col">언제</th>
                      <th scope="col">정답에 준 확률 p</th>
                      <th scope="col">ln p</th>
                      <th scope="col">손실 −ln p</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(([when, value]) => (
                      <tr key={when} className={when === '배우기 전' ? 'lab-answer' : undefined}>
                        <th scope="row">{when}</th>
                        <td>{percent(value)}</td>
                        <td>{num(Math.log(value), 2)}</td>
                        <td>{num(-Math.log(value), 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>
            </>
          ),
          say: (
            <>
              낱말 {V}개 중 하나를 그냥 찍으면 손실은 ln {V} = <b>{guess.toFixed(2)}</b>예요. 배우기 전의 평균 손실이 {startLoss.toFixed(2)}이니, {Math.abs(startLoss - guess) < 0.2 ? '정말로 찍는 수준이었어요.' : '견주어 보세요.'}
            </>
          ),
        },
      ]}
    />
  )
}

export function FormulaGradient({ lab, picks, onPick }: FormulaProps) {
  const f = facts(lab, picks)
  const k = f.k
  const top = ranked(Float64Array.from(f.back, Math.abs)).slice(0, 4)
  const rest = f.S - top.reduce((s, w) => s + f.back[w], 0)
  const part = (formula: string, tone: number, title: string, note: string, value: string) => (
    <div className={`lab-part lab-t${tone}`}>
      <b>{title}</b>
      <M>{formula}</M>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  )
  const times = <span className="lab-times">×</span>
  const rule = (now?: readonly number[]) => (
    <Rule now={now} read={now ? undefined : '틀린 만큼을 전선 세기대로 모으고, 눌렀던 만큼 줄이고, 두 낱말이 반씩 나눈다.'}>
      <M c={4}>∂L/∂a</M> = <M c={1}>Σ w(p−y)</M> × <M c={2}>(1−h²)</M> × <M c={3}>½</M>
    </Rule>
  )
  return (
    <Screen
      step="f-gradient"
      looks={[
        {
          name: '글자 뜻',
          title: '틀린 만큼을 거꾸로 돌려보내요',
          sub: '먼저 식에 나오는 글자가 무엇인지 봐요.',
          controls: <Chooser lab={lab} picks={picks} onPick={onPick} cell />,
          body: (
            <>
              {rule()}
              <Symbols
                rows={[
                  ['∂L/∂a', 4, `‘${WORDS[f.x]}’ ${k + 1}번 전선을 밀 때 손실이 변하는 정도`, num(f.g)],
                  ['p − y', 1, <><b>틀린 만큼.</b> 찍은 확률 p에서 정답표 y를 뺀 것</>, num(f.d[f.answer])],
                  ['w', undefined, `${k + 1}번 칸에서 그 낱말로 가는 전선`, num(f.wk[f.answer])],
                  ['1 − h²', 2, 'tanh로 누른 곳의 가파르기. 많이 누를수록 작아요', num(f.flat)],
                  ['½', 3, '앞에서 두 낱말을 2로 나눴기 때문', '0.5'],
                ]}
              />
            </>
          ),
        },
        {
          name: '모으기',
          title: '낱말마다 틀린 만큼을 모아요',
          sub: `낱말마다 ‘전선 × 틀린 만큼’을 하고 모두 더해요. 가장 크게 보탠 넷만 적었어요.`,
          body: (
            <>
              {rule([1])}
              <Box>
                <table className="lab-table">
                  <thead>
                    <tr>
                      <th scope="col">낱말</th>
                      <th scope="col">전선 w</th>
                      <th scope="col">틀린 만큼 p − y</th>
                      <th scope="col">곱하면</th>
                    </tr>
                  </thead>
                  <tbody>
                    {top.map((w) => (
                      <tr key={w} className={w === f.answer ? 'lab-answer' : undefined}>
                        <th scope="row">
                          {WORDS[w]}
                          {w === f.answer && ' (정답)'}
                        </th>
                        <td>{num(f.wk[w])}</td>
                        <td>{num(f.d[w])}</td>
                        <td>{num(f.back[w])}</td>
                      </tr>
                    ))}
                    <tr className="lab-muted">
                      <th scope="row">나머지 {V - 4}개</th>
                      <td />
                      <td />
                      <td>{num(rest)}</td>
                    </tr>
                    <tr className="lab-total">
                      <th scope="row">모두 더하면 (Σ)</th>
                      <td />
                      <td />
                      <td>{num(f.S)}</td>
                    </tr>
                  </tbody>
                </table>
              </Box>
              <Rounding />
            </>
          ),
        },
        {
          name: '곱하기',
          title: '세 조각을 곱하면 기울기예요',
          sub: '앞에서 모은 것을 누른 만큼 줄이고, 두 낱말이 반씩 나눠요.',
          body: (
            <>
              {rule([2, 3, 4])}
              <div className="lab-parts">
                {part('Σ w(p−y)', 1, '틀린 만큼 모으기', `낱말 ${V}개에서 돌아온 값의 합`, num(f.S))}
                {times}
                {part('1 − h²', 2, '누른 만큼 줄이기', `1 − ${bracketed(f.h[k])}²`, num(f.flat))}
                {times}
                {part('½', 3, '반씩 나누기', `${josa(WORDS[f.x], '과')} ${josa(WORDS[f.y], '이')} 반반`, '0.5')}
                <span className="lab-times">=</span>
                {part('∂L/∂a', 4, '기울기', '밀어서 잰 값과 같아요', num(f.g))}
              </div>
            </>
          ),
          say: (
            <>
              뒤에서 앞으로 곱해 오는 이 방법을 <b>역전파(backpropagation)</b>, 조각을 이어서 곱하는 규칙을 <b>연쇄법칙</b>이라고 해요.
            </>
          ),
        },
      ]}
    />
  )
}

export function FormulaUpdate({ lab, picks, onPick }: FormulaProps) {
  const [rateAt, setRateAt] = useState(RATES.indexOf(lab.base.rate))
  const rate = RATES[rateAt]
  const f = facts(lab, picks, rate)
  const k = f.k
  const card = (who: number, from: number, to: number) => (
    <div className="lab-part lab-part--plain">
      <b>
        {WORDS[who]}의 {k + 1}번 전선
      </b>
      <span className="lab-nums">
        {num(from)} − {rate} × {bracketed(f.g)}
      </span>
      <strong className="lab-blue">= {num(to)}</strong>
    </div>
  )
  const right = (value: number) => rightAnswers(lab, lab.run(lab.start.cells, value), ROUNDS)
  const rows = [
    [0.01, '느림'],
    [0.1, '알맞음'],
    [1, '너무 빠름'],
  ] as const
  const rule = (now?: readonly number[]) => (
    <Rule now={now} read={now ? undefined : '지금 값에서, 배우는 속도와 기울기를 곱한 만큼 뺀 것을 새 값으로 한다.'}>
      <M c={0}>a</M> ← <M c={0}>a</M> − <M c={5}>η</M> × <M c={4}>∂L/∂a</M>
    </Rule>
  )
  return (
    <Screen
      step="f-update"
      looks={[
        {
          name: '글자 뜻',
          title: '기울기의 반대쪽으로 조금만 옮겨요',
          sub: '먼저 식에 나오는 글자가 무엇인지 봐요.',
          controls: <Chooser lab={lab} picks={picks} onPick={onPick} cell />,
          body: (
            <>
              {rule()}
              <Symbols
                rows={[
                  ['a', 0, `고칠 전선. ‘${WORDS[f.x]}’의 ${k + 1}번`, num(f.ar)],
                  ['←', undefined, <>오른쪽을 계산해서 왼쪽에 <b>새로 넣기</b></>],
                  ['η', 5, <><b>에타.</b> 한 걸음의 크기, 배우는 속도</>, String(rate)],
                  ['∂L/∂a', 4, '앞에서 구한 기울기', num(f.g)],
                ]}
              />
            </>
          ),
          say: (
            <>
              <b>왜 빼나요?</b> 기울기는 손실이 <b>커지는</b> 쪽을 가리켜요. 줄이고 싶으니 반대로 갑니다.
            </>
          ),
        },
        {
          name: '한 걸음',
          title: '숫자를 넣어 한 걸음 가 봐요',
          sub: `문제에 나온 두 낱말의 ${k + 1}번 전선을 고칩니다.`,
          body: (
            <>
              {rule([0, 4, 5])}
              <div className="lab-parts">
                {card(f.x, f.ar, f.ar1)}
                {card(f.y, f.ac, f.ac1)}
              </div>
            </>
          ),
          say: (
            <>
              두 낱말의 기울기가 <b>{num(f.g)}로 똑같아서</b> 같은 쪽으로 같은 만큼 움직여요. 점 두 개가 나란히 움직인 까닭입니다.
            </>
          ),
        },
        {
          name: '다시 풀기',
          title: '고친 뒤에 같은 문제를 다시 풀면',
          sub: `전선 ${lab.start.a.length + lab.start.out.length}개와 기본값 ${lab.start.b.length + lab.start.c.length}개를 모두 이렇게 고친 결과예요.`,
          controls: <Slider label="배우는 속도 η" en="learning rate" value={rateAt} min={0} max={RATES.length - 1} onChange={setRateAt} text={rate === 1 ? '1.0' : String(rate)} hint="바꾸면 한 걸음의 크기가 달라져요" />,
          body: (
            <div className="lab-parts lab-parts--big">
              <div className="lab-part lab-part--plain">
                <span>정답에 준 확률</span>
                <strong>
                  {percent(f.p[f.answer])} <span className="lab-blue">→ {percent(f.p1)}</span>
                </strong>
              </div>
              <div className="lab-part lab-part--plain">
                <span>손실</span>
                <strong>
                  {f.loss.toFixed(2)} <span className="lab-blue">→ {f.loss1.toFixed(2)}</span>
                </strong>
              </div>
            </div>
          ),
          say: f.p1 < f.p[f.answer] ? '한 걸음이 너무 커서 오히려 나빠졌어요.' : '정답에 준 확률이 오르고 손실이 줄었어요.',
        },
        {
          name: '속도 견주기',
          title: '빠르게 가면 더 좋을까요?',
          sub: `같은 연습을 ${ROUNDS}바퀴 했을 때, 속도마다 맞힌 문제를 셌어요.`,
          body: (
            <>
              {rule([5])}
              <Box>
                <table className="lab-table">
                  <thead>
                    <tr>
                      <th scope="col">속도 η</th>
                      <th scope="col">이번에 고칠 양</th>
                      <th scope="col">맞힌 문제</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(([value, name]) => (
                      <tr key={value} className={value === 0.1 ? 'lab-answer' : undefined}>
                        <th scope="row">
                          {value === 1 ? '1.0' : value} {name}
                        </th>
                        <td>{signed(-value * f.g, 4)}</td>
                        <td>
                          {countText(right(value))} / {lab.problems.length}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Box>
            </>
          ),
        },
      ]}
    />
  )
}

/** Two words as arrows with the angle that their twelve numbers make. */
export function FormulaLikeness({ lab, picks, onPick }: FormulaProps) {
  const [a, b, c] = picks.words
  const last = lab.base.history[ROUNDS]
  const cells = last.cells
  const rowOf = (w: number) => Array.from(last.a.subarray(w * cells, (w + 1) * cells))
  const pair = (other: number) => {
    const [mine, theirs] = [rowOf(a), rowOf(other)]
    const before = likeness(lab.start, a, other)
    return { other, mine, theirs, dot: dot(mine, theirs), na: length(mine), nb: length(theirs), cos: cosine(mine, theirs), before }
  }
  const pairs = [
    { ...pair(b), tone: 'lab-tone-base' },
    { ...pair(c), tone: 'lab-tone-fast' },
  ]
  const [first] = pairs
  const degrees = (v: number) => ((Math.acos(Math.max(-1, Math.min(1, v))) * 180) / Math.PI).toFixed(0)
  const options = WORDS.map((text, w) => [w, text] as const)
  const choose = (at: 0 | 1 | 2, w: number) => {
    const words = [...picks.words] as typeof picks.words
    words[at] = w
    onPick({ ...picks, words })
  }
  const title = (other: number) => `${josa(WORDS[a], '과')} ${WORDS[other]}`
  const rule = (now?: readonly number[]) => (
    <Rule now={now} read={now ? undefined : '같은 번호끼리 곱해 모두 더하고, 두 화살표의 길이로 나눈다.'}>
      <M c={0}>cos</M> ={' '}
      <Frac
        top={
          <>
            Σ <M c={1}>A</M> × <M c={2}>B</M>
          </>
        }
        under={
          <>
            <M c={3}>|A|</M> × <M c={4}>|B|</M>
          </>
        }
      />
    </Rule>
  )
  return (
    <Screen
      step="f-likeness"
      looks={[
        {
          name: '화살표 보기',
          title: '두 화살표가 같은 쪽을 볼까요?',
          sub: `낱말 하나는 숫자 ${cells}개로 된 화살표예요. 사이가 좁을수록 비슷합니다.`,
          controls: (
            <>
              <Choice label="기준 낱말" value={a} options={options} onChange={(w) => choose(0, w)} />
              <Choice label="견줄 낱말 1" value={b} options={options} onChange={(w) => choose(1, w)} />
              <Choice label="견줄 낱말 2" value={c} options={options} onChange={(w) => choose(2, w)} />
            </>
          ),
          body: (
            <div className="lab-row">
              {pairs.map((p) => (
                <Angle key={p.tone} one={WORDS[a]} two={WORDS[p.other]} value={p.cos} tone={p.tone} />
              ))}
            </div>
          ),
        },
        {
          name: '글자 뜻',
          title: '화살표의 사이를 숫자로 재요',
          sub: '먼저 식에 나오는 글자가 무엇인지 봐요.',
          body: (
            <>
              {rule()}
              <Symbols
                rows={[
                  ['cos', 0, <><b>코사인.</b> 1이면 같은 쪽, 0이면 상관없음, −1이면 반대</>, num(first.cos, 2)],
                  ['A', 1, `‘${WORDS[a]}’의 전선 ${cells}개 묶음`],
                  ['B', 2, `‘${WORDS[b]}’의 전선 ${cells}개 묶음`],
                  ['|A|', 3, `${WORDS[a]} 화살표의 길이. 제곱해서 더하고 √`, num(first.na)],
                  ['|B|', 4, `${WORDS[b]} 화살표의 길이`, num(first.nb)],
                ]}
              />
            </>
          ),
          say: (
            <>
              <b>왜 길이로 나누나요?</b> 길이는 빼고 <b>방향만</b> 견주려고요.
            </>
          ),
        },
        {
          name: '곱하고 나누기',
          title: `${title(b)}의 비슷함을 구해 봐요`,
          sub: '같은 번호끼리 곱해서 더한 다음, 길이로 나눠요.',
          body: (
            <>
              {rule([1, 2, 3, 4])}
              <Box>
                <ol className="lab-steps">
                  <Step no={1} what="같은 번호끼리 곱해 더하기" calc={`(${num(first.mine[0])} × ${bracketed(first.theirs[0])}) + (${num(first.mine[1])} × ${bracketed(first.theirs[1])}) + … ${cells}개`} result={num(first.dot)} />
                  <Step no={2} what="두 길이 곱하기" calc={`${num(first.na)} × ${num(first.nb)}`} result={num(first.na * first.nb, 2)} />
                  <Step no={3} what="나누면 비슷함" calc={`${num(first.dot)} ÷ ${num(first.na * first.nb, 2)}`} result={num(first.cos)} />
                </ol>
              </Box>
              <Rounding />
            </>
          ),
        },
        {
          name: '배우기 전과 뒤',
          title: '배우고 나서 사이가 이렇게 달라졌어요',
          sub: '화살표 사이의 각도도 함께 적었어요.',
          body: (
            <Box>
              <table className="lab-table">
                <thead>
                  <tr>
                    <th scope="col">낱말</th>
                    <th scope="col">배우기 전</th>
                    <th scope="col">배운 뒤</th>
                  </tr>
                </thead>
                <tbody>
                  {pairs.map((p) => (
                    <tr key={p.tone}>
                      <th scope="row">{title(p.other)}</th>
                      <td>
                        {num(p.before, 2)} ({degrees(p.before)}도)
                      </td>
                      <td>
                        <b className={p.tone}>
                          {num(p.cos, 2)} ({degrees(p.cos)}도)
                        </b>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Box>
          ),
          say: (
            <>
              RAG의 <b>뜻으로 찾기</b>도 같은 수식을 써요. 질문의 화살표와 글 조각의 화살표가 같은 쪽을 볼수록 점수가 높습니다.
            </>
          ),
        },
      ]}
    />
  )
}

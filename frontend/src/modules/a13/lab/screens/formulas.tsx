// All formulas at a glance, then the middle cell, then score and chance.
import { Link } from 'react-router'
import { Box, Rounding } from '../controls'
import { ROUNDS } from '../engine'
import { bracketed, num, percent } from '../format'
import { useTall } from '../hooks'
import { Chart } from '../pictures/Chart'
import { likeness } from '../projection'
import { Screen } from '../Screen'
import { stepPath, type StepId } from '../steps'
import type { Lab } from '../start'
import { ranked } from '../engine'
import { Chooser, Frac, M, Rule, Step, Symbols } from './math'
import { WORDS } from '../words'
import { type Picks, asked, facts } from '../helpers'

export interface FormulaProps {
  lab: Lab
  picks: Picks
  onPick: (picks: Picks) => void
}

const Power = ({ children = 'z' }: { children?: string }) => (
  <>
    e<sup>{children}</sup>
  </>
)

export function Formulas({ lab, picks }: FormulaProps) {
  const f = facts(lab, picks)
  const [a, b] = picks.words
  const alike = likeness(lab.base.history[ROUNDS], a, b)
  const rows: [string, React.ReactNode, string, string, StepId][] = [
    ['가운데 칸', 'h = tanh( (a₁+a₂)/2 + b )', '두 낱말의 숫자를 평균 내고 누르기', num(f.h[f.k]), 'f-cell'],
    ['점수', 'z = Σ w·h + c', '칸마다 곱해 더해서 낱말의 점수 매기기', num(f.z[f.answer]), 'f-chance'],
    [
      '확률',
      <>
        p = <Power /> ÷ Σ <Power />
      </>,
      '모두 합쳐 100%가 되게 나누기',
      percent(f.p[f.answer]),
      'f-chance',
    ],
    ['손실', 'L = −ln p', '정답에 준 확률로 채점하기', f.loss.toFixed(2), 'f-loss'],
    ['기울기', '∂L/∂a = ½ (1−h²) Σ w(p−y)', '전선을 밀면 손실이 어떻게 변하나', num(f.g), 'f-gradient'],
    ['고치기', 'a ← a − η × ∂L/∂a', '기울기의 반대쪽으로 조금 옮기기', num(f.ar1), 'f-update'],
    ['비슷함', 'cos = Σ A·B ÷ (|A| × |B|)', '두 화살표가 얼마나 같은 쪽인가', num(alike, 2), 'f-likeness'],
  ]
  return (
    <Screen
      step="formulas"
      looks={[
        {
          name: '한눈에 보기',
          title: '수식은 긴 설명을 짧게 줄인 말이에요',
          sub: `지금까지 본 계산을 수식 일곱 개로 적으면 이래요. 오른쪽은 “${asked(f.problem).replace(/\( .* \)/, '___')}”를 넣은 진짜 값이에요.`,
          body: (
            <ol className="lab-formulas">
              {rows.map(([name, formula, does, value, step], i) => (
                <li key={name} className="lab-formula">
                  <Link to={stepPath(step)}>
                    <span className="lab-no">{i + 1}</span>
                    <b>{name}</b>
                    <M>{formula}</M>
                    <span>{does}</span>
                    <b className="lab-value">{value}</b>
                  </Link>
                </li>
              ))}
            </ol>
          ),
          say: (
            <>
              외우지 않아도 돼요. 이제부터 <b>한 번에 하나씩</b> 풀어 드릴게요. 눌러서 바로 가도 됩니다.
            </>
          ),
        },
        {
          name: '기호 읽기',
          title: '자주 나오는 기호부터 읽어 봐요',
          sub: '모르는 글자가 나오면 여기로 돌아오세요.',
          body: (
            <Box>
              <Symbols
                rows={[
                  ['Σ', 0, <><b>시그마.</b> 뒤에 있는 것을 모두 더하기</>],
                  ['e', 1, '늘 같은 수. 원주율 π처럼 정해져 있어요', `${Math.E.toFixed(3)}…`],
                  ['ln', 2, 'e를 몇 번 곱하면 그 수가 되는지', `ln ${Math.exp(2).toFixed(2)} = 2`],
                  ['tanh', 3, <><b>탄젠트에이치.</b> 어떤 수든 −1과 1 사이로 누르기</>],
                  ['∂L/∂a', 4, <>a를 살짝 밀 때 L이 변하는 정도. <b>기울기</b></>],
                  ['η', 5, <><b>에타.</b> 배우는 속도</>, String(lab.base.rate)],
                  ['a w', undefined, <><b>전선.</b> a는 앞쪽, w는 뒤쪽. 배우면서 바뀌는 값</>],
                  ['b c', undefined, <><b>기본값.</b> 전선과 함께 배우는 값</>],
                  ['y', undefined, <><b>정답표.</b> 맞는 낱말은 1, 나머지는 0</>],
                ]}
              />
            </Box>
          ),
        },
      ]}
    />
  )
}

export function FormulaCell({ lab, picks, onPick }: FormulaProps) {
  const f = facts(lab, picks)
  const tall = useTall(220, 360)
  const k = f.k
  const [one, two] = [WORDS[f.x], WORDS[f.y]]
  const curve = Array.from({ length: 121 }, (_, i) => -3 + i / 20)
  const reach = Math.max(3, Math.ceil(Math.max(...f.u.map(Math.abs))))
  const rule = (now?: readonly number[]) => (
    <Rule now={now} read={now ? undefined : '두 낱말의 숫자를 평균 내고, 기본값을 더한 다음, −1과 1 사이로 누른다.'}>
      <M c={0}>h</M> = <M c={4}>tanh</M>(
      <Frac
        top={
          <>
            <M c={1}>a₁</M> + <M c={2}>a₂</M>
          </>
        }
        under="2"
      />{' '}
      + <M c={3}>b</M> )
    </Rule>
  )
  return (
    <Screen
      step="f-cell"
      looks={[
        {
          name: '글자 뜻',
          title: '두 낱말을 섞어 숫자 하나로 만들어요',
          sub: '먼저 식에 나오는 글자가 무엇인지 봐요.',
          controls: <Chooser lab={lab} picks={picks} onPick={onPick} cell />,
          body: (
            <>
              {rule()}
              <Symbols
                rows={[
                  ['h', 0, <><b>가운데 칸의 밝기.</b> 구하려는 값</>, num(f.h[k])],
                  ['a₁', 1, `‘${one}’에서 ${k + 1}번 칸으로 가는 전선`, num(f.ar)],
                  ['a₂', 2, `‘${two}’에서 ${k + 1}번 칸으로 가는 전선`, num(f.ac)],
                  ['b', 3, <><b>기본값.</b> 칸이 원래 밝은 정도(처음엔 0)</>, num(f.b, 0)],
                  ['tanh', 4, '−1과 1 사이로 누르기'],
                ]}
              />
            </>
          ),
        },
        {
          name: '섞기',
          title: '평균을 내고 기본값을 더해요',
          sub: `낱말이 두 개라서 반반 섞어요. ${k + 1}번 칸의 숫자로 해 봅니다.`,
          body: (
            <>
              {rule([1, 2, 3])}
              <Box>
                <ol className="lab-steps">
                  <Step no={1} what="두 낱말 더하기" calc={`${num(f.ar)} + ${bracketed(f.ac)}`} result={num(f.ar + f.ac)} />
                  <Step no={2} what="반으로 나누기" calc={`(${num(f.ar)} + ${bracketed(f.ac)}) ÷ 2`} result={num(f.u[k])} />
                  <Step no={3} what="기본값 더하기" calc={`${num(f.u[k])} + ${num(f.b, 0)}`} result={num(f.u[k])} />
                </ol>
              </Box>
              <Rounding />
            </>
          ),
        },
        {
          name: '누르기',
          title: '−1과 1 사이로 꾹 눌러요',
          sub: '아무리 커도 1을 못 넘고, 아무리 작아도 −1 아래로 못 가요.',
          body: (
            <>
              {rule([0, 4])}
              <Box title={`tanh(${num(f.u[k])}) = ${num(f.h[k])}`}>
                <Chart
                  label={`tanh 곡선. 아무리 커도 1, 아무리 작아도 −1을 못 넘습니다. ${k + 1}번 칸은 ${num(f.u[k])}를 눌러 ${num(f.h[k])}가 됐습니다.`}
                  lines={[{ xs: curve.map((v) => (v * reach) / 3), ys: curve.map((v) => Math.tanh((v * reach) / 3)), tone: 'lab-tone-base', thick: true }]}
                  x={[-reach, reach]}
                  y={[-1.15, 1.15]}
                  xTicks={[-reach, -2, -1, 0, 1, 2, reach].map((v) => [v, num(v, 0)] as const)}
                  yTicks={[-1, 0, 1].map((v) => [v, num(v, 0)] as const)}
                  xName="누르기 전"
                  height={tall}
                  spots={[{ x: f.u[k], y: f.h[k], tone: 'lab-tone-fast', text: `${k + 1}번 칸 ${num(f.h[k])}`, ...(f.h[k] > 0 ? { dx: -12, dy: -14, anchor: 'end' as const } : { dx: 12, dy: 26, anchor: 'start' as const }) }]}
                />
              </Box>
            </>
          ),
          say: (
            <>
              <b>왜 누르나요?</b> 누르지 않으면 곧은 선으로만 나눌 수 있어서, 복잡한 규칙을 배우지 못해요. 이런 칸이 {lab.start.cells}개 있습니다.
            </>
          ),
        },
      ]}
    />
  )
}

export function FormulaChance({ lab, picks, onPick }: FormulaProps) {
  const f = facts(lab, picks)
  const word = WORDS[f.answer]
  const four = [f.answer, ...ranked(f.p).filter((w) => w !== f.answer).slice(0, 3)]
  const rest = f.sum - four.reduce((s, w) => s + f.ex[w], 0)
  const restShare = 1 - four.reduce((s, w) => s + f.p[w], 0)
  const cells = lab.start.cells
  const wire = (c: number) => lab.start.out[f.answer * cells + c]
  const terms = Array.from({ length: cells }, (_, c) => wire(c) * f.h[c])
  const big = terms
    .map((v, c) => [c, Math.abs(v)])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([c]) => c)
    .sort((a, b) => a - b)
  const others = f.z[f.answer] - big.reduce((s, c) => s + terms[c], 0)
  const widest = Math.max(...four.map((w) => f.p[w]))
  const score = (now?: readonly number[]) => (
    <Rule now={now} read={now ? undefined : '칸마다 전선과 밝기를 곱해 모두 더하고, 기본값을 더하면 점수.'}>
      <M c={0}>z</M> = Σ <M c={1}>w</M> × <M c={2}>h</M> + <M c={3}>c</M>
    </Rule>
  )
  return (
    <Screen
      step="f-chance"
      looks={[
        {
          name: '점수 글자 뜻',
          title: '낱말마다 점수를 매겨요',
          sub: `낱말 ${WORDS.length}개 모두에 점수를 하나씩 줍니다.`,
          controls: <Chooser lab={lab} picks={picks} onPick={onPick} />,
          body: (
            <>
              {score()}
              <Symbols
                rows={[
                  ['z', 0, <><b>점수.</b> 클수록 답일 것 같다는 뜻</>, num(f.z[f.answer])],
                  ['w', 1, `가운데 칸에서 ‘${word}’로 가는 전선 ${cells}개`],
                  ['h', 2, `가운데 칸의 밝기 ${cells}개`],
                  ['c', 3, '낱말의 기본값(처음엔 0)', num(f.c, 0)],
                ]}
              />
            </>
          ),
        },
        {
          name: '점수 구하기',
          title: `‘${word}’의 점수를 구해 봐요`,
          sub: `${big.map((c) => `${c + 1}번`).join('과 ')} 칸이 가장 크게 보태서, 둘만 풀어 적고 나머지는 묶었어요.`,
          body: (
            <>
              {score([1, 2])}
              <Box>
                <ol className="lab-steps">
                  {big.map((c, i) => (
                    <Step key={c} no={i + 1} what={`${c + 1}번 칸`} calc={`${num(wire(c))} × ${bracketed(f.h[c])}`} result={num(terms[c])} />
                  ))}
                  <Step no={3} what={`나머지 ${cells - 2}칸`} calc="같은 방법으로 곱해 더하기" result={num(others)} />
                  <Step no={4} what="모두 더하면 점수" calc={`${num(terms[big[0]])} + ${bracketed(terms[big[1]])} + ${bracketed(others)}`} result={num(f.z[f.answer])} />
                </ol>
              </Box>
              <Rounding />
            </>
          ),
        },
        {
          name: '확률로 바꾸기',
          title: '모두 합쳐 100%가 되게 나눠요',
          sub: 'e를 점수만큼 거듭제곱하고, 전체 합으로 나누면 확률이에요.',
          body: (
            <>
              <Rule>
                <M c={4}>p</M> ={' '}
                <Frac
                  top={<Power />}
                  under={
                    <>
                      Σ <Power />
                    </>
                  }
                />
              </Rule>
              <Box>
                <table className="lab-table lab-table--chance">
                  <thead>
                    <tr>
                      <th scope="col">낱말</th>
                      <th scope="col">점수 z</th>
                      <th scope="col">
                        <Power />
                      </th>
                      <th scope="col">÷ 전체 합</th>
                      <th scope="col">확률 p</th>
                      <th scope="col" className="lab-wide-only">
                        <span className="sr-only">확률 막대</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {four.map((w) => (
                      <tr key={w} className={w === f.answer ? 'lab-answer' : undefined}>
                        <th scope="row">{WORDS[w]}</th>
                        <td>{num(f.z[w])}</td>
                        <td>{num(f.ex[w])}</td>
                        <td>÷ {num(f.sum)}</td>
                        <td>{percent(f.p[w])}</td>
                        <td className="lab-wide-only">
                          <span className="lab-meter" aria-hidden="true">
                            <i style={{ width: `${(f.p[w] / widest) * 100}%` }} />
                          </span>
                        </td>
                      </tr>
                    ))}
                    <tr className="lab-muted">
                      <th scope="row">나머지 {WORDS.length - 4}개</th>
                      <td />
                      <td>{num(rest)}</td>
                      <td>÷ {num(f.sum)}</td>
                      <td>{percent(restShare)}</td>
                      <td className="lab-wide-only" />
                    </tr>
                    <tr className="lab-total">
                      <th scope="row">모두 더하면</th>
                      <td />
                      <td>{num(f.sum)}</td>
                      <td />
                      <td>100%</td>
                      <td className="lab-wide-only" />
                    </tr>
                  </tbody>
                </table>
              </Box>
            </>
          ),
          say: (
            <>
              <b>왜 e를 거듭제곱하나요?</b> 점수가 −여도 <Power />
              은 늘 0보다 커서 확률로 쓸 수 있어요. 점수가 1 높은 낱말은 확률이 약 {Math.E.toFixed(1)}배예요.
            </>
          ),
        },
      ]}
    />
  )
}

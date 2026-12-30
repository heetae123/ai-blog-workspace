// What several screens work out from the practice network: no React here.
import { copyNet, forward, meanLoss, RATE, solved, step, type Net, type Problem, type Run } from './engine'
import type { Point } from './projection'
import type { Lab } from './start'
import { V, WORDS, written } from './words'

/** The farthest point of a set, as the scale that shows it all. */
export const reach = (places: readonly Point[]) => places.reduce((m, [x, y]) => Math.max(m, Math.abs(x), Math.abs(y)), 0) || 1

/** One wire: from a shown word to a cell ('in'), or from a cell to a word ('out'). */
export interface Wire {
  side: 'in' | 'out'
  word: number
  cell: number
}

export const wireValue = (net: Net, { side, word, cell }: Wire) => (side === 'in' ? net.a : net.out)[word * net.cells + cell]

export const wireName = ({ side, word, cell }: Wire) => (side === 'in' ? `${WORDS[word]} → ${cell + 1}번 칸` : `${cell + 1}번 칸 → ${WORDS[word]}`)

export const rounds = [0, 10, 20, 30, 40, 50, 60].map((v) => [v, String(v)] as const)

export const roundsText = (round: number) => (round === 0 ? '배우기 전' : `${round}바퀴`)

/** The wire of a shown word whose turning round hurts the right answer most. */
export function strongestWire(net: Net, [x, y, answer]: readonly [number, number, number]): Wire {
  let found: Wire = { side: 'in', word: x, cell: 0 }
  let lowest = Infinity
  for (const word of [x, y])
    for (let cell = 0; cell < net.cells; cell++) {
      const turned = withWire(net, { side: 'in', word, cell }, -net.a[word * net.cells + cell])
      const chance = forward(turned, x, y).p[answer]
      if (chance < lowest) {
        lowest = chance
        found = { side: 'in', word, cell }
      }
    }
  return found
}

export function withWire(net: Net, { side, word, cell }: Wire, value: number): Net {
  const next = copyNet(net)
  ;(side === 'in' ? next.a : next.out)[word * net.cells + cell] = value
  return next
}

/** The problems that show the word: the other shown word and the answer. */
export function contexts(problems: readonly Problem[], w: number) {
  const found = new Map<string, { other: number; answer: number }>()
  for (const [x, y, answer] of problems) {
    if (x !== w && y !== w) continue
    const other = x === w ? y : x
    found.set(`${other},${answer}`, { other, answer })
  }
  return found
}

export const shared = (problems: readonly Problem[], a: number, b: number) => {
  const other = contexts(problems, b)
  return [...contexts(problems, a).keys()].filter((k) => other.has(k)).length
}

export const RATES = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1]

const losses = new WeakMap<Run, number[]>()

export function lossCurve(run: Run): number[] {
  let found = losses.get(run)
  if (!found) losses.set(run, (found = run.history.map((net) => meanLoss(net, run.problems))))
  return found
}

export const LATEST = 10 // rounds
/**
 * The right answers after `round` rounds. When learning is too fast the number goes up and down from round to round and
 * a single one says nothing: then `low` and `high` differ, the least and the most of the latest rounds.
 */
export function rightAnswers(lab: Lab, run: Run, round: number): { now: number; low: number; high: number } {
  const counts = run.history.slice(Math.max(0, round - LATEST + 1), round + 1).map((net) => solved(net, lab.problems, lab.fits))
  const now = counts[counts.length - 1]
  const falls = counts.some((n, i) => i > 0 && counts[i - 1] - n >= lab.problems.length * 0.05)
  return round > LATEST && falls ? { now, low: Math.min(...counts), high: Math.max(...counts) } : { now, low: now, high: now }
}
export const countText = ({ low, high }: { low: number; high: number }) => (low === high ? String(low) : `${low}~${high}`)

/** What the reader chose on the formula screens; it stays while going from one to the next. */
export interface Picks {
  problem: number // index of the problem
  cell: number // a middle cell
  words: [number, number, number] // for the likeness: one word and two to compare it with
}

/** The sentence of a problem with the answer in brackets: "토끼는 당근을 (먹는다)". */
export function asked([x, y, answer]: Problem): string {
  return written([x, y, answer])
    .map((part) => (part.startsWith(WORDS[answer]) ? `( ${part} )` : part))
    .join(' ')
}

/** One problem at the start of the network, step by step, through one middle cell. */
export function facts(lab: Lab, picks: Picks, rate = RATE) {
  const problem = lab.problems[picks.problem]
  const [x, y, answer] = problem
  const net = lab.start
  const H = net.cells
  const k = picks.cell
  const { h, z, p } = forward(net, x, y)
  const u = Array.from({ length: H }, (_, c) => (net.a[x * H + c] + net.a[y * H + c]) / 2 + net.b[c])
  const ex = Array.from(z, Math.exp)
  const sum = ex.reduce((s, v) => s + v, 0)
  const d = Array.from(p, (v, w) => v - (w === answer ? 1 : 0))
  const wk = Array.from({ length: V }, (_, w) => net.out[w * H + k])
  const back = wk.map((w, i) => w * d[i])
  const S = back.reduce((s, v) => s + v, 0)
  const flat = 1 - h[k] ** 2
  const next = step(net, problem, rate)
  const p1 = forward(next, x, y).p[answer]
  return {
    problem,
    x,
    y,
    answer,
    k,
    h,
    z,
    p,
    u,
    ex,
    sum,
    d,
    wk,
    back,
    S,
    flat,
    g: (S * flat) / 2,
    ar: net.a[x * H + k],
    ac: net.a[y * H + k],
    b: net.b[k],
    c: net.c[answer],
    ar1: next.a[x * H + k],
    ac1: next.a[y * H + k],
    p1,
    loss: -Math.log(p[answer]),
    loss1: -Math.log(p1),
  }
}

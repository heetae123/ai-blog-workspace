// The proofs and the questions asked of the training: changed problems, other starts, nudged numbers, the hill.
import { copyNet, emptyLook, emptyNet, emptySlopes, forward, gradient, improve, lossOf, meanLoss, RATE, ROUNDS, train, type Net, type Problem } from './engine'
import { likeness, principal } from './projection'
import { V, word } from './words'

/** A small seeded generator (mulberry32), for starts and orders other than the one of seed 7. */
export function seeded(seed: number): () => number {
  let state = (seed * 0x9e3779b9 + 0x6d2b79f5) >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export const normal = (random: () => number) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const next = [...items]
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[next[i], next[j]] = [next[j], next[i]]
  }
  return next
}
export const START_SCALE = 0.3

/** Another start and another order of the problems. */
export function otherStart(seed: number, count: number): { net: Net; order: number[][] } {
  const random = seeded(seed)
  const net = emptyNet(12)
  for (const matrix of [net.a, net.out]) for (let i = 0; i < matrix.length; i++) matrix[i] = START_SCALE * normal(random)
  const all = Array.from({ length: count }, (_, i) => i)
  return { net, order: Array.from({ length: ROUNDS }, () => shuffled(all, random)) }
}

export type Experiment = 'swap' | 'gone' | 'shuffle'

/** 사료 and 버스 change places in every sentence. */
export function swapped(problems: readonly Problem[]): Problem[] {
  const feed = word('사료')
  const bus = word('버스')
  const other = (w: number) => (w === feed ? bus : w === bus ? feed : w)
  return problems.map(([x, y, t]) => [other(x), other(y), other(t)])
}
/** The problems without those that have 사료; the others stay in their order. */
export function without(problems: readonly Problem[], order: readonly (readonly number[])[], gone = word('사료')) {
  const kept = problems.map((p, i) => [p, i] as const).filter(([p]) => !p.includes(gone))
  const next = new Map(kept.map(([, old], i) => [old, i]))
  return {
    problems: kept.map(([p]) => p),
    order: order.map((turn) => turn.flatMap((i) => next.get(i) ?? [])),
  }
}
/** The same questions, the answers dealt out anew. */
export function mixedAnswers(problems: readonly Problem[], seed: number): Problem[] {
  const answers = shuffled(
    problems.map((p) => p[2]),
    seeded(seed + 100_000),
  )
  return problems.map(([x, y], i) => [x, y, answers[i]])
}

export interface Counts {
  tried: number // starts finished so far
  normal: number
  swap: number
  shuffle: number
}
/** Whether 밥 ended up more like 사료 than like 버스, from `seeds` other starts: how often, for the three kinds of problems. */
export function* manyStarts(problems: readonly Problem[], seeds: number): Generator<Counts, Counts> {
  const counts = { normal: 0, swap: 0, shuffle: 0 }
  const rice = word('밥')
  const feed = word('사료')
  const bus = word('버스')
  const swap = swapped(problems)
  let sure: Counts = { tried: 0, ...counts }
  for (let seed = 0; seed < seeds; seed++) {
    const { net, order } = otherStart(seed, problems.length)
    for (const [name, set] of [['normal', problems], ['swap', swap], ['shuffle', mixedAnswers(problems, seed)]] as const) {
      const last = train(net, set, order).history[ROUNDS]
      if (likeness(last, rice, feed) > likeness(last, rice, bus)) counts[name]++
      yield sure
    }
    sure = { tried: seed + 1, ...counts }
  }
  return sure
}

const KINDS = ['a', 'b', 'out', 'c'] as const
/** Every number pushed a little by itself: the slope measured that way, next to the one of the formula. */
export function nudgeAll(net: Net, problem: Problem, eps = 1e-5) {
  const formula = gradient(net, problem)
  const measured = emptyNet(net.cells)
  const pushed = copyNet(net)
  let worst = 0
  let count = 0
  for (const kind of KINDS) {
    const values = pushed[kind]
    for (let i = 0; i < values.length; i++) {
      const before = values[i]
      values[i] = before + eps
      const up = lossOf(pushed, problem)
      values[i] = before - eps
      const down = lossOf(pushed, problem)
      values[i] = before
      measured[kind][i] = (up - down) / (2 * eps)
      worst = Math.max(worst, Math.abs(measured[kind][i] - formula[kind][i]))
      count++
    }
  }
  return { formula, measured, worst, count, wires: net.a.length + net.out.length, bases: net.b.length + net.c.length }
}

/** The direction in which the loss of a word's own problems goes down: the mean of minus the slope. */
export function downhill(net: Net, w: number, problems: readonly Problem[]): Float64Array {
  const sum = new Float64Array(net.cells)
  let n = 0
  for (const problem of problems) {
    if (problem[0] !== w && problem[1] !== w) continue
    const g = gradient(net, problem)
    for (let k = 0; k < net.cells; k++) sum[k] -= g.a[w * net.cells + k]
    n++
  }
  return sum.map((x) => x / (n || 1))
}

/** The lowest mean loss any network can reach: the same two words ask for different answers. */
export function lowestLoss(problems: readonly Problem[]): number {
  const groups = new Map<string, Map<number, number>>()
  const keyOf = ([x, y]: Problem) => (x < y ? `${x},${y}` : `${y},${x}`)
  for (const p of problems) {
    const answers = groups.get(keyOf(p)) ?? new Map<number, number>()
    answers.set(p[2], (answers.get(p[2]) ?? 0) + 1)
    groups.set(keyOf(p), answers)
  }
  let sum = 0
  for (const p of problems) {
    const answers = groups.get(keyOf(p))!
    const all = [...answers.values()].reduce((s, n) => s + n, 0)
    sum -= Math.log(answers.get(p[2])! / all)
  }
  return sum / problems.length
}

const flat = (n: Net) => Float64Array.from([...n.a, ...n.b, ...n.out, ...n.c])
function unflat(v: Float64Array, cells: number): Net {
  const a = V * cells
  return { cells, a: v.subarray(0, a), b: v.subarray(a, a + cells), out: v.subarray(a + cells, 2 * a + cells), c: v.subarray(2 * a + cells) }
}

export interface Hill {
  xs: number[]
  ys: number[]
  z: number[][] // mean loss at (xs[i], ys[j]) as z[j][i]
  path: [number, number][] // the training, round by round
  held: number // share of the way that the two directions keep
  numbers: number
}
/** The loss seen along the two directions in which the whole training moved most. */
export function lossHill(history: readonly Net[], problems: readonly Problem[], nx = 49, ny = 33): Hill {
  const points = history.map(flat)
  const { mean, axes, held } = principal(points, 2)
  const cells = history[0].cells
  let path = points.map((p) => axes.map((axis) => axis.reduce((s, x, i) => s + x * (p[i] - mean[i]), 0)) as [number, number])
  // Which way is right and which is up is free: start on the left, the middle of the way above the line of its ends.
  const flipX = path[path.length - 1][0] < path[0][0] ? -1 : 1
  const half = path[Math.floor(path.length / 6)]
  const flipY = half[1] < (path[0][1] + path[path.length - 1][1]) / 2 ? -1 : 1
  path = path.map(([x, y]) => [x * flipX, y * flipY])
  const span = (i: 0 | 1, pad: number, n: number) => {
    const values = path.map((p) => p[i])
    const low = Math.min(...values) - pad
    const high = Math.max(...values) + pad
    return Array.from({ length: n }, (_, k) => low + ((high - low) * k) / (n - 1))
  }
  const xs = span(0, 2.5, nx)
  const ys = span(1, 3.2, ny)
  const at = new Float64Array(mean.length)
  const z = ys.map((y) =>
    xs.map((x) => {
      for (let i = 0; i < at.length; i++) at[i] = mean[i] + x * flipX * axes[0][i] + y * flipY * axes[1][i]
      return meanLoss(unflat(at, cells), problems)
    }),
  )
  return { xs, ys, z, path, held, numbers: mean.length }
}

/** How much the loss of the other problems is shaken by one correction, on average over the whole training. */
export function* shake(start: Net, problems: readonly Problem[], order: readonly (readonly number[])[], rate = RATE): Generator<number, number> {
  const net = copyNet(start)
  const scratch = emptySlopes(net.cells)
  const look = emptyLook(net.cells)
  const losses = () => problems.map(([x, y, t]) => -Math.log(Math.max(forward(net, x, y, look).p[t], 1e-300)))
  let before = losses()
  let sum = 0
  let steps = 0
  for (const turn of order) {
    for (const i of turn) {
      improve(net, problems[i], rate, scratch)
      const after = losses()
      let others = 0
      for (let j = 0; j < after.length; j++) if (j !== i) others += after[j] - before[j]
      sum += Math.abs(others / (after.length - 1))
      steps++
      before = after
      if (steps % 20 === 0) yield steps / (order.length * problems.length)
    }
  }
  return sum / steps
}

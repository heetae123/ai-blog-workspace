// The practice network in the browser, checked against a version in Python that was written on its own (engine.test.ts):
//   h = tanh(mean of a[w] over the two shown words + b),  p = softmax(out h + c),  loss = -ln p[answer]
// Plain gradient descent, one problem at a time. Matrices are words x cells, row by row.
import { NEW_TRIPLES, V } from './words'

export const CELLS = 12
export const RATE = 0.1
export const ROUNDS = 60

/** Two shown words and the answer. */
export type Problem = readonly [number, number, number]

export interface Net {
  cells: number
  a: Float64Array // words -> middle cells
  b: Float64Array // middle cells
  out: Float64Array // middle cells -> words
  c: Float64Array // words
}
export interface Look {
  h: Float64Array // brightness of the middle cells
  z: Float64Array // score of every word
  p: Float64Array // chance of every word
}

export const emptyNet = (cells: number): Net => ({ cells, a: new Float64Array(V * cells), b: new Float64Array(cells), out: new Float64Array(V * cells), c: new Float64Array(V) })
export const copyNet = (n: Net): Net => ({ cells: n.cells, a: n.a.slice(), b: n.b.slice(), out: n.out.slice(), c: n.c.slice() })
export const row = (matrix: Float64Array, w: number, cells: number) => matrix.subarray(w * cells, (w + 1) * cells)

export const emptyLook = (cells: number): Look => ({ h: new Float64Array(cells), z: new Float64Array(V), p: new Float64Array(V) })

export function forward(net: Net, x: number, y: number, look: Look = emptyLook(net.cells)): Look {
  const { cells: H, a, b, out, c } = net
  const { h, z, p } = look
  for (let k = 0; k < H; k++) h[k] = Math.tanh((a[x * H + k] + a[y * H + k]) / 2 + b[k])
  let max = -Infinity
  for (let w = 0; w < V; w++) {
    let score = c[w]
    for (let k = 0; k < H; k++) score += out[w * H + k] * h[k]
    z[w] = score
    if (score > max) max = score
  }
  let sum = 0
  for (let w = 0; w < V; w++) sum += p[w] = Math.exp(z[w] - max)
  for (let w = 0; w < V; w++) p[w] /= sum
  return look
}

/** -ln p[answer], computed from the scores so that a tiny chance does not become infinite. */
function lossOfScores(z: Float64Array, answer: number): number {
  let max = -Infinity
  for (let w = 0; w < V; w++) if (z[w] > max) max = z[w]
  let sum = 0
  for (let w = 0; w < V; w++) sum += Math.exp(z[w] - max)
  return max + Math.log(sum) - z[answer]
}
export const lossOf = (net: Net, [x, y, answer]: Problem) => lossOfScores(forward(net, x, y).z, answer)
export function meanLoss(net: Net, problems: readonly Problem[]): number {
  const look = emptyLook(net.cells)
  let sum = 0
  for (const [x, y, answer] of problems) sum += lossOfScores(forward(net, x, y, look).z, answer)
  return sum / problems.length
}

export interface Slopes extends Look {
  dz: Float64Array // chance minus the answer table
  du: Float64Array // slope at the middle cells, before tanh
}
export const emptySlopes = (cells: number): Slopes => ({ ...emptyLook(cells), dz: new Float64Array(V), du: new Float64Array(cells) })

/** The one place where the slope is worked out: backwards from the chances. */
function slopesOf(net: Net, [x, y, answer]: Problem, s: Slopes): Slopes {
  const { cells: H, out } = net
  forward(net, x, y, s)
  s.dz.set(s.p)
  s.dz[answer] -= 1
  for (let k = 0; k < H; k++) {
    let sum = 0
    for (let w = 0; w < V; w++) sum += out[w * H + k] * s.dz[w]
    s.du[k] = sum * (1 - s.h[k] * s.h[k])
  }
  return s
}

/** The slope of the loss of one problem in every number of the network. */
export function gradient(net: Net, problem: Problem): Net {
  const H = net.cells
  const { dz, du, h } = slopesOf(net, problem, emptySlopes(H))
  const g = emptyNet(H)
  const [x, y] = problem
  for (let k = 0; k < H; k++) {
    g.a[x * H + k] += du[k] / 2
    g.a[y * H + k] += du[k] / 2
    g.b[k] = du[k]
  }
  for (let w = 0; w < V; w++) {
    g.c[w] = dz[w]
    for (let k = 0; k < H; k++) g.out[w * H + k] = dz[w] * h[k]
  }
  return g
}

/** One correction, in place. */
export function improve(net: Net, problem: Problem, rate = RATE, s: Slopes = emptySlopes(net.cells)): void {
  const { cells: H, a, b, out, c } = net
  const { dz, du, h } = slopesOf(net, problem, s)
  const [x, y] = problem
  for (let k = 0; k < H; k++) {
    a[x * H + k] -= (rate * du[k]) / 2
    a[y * H + k] -= (rate * du[k]) / 2
    b[k] -= rate * du[k]
  }
  for (let w = 0; w < V; w++) {
    c[w] -= rate * dz[w]
    for (let k = 0; k < H; k++) out[w * H + k] -= rate * dz[w] * h[k]
  }
}

export function step(net: Net, problem: Problem, rate = RATE): Net {
  const next = copyNet(net)
  improve(next, problem, rate)
  return next
}

export interface Run {
  history: Net[] // the start, then after every round
  problems: readonly Problem[]
  rate: number
}

/** The whole training. `order` holds, for every round, the problems in the order they are solved. */
export function train(start: Net, problems: readonly Problem[], order: readonly (readonly number[])[], rate = RATE, seen?: (net: Net, i: number) => void): Run {
  const net = copyNet(start)
  const scratch = emptySlopes(net.cells)
  const history = [copyNet(net)]
  for (const turn of order) {
    for (const i of turn) {
      improve(net, problems[i], rate, scratch)
      seen?.(net, i)
    }
    history.push(copyNet(net))
  }
  return { history, problems, rate }
}

export function guess(net: Net, x: number, y: number): number {
  const { p } = forward(net, x, y)
  return best(p)
}
export function best(p: Float64Array): number {
  let top = 0
  for (let w = 1; w < V; w++) if (p[w] > p[top]) top = w
  return top
}
/** The words by their chance, the likeliest first. */
export const ranked = (p: Float64Array) => Array.from(p.keys()).sort((i, j) => p[j] - p[i])

const key = (words: readonly number[]) => [...words].sort((i, j) => i - j).join()
/** Whether a word in the blank gives a sentence, one of the practised ones or one of the new ones. */
export function knownSentences(problems: readonly Problem[]): (x: number, y: number, w: number) => boolean {
  const known = new Set([...problems, ...NEW_TRIPLES].map(key))
  return (x, y, w) => known.has(key([x, y, w]))
}
/** How many problems get a word that makes a sentence. */
export function solved(net: Net, problems: readonly Problem[], fits: ReturnType<typeof knownSentences>): number {
  return problems.reduce((n, [x, y]) => n + (fits(x, y, guess(net, x, y)) ? 1 : 0), 0)
}

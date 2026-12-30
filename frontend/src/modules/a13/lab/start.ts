// The start of the network of seed 7 (seed7.json) and the trainings that several screens share.
import { useQuery } from '@tanstack/react-query'
import { emptyNet, knownSentences, RATE, CELLS, step, train, type Net, type Problem, type Run } from './engine'
import { basisOf, rowsOf, type Basis } from './projection'
import { seeded, normal, START_SCALE } from './experiments'
import { V, word } from './words'

export interface StartData {
  a: number[]
  out: number[]
  problems: number[][]
  order: number[][]
}

export interface Lab {
  data: StartData
  problems: Problem[]
  order: number[][]
  fits: ReturnType<typeof knownSentences>
  start: Net
  base: Run // 12 cells, rate 0.1: the network of the screens
  first: Net // after the very first problem
  basis: Basis // the word map of the trained network
  problem: Problem // the problem solved first
  run: (cells: number, rate: number) => Run
}

/** The start of a network with any number of cells. Up to 12 cells it is the one of numpy (seed 7); beyond, our own numbers follow. */
export function startOf(data: StartData, cells: number): Net {
  const net = emptyNet(cells)
  // numpy draws the wires of the first half, then those of the second, from one stream.
  const stream = [...data.a, ...data.out]
  const random = seeded(7)
  while (stream.length < 2 * V * cells) stream.push(START_SCALE * normal(random))
  net.a.set(stream.slice(0, V * cells))
  net.out.set(stream.slice(V * cells, 2 * V * cells))
  return net
}

export function prepare(data: StartData): Lab {
  const problems = data.problems as unknown as Problem[]
  const runs = new Map<string, Run>()
  const run = (cells: number, rate: number) => {
    const key = `${cells}:${rate}`
    let found = runs.get(key)
    if (!found) runs.set(key, (found = train(startOf(data, cells), problems, data.order, rate)))
    return found
  }
  const start = startOf(data, CELLS)
  const base = run(CELLS, RATE)
  const rabbit = word('토끼')
  const carrot = word('당근')
  const eats = word('먹는다')
  const problem = problems.find(([x, y, t]) => x === rabbit && y === carrot && t === eats)!
  return { data, problems, order: data.order, fits: knownSentences(problems), start, base, first: step(start, problem), basis: basisOf(rowsOf(base.history[base.history.length - 1])), problem, run }
}

let cached: Promise<Lab> | undefined
const load = () => (cached ??= import('./seed7.json').then((module) => prepare(module.default)))

/** The numbers come in their own file, so that they are fetched only by those who open these screens. */
export const useLab = () => useQuery({ queryKey: ['a13', 'lab', 'seed7'], queryFn: load, staleTime: Infinity, gcTime: Infinity })

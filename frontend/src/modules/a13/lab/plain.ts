// The whole training once more, written apart from engine.ts: lists and loops only, one number at a time. The check
// screen compares the two, so this file shares no calculation with the other one.
import type { Problem } from './engine'

export function plainTraining(start: { a: ArrayLike<number>; out: ArrayLike<number> }, problems: readonly Problem[], order: readonly (readonly number[])[], rate: number): number[][] {
  const words = 25
  const cells = 12
  const table = (values: ArrayLike<number>) => Array.from({ length: words }, (_, w) => Array.from({ length: cells }, (__, k) => values[w * cells + k]))
  const A = table(start.a)
  const O = table(start.out)
  const b = new Array<number>(cells).fill(0)
  const c = new Array<number>(words).fill(0)
  for (const turn of order) {
    for (const number of turn) {
      const [x, y, answer] = problems[number]
      const h: number[] = []
      for (let k = 0; k < cells; k++) h.push(Math.tanh((A[x][k] + A[y][k]) / 2 + b[k]))
      const e: number[] = []
      let total = 0
      for (let w = 0; w < words; w++) {
        let score = c[w]
        for (let k = 0; k < cells; k++) score += O[w][k] * h[k]
        e.push(Math.exp(score))
        total += e[w]
      }
      const wrong = e.map((value, w) => value / total - (w === answer ? 1 : 0))
      const back: number[] = []
      for (let k = 0; k < cells; k++) {
        let collected = 0
        for (let w = 0; w < words; w++) collected += O[w][k] * wrong[w]
        back.push(collected * (1 - h[k] ** 2))
      }
      for (let k = 0; k < cells; k++) {
        A[x][k] -= (rate * back[k]) / 2
        A[y][k] -= (rate * back[k]) / 2
        b[k] -= rate * back[k]
      }
      for (let w = 0; w < words; w++) {
        c[w] -= rate * wrong[w]
        for (let k = 0; k < cells; k++) O[w][k] -= rate * wrong[w] * h[k]
      }
    }
  }
  return A
}

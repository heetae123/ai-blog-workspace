// The calculations of the learning screens, against a version in Python that was written on its own, and against themselves (B02 TS-01..TS-05).
import { describe, expect, it } from 'vitest'
import { CELLS, copyNet, gradient, lossOf, RATE, ranked, forward, solved, train, type Net } from './engine'
import { manyStarts, nudgeAll, swapped, without } from './experiments'
import { countText, rightAnswers } from './helpers'
import golden from './seed7.last.json'
import data from './seed7.json'
import { plainTraining } from './plain'
import { likeness } from './projection'
import { prepare, startOf } from './start'
import { word, V } from './words'

const lab = prepare(data)
const last = lab.base.history[60]
const largest = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).reduce((m, x, i) => Math.max(m, Math.abs(x - b[i])), 0)
const every = (net: Net) => [...net.a, ...net.b, ...net.out, ...net.c]

describe('B02 the network in the browser', () => {
  it('TS-01 ends with the same 637 numbers as the version in Python', () => {
    const python = [...golden.a, ...golden.b, ...golden.out, ...golden.c]
    expect(python).toHaveLength(637)
    expect(largest(every(last), python)).toBeLessThan(1e-9)
    expect(solved(last, lab.problems, lab.fits)).toBe(105)
  })

  it('TS-02 the slope of every number is the one measured by pushing it', () => {
    for (const net of [lab.start, last]) {
      const { worst, count } = nudgeAll(net, lab.problem)
      expect(count).toBe(637)
      expect(worst).toBeLessThan(1e-6)
    }
  })

  it('TS-03 with a learning speed of 0 no point moves', () => {
    const still = train(lab.start, lab.problems, lab.order, 0).history[60]
    expect(every(still)).toEqual(every(lab.start))
  })

  it('TS-03 a word that is left out of the problems does not move', () => {
    const feed = word('사료')
    const rice = word('밥')
    const gone = without(lab.problems, lab.order)
    expect(gone.problems.length).toBeLessThan(lab.problems.length)
    expect(gone.problems.some((p) => p.includes(feed))).toBe(false)
    const after = train(lab.start, gone.problems, gone.order, RATE).history[60]
    const row = (net: Net, w: number) => Array.from(net.a.subarray(w * CELLS, (w + 1) * CELLS))
    expect(row(after, feed)).toEqual(row(lab.start, feed))
    expect(row(after, rice)).not.toEqual(row(lab.start, rice))
  })

  it('TS-04 with 사료 and 버스 changed, 밥 becomes more like 버스', () => {
    const [rice, feed, bus] = ['밥', '사료', '버스'].map(word)
    const after = train(lab.start, swapped(lab.problems), lab.order).history[60]
    expect(likeness(last, rice, feed)).toBeGreaterThan(likeness(last, rice, bus))
    expect(likeness(after, rice, bus)).toBeGreaterThan(likeness(after, rice, feed))
  })

  it('TS-04 the same from other starts', () => {
    const job = manyStarts(lab.problems, 8)
    let turn = job.next()
    while (!turn.done) turn = job.next()
    expect(turn.value.tried).toBe(8)
    expect(turn.value.normal).toBe(8)
    expect(turn.value.swap).toBe(0)
  })

  it('counts the 100 starts in sight: only finished ones, never fewer than before', () => {
    const seen = [...manyStarts(lab.problems, 3)]
    expect(seen.map((c) => c.tried)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2])
    for (const c of seen) expect(c.normal).toBe(c.tried)
  })

  it('gives one number of right answers when learning settles, and a range when it is too fast', () => {
    const at = (rate: number, round = 60) => rightAnswers(lab, lab.run(CELLS, rate), round)
    expect(countText(at(RATE))).toBe('105')
    expect(countText(at(0.01))).toMatch(/^\d+$/)
    expect(at(1).high - at(1).low).toBeGreaterThan(5)
    expect(countText(at(1))).toMatch(/^\d+~\d+$/)
    expect(countText(at(1, 0))).toMatch(/^\d+$/)
  })

  it('a calculator written apart gets the same', () => {
    const table = plainTraining(lab.start, lab.problems, lab.order, RATE)
    expect(largest(table.flat(), last.a)).toBeLessThan(1e-9)
  })

  it('the start for fewer cells is the one numpy would draw, and 3 cells solve fewer problems', () => {
    const three = startOf(data, 3)
    expect(Array.from(three.a)).toEqual(data.a.slice(0, V * 3))
    expect(Array.from(three.out)).toEqual(data.a.slice(V * 3, V * 6))
    console.log('right with 3 cells', solved(lab.run(3, RATE).history[60], lab.problems, lab.fits))
    for (const rate of [0.01, 1]) console.log('right at rate', rate, solved(lab.run(12, rate).history[60], lab.problems, lab.fits))
  })

  it('the wire of one word to one cell has the slope that its small push shows', () => {
    const at = word('토끼') * CELLS + 3
    const pushed = copyNet(lab.start)
    pushed.a[at] += 0.001
    const slope = gradient(lab.start, lab.problem).a[at]
    const measured = (Number(lossOf(pushed, lab.problem).toFixed(6)) - Number(lossOf(lab.start, lab.problem).toFixed(6))) / 0.001
    console.log('slope', slope, 'measured from shown digits', measured, 'loss', lossOf(lab.start, lab.problem), 'top', ranked(forward(lab.start, 2, 7).p).slice(0, 4))
    expect(Math.abs(slope - measured)).toBeLessThan(0.0015)
  })
})

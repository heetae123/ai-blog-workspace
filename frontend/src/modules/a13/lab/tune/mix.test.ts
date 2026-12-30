// What the browser calculates itself from the answers of the server gives what the server has (TS-22, TS-23).
import { describe, expect, it } from 'vitest'
import changed from '../testdata/try-changed.json'
import cut from '../testdata/try-cut.json'
import rain from '../testdata/try-rain-0.json'
import rain100 from '../testdata/try-rain-100.json'
import rain40 from '../testdata/try-rain-40.json'
import start from '../testdata/try-start.json'
import type { LabTry, LabView } from './data'
import { TURNING_QUOTES } from './data'
import { freed, givenOf, mixedOf, quoteOf, ranksAt, roundsOf, trialOf, turnFor, turnsOf, worth } from './mix'

const NAMED = { start, cut, changed, rain, rain40, rain100 } as unknown as Record<string, LabTry>
const VIEWS: [string, LabView][] = Object.entries(NAMED).flatMap(([name, data]) => [[`${name}, now`, data.now] as [string, LabView], ...(data.changed ? [[name, data.changed] as [string, LabView]] : [])])

describe.each(VIEWS)('%s', (_, view) => {
  it('adds up the score of the words from its parts', () => {
    const { words } = view.recipe
    for (const piece of view.ranked.filter((p) => p.terms.length > 0)) {
      const sum = piece.terms.reduce((total, t) => total + t.score, 0)
      expect(sum).toBeCloseTo(piece.words_raw, 4)
      expect(piece.parts.reduce((a, b) => a + b, 0)).toBeCloseTo(piece.words_raw, 4)
      for (const t of piece.terms) {
        const rarity = Math.log(1 + (view.n_pieces - t.in_pieces + 0.5) / (t.in_pieces + 0.5))
        expect(t.rarity).toBeCloseTo(rarity, 4)
        expect(t.score).toBeCloseTo(t.asked * rarity * worth(t.times, piece.tokens / view.mean_tokens, words), 3)
      }
    }
  })

  it('ranks the pieces as the server does, for the share that was sent', () => {
    const { share } = view.recipe.meaning
    const ids = ranksAt(view.pool, share).map((at) => view.pool[at].id)
    const n = Math.min(ids.length, view.ranked.length)
    expect(ids.slice(0, n)).toEqual(view.ranked.slice(0, n).map((p) => p.id))
    // Those without a place have nothing in common with the question for the server either.
    for (const piece of view.ranked.slice(n)) expect(piece.mixed).toBe(0)
    for (const piece of view.ranked) expect(mixedOf(view.pool.find((p) => p.id === piece.id)!, share)).toBeCloseTo(piece.mixed, 4)
  })

  it('takes the pieces one by one as the server did', () => {
    const rounds = roundsOf(view)
    expect(rounds.map((r) => view.ranked[r.taken].id)).toEqual(givenOf(view).map((p) => p.id))
    // The one that was taken was worth the most, but for the last digit.
    for (const { bids } of rounds) expect(bids[0].value).toBeGreaterThanOrEqual(Math.max(...bids.map((b) => b.value)) - 1e-5)
  })
})

it('measures how near the meaning is with the numbers that it shows', () => {
  for (const view of [NAMED.rain40.changed!, NAMED.rain100.changed!]) {
    const q = view.question_numbers
    for (const piece of view.ranked.filter((p) => p.numbers.length > 0)) {
      const dot = q.reduce((sum, v, i) => sum + v * piece.numbers[i], 0)
      expect(dot / (Math.hypot(...q) * Math.hypot(...piece.numbers))).toBeCloseTo(piece.meaning_raw!, 3)
    }
  }
})

it('finds where the first place changes: the piece about rain takes it from the one about an airplane', () => {
  const { pool, ranked } = trialOf(NAMED.rain40)
  const turns = turnsOf(pool)
  expect(turns.length).toBeGreaterThan(0)
  for (const { share, from, to } of turns) {
    expect(ranksAt(pool, share - 1)[0]).toBe(from)
    expect(ranksAt(pool, share)[0]).toBe(to)
  }
  expect(ranked[0].body).toContain(TURNING_QUOTES[0])
  expect(NAMED.rain40.now.ranked[0].body).toContain(TURNING_QUOTES[1])
})

it('gives no place to a piece that has nothing in common with the question', () => {
  const piece = (id: string, words: number | null, meaning: number | null) => ({ id, name: id, number: 1, start: '', words, meaning })
  const pool = [piece('nothing', null, 0), piece('least', 0, 0), piece('near', null, 0.4), piece('same', 1, 1)]
  const at = (share: number) => ranksAt(pool, share).map((i) => pool[i].id)
  expect(at(0)).toEqual(['same', 'least'])
  expect(at(50)).toEqual(['same', 'near', 'least'])
  expect(at(100)).toEqual(['same', 'near'])
})

it('quotes a whole sentence of the piece, never its title', () => {
  for (const [, view] of VIEWS) {
    for (const piece of view.ranked) {
      const [from, to] = quoteOf(piece)
      expect(from).toBeGreaterThanOrEqual(piece.head)
      expect(piece.body.slice(from, to).trim()).toBe(piece.body.slice(from, to))
      expect(to).toBeGreaterThan(from)
    }
  }
})

it('makes the first word more certain below 1 and less above it, and always takes it at 0', () => {
  const chances = [0.5, 0.3, 0.2]
  expect(freed(chances, 0)).toEqual([1, 0, 0])
  expect(freed(chances, 1).map((p) => Number(p.toFixed(6)))).toEqual(chances)
  expect(freed(chances, 0.5)[0]).toBeGreaterThan(0.5)
  expect(freed(chances, 1.5)[0]).toBeLessThan(0.5)
  for (const t of [0.1, 0.7, 1.5]) expect(freed(chances, t).reduce((a, b) => a + b)).toBeCloseTo(1, 9)
})

it('tells the change that made the first piece first, also after several', () => {
  const pool = [
    [1, 0],
    [0.9, 0.5],
    [0, 1],
  ].map(([words, meaning], i) => ({ ...(rain.now.pool[0] as LabView['pool'][number]), name: 'ABC'[i], words, meaning }))
  for (const share of [0, 10, 25, 60, 80, 100]) {
    const turn = turnFor(pool, share)!
    if (share >= turn.share) expect(turn.to).toBe(ranksAt(pool, share)[0])
    else expect(turn).toEqual(turnsOf(pool)[0])
  }
  expect(turnFor(pool, 80)!.to).toBe(2)
  expect(turnFor([], 50)).toBeUndefined()
})

// The calculations that the browser makes itself from what the server found: the ranks for every share of the meaning,
// the rounds of picking pieces that differ, and the chances of the next word.
import type { LabPiece, LabTry, LabView } from './data'
import type { Recipe } from './recipe'

// ---- the pieces ----

export const nameOf = (piece: { name: string; number: number }) => `${piece.name} · ${piece.number}번째 조각`
export const tint = (word: number) => `lab-t${word % 6}`
/** The text of the piece alone, in one line. */
export const linesOf = (piece: LabPiece) => piece.body.slice(piece.head).trim().replace(/\s+/g, ' ')

/** Where the sentence stands that has most in common with the question. */
export function quoteOf(piece: LabPiece): [number, number] {
  const text = piece.body.slice(piece.head)
  const sentences = [...text.matchAll(/[^\n]+?(?:[.?!](?=\s|$)|\n|$)/g)].map((m): [number, number] => [piece.head + m.index + (m[0].length - m[0].trimStart().length), piece.head + m.index + m[0].trimEnd().length])
  const common = ([from, to]: [number, number]) => piece.marks.reduce((sum, [start, end]) => sum + Math.max(0, Math.min(end, to) - Math.max(start, from)), 0)
  return sentences.reduce((best, one) => (common(one) > common(best) ? one : best), sentences[0] ?? [piece.head, piece.body.length])
}

/** What the settings on trial do; without a change, what is done now. */
export const trialOf = (data: LabTry): LabView => data.changed ?? data.now
/** The pieces that the AI is given, in their order. */
export const givenOf = (view: LabView) => view.ranked.filter((p) => p.given !== null).sort((a, b) => a.given! - b.given!)

// ---- the score of the words ----

/** What a word is worth that stands in the piece `times` times; `long` is the length of the piece over the mean one. */
export function worth(times: number, long: number, { repeat, length }: Recipe['words']): number {
  return times === 0 ? 0 : (times * (repeat + 1)) / (times + repeat * (1 - length + length * long))
}

// ---- words and meaning mixed ----

type Pool = LabView['pool']

export const mixedOf = (piece: Pool[number], share: number) => (1 - share / 100) * (piece.words ?? 0) + (share / 100) * (piece.meaning ?? 0)

/**
 * The places in the pool from the best to the last. A method that has no weight finds nothing, and a piece that has
 * nothing in common with the question has no place: among those it is chance which one the server puts first.
 */
export function ranksAt(pool: Pool, share: number): number[] {
  return pool
    .map((piece, at) => ({ at, value: mixedOf(piece, share), runs: (share < 100 && piece.words !== null) || (share > 0 && (piece.meaning ?? 0) > 0) }))
    .filter((p) => p.runs)
    .sort((a, b) => b.value - a.value || a.at - b.at)
    .map((p) => p.at)
}

/** The shares at which another piece comes first. */
export function turnsOf(pool: Pool): { share: number; from: number; to: number }[] {
  const firsts = Array.from({ length: 101 }, (_, share) => ranksAt(pool, share)[0])
  return firsts.flatMap((to, share) => (share > 0 && to !== undefined && firsts[share - 1] !== undefined && to !== firsts[share - 1] ? [{ share, from: firsts[share - 1], to }] : []))
}
/** What made the piece first that is first with this share; before anything has turned, what is going to. */
export function turnFor(pool: Pool, share: number): ReturnType<typeof turnsOf>[number] | undefined {
  const turns = turnsOf(pool)
  return turns.filter((t) => t.share <= share).at(-1) ?? turns[0]
}

// ---- picking ----

export interface Bid {
  at: number // which of view.ranked
  fit: number
  alike: number // to the one of those taken that is most like it
  twin: number | undefined
  value: number
}
/** The rounds in which the pieces are taken: in each of them, what everyone that is left is worth, the best first. */
export function roundsOf(view: LabView): { taken: number; bids: Bid[] }[] {
  const weight = 1 - view.recipe.pick.variety / 100
  const order = view.ranked.map((p, at) => ({ at, given: p.given })).filter((p) => p.given !== null).sort((a, b) => a.given! - b.given!).map((p) => p.at)
  return order.map((taken, round) => {
    const before = order.slice(0, round)
    const bids = view.ranked.flatMap((piece, at) => {
      if (before.includes(at)) return []
      const twin = before.length ? before.reduce((best, b) => (view.same[at][b] > view.same[at][best] ? b : best)) : undefined
      const alike = twin === undefined ? 0 : view.same[at][twin]
      return [{ at, fit: piece.fit, alike, twin, value: weight * piece.fit - (1 - weight) * alike }]
    })
    return { taken, bids: bids.sort((a, b) => (b.at === taken ? 1 : 0) - (a.at === taken ? 1 : 0) || b.value - a.value) }
  })
}

// ---- the next word ----

/** The chances with a freedom (temperature), from those without one. 0: always the most likely. */
export function freed(chances: readonly number[], freedom: number): number[] {
  const top = Math.max(...chances)
  if (freedom === 0) return chances.map((_, i) => (i === chances.indexOf(top) ? 1 : 0))
  const raised = chances.map((p) => (p / top) ** (1 / freedom))
  const sum = raised.reduce((a, b) => a + b, 0)
  return raised.map((p) => p / sum)
}

// A written answer is plain text with [1][2] after a sentence: the numbers of the posts it comes from.

export type Part = { text: string } | { source: number }

export function partsOf(text: string): Part[] {
  return text
    .split(/(\[\d\])/)
    .filter((part) => part !== '')
    .map((part) => (/^\[\d\]$/.test(part) ? { source: Number(part[1]) } : { text: part }))
}

/** The answer as it is read out. */
export const withoutNumbers = (text: string) => text.replace(/\[\d\]/g, '')

const LEAST_PAIRS = 6 // shorter sentences are alike by chance
const ALIKE = 0.5

/** Every two letters that stand next to each other, spaces and signs left out. */
function pairs(text: string): Set<string> {
  const letters = [...text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')]
  return new Set(letters.slice(1).map((letter, i) => letters[i] + letter))
}

/** How much of the shorter one is in the other, 0 to 1. */
function likeness(a: Set<string>, b: Set<string>): number {
  const least = Math.min(a.size, b.size)
  if (least < LEAST_PAIRS) return 0
  let common = 0
  for (const pair of a) if (b.has(pair)) common += 1
  return common / least
}

/** The sentences of an answer that name source `n`. */
function sentencesFrom(answer: string, n: number): string[] {
  return [...answer.matchAll(/([^[\]]+)((?:\[\d\])+)/g)].filter(([, , marks]) => marks.includes(`[${n}]`)).map(([, sentence]) => sentence)
}

export interface Sentence {
  text: string
  /** Says much the same as a sentence of the answer that names this source. */
  alike: boolean
}

/**
 * The text of source `n`, line by line, with the sentences marked that the answer resembles most. The letters are
 * compared, nothing is understood: it helps the eye to find the place, and is said to be no more than that.
 */
export function linesOf(source: { n: number; text: string }, answer: string): Sentence[][] {
  const said = sentencesFrom(answer, source.n).map(pairs)
  return source.text
    .split(/\n+/)
    .filter((line) => line.trim() !== '')
    .map((line) =>
      line.split(/(?<=[.!?。])\s+/).map((text) => {
        const own = pairs(text)
        return { text, alike: said.some((one) => likeness(one, own) >= ALIKE) }
      }),
    )
}

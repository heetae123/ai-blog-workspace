// A written answer is plain text with [1][2] after a sentence: the numbers of the posts it comes from. Brackets like
// these that belong to the text itself come as \[1] (docs/contracts/schemas/AskAnswer.json).

export type Part = { text: string } | { source: number }

export function partsOf(text: string): Part[] {
  return text
    .split(/((?<!\\)\[\d\])/)
    .filter((part) => part !== '')
    .map((part) => (/^\[\d\]$/.test(part) ? { source: Number(part[1]) } : { text: part.replace(/\\(?=\[\d\])/g, '') }))
}

/** The answer as it is read out. */
export const withoutNumbers = (text: string) =>
  partsOf(text)
    .map((part) => ('text' in part ? part.text : ''))
    .join('')

/** Some text and the numbers that stand behind it. */
export interface Run {
  text: string
  sources: number[]
}

export function runsOf(text: string): Run[] {
  const runs: Run[] = []
  for (const part of partsOf(text)) {
    if ('text' in part) runs.push({ text: part.text, sources: [] })
    else if (runs.length > 0) runs[runs.length - 1].sources.push(part.source)
    else runs.push({ text: '', sources: [part.source] })
  }
  return runs
}

/** Where the last word of a run begins, which has to stay on one line with its numbers; the end if it has none. */
export const lastWordAt = ({ text, sources }: Run) => (sources.length > 0 ? text.search(/\S*$/) : text.length)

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

/** What a written answer says with the number of source `n`. */
export const saidFrom = (answer: string, n: number): string[] =>
  runsOf(answer)
    .filter(({ sources }) => sources.includes(n))
    .map(({ text }) => text)

export interface Sentence {
  text: string
  /** Says much the same as something the answer took from here. */
  alike: boolean
}

export interface Line {
  heading: boolean
  sentences: Sentence[]
}

/**
 * The text of a source, line by line, with the sentences marked that resemble most what the answer `said` from it. The
 * letters are compared, nothing is understood: it helps the eye to find the place, and is said to be no more than that.
 */
export function linesOf({ text, headings }: { text: string; headings: readonly string[] }, said: readonly string[]): Line[] {
  const wanted = said.map(pairs)
  return text
    .split(/\n+/)
    .filter((line) => line.trim() !== '')
    .map((line) => ({
      heading: headings.includes(line),
      sentences: line.split(/(?<=[.!?。])\s+/).map((sentence) => {
        const own = pairs(sentence)
        return { text: sentence, alike: wanted.some((one) => likeness(one, own) >= ALIKE) }
      }),
    }))
}

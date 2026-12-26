import { describe, expect, it } from 'vitest'
import { lastWordAt, linesOf, partsOf, runsOf, saidFrom, withoutNumbers } from './parts'

const TTEOK = {
  text: '재료\n\n두 사람이 먹을 양입니다. 떡 300그램, 어묵 두 장, 대파 한 대를 준비합니다.\n\n만드는 순서\n\n냄비에 물 두 컵을 넣고 끓입니다. 5분 뒤에 어묵과 대파를 넣습니다. 국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.',
  headings: ['재료', '만드는 순서'],
}
/** The sentences of source 1 that are marked. */
const marked = (source: typeof TTEOK, answer: string) =>
  linesOf(source, saidFrom(answer, 1))
    .flatMap((line) => line.sentences)
    .filter((s) => s.alike)
    .map((s) => s.text)

describe('A13 the parts of an answer', () => {
  it('finds the numbers of the sources', () => {
    expect(partsOf('8시에 닫습니다.[1][2] 월요일은 쉽니다.[3]')).toEqual([{ text: '8시에 닫습니다.' }, { source: 1 }, { source: 2 }, { text: ' 월요일은 쉽니다.' }, { source: 3 }])
    expect(partsOf('[메모] 아직 [12')).toEqual([{ text: '[메모] 아직 [12' }])
    expect(partsOf('')).toEqual([])
    expect(withoutNumbers('8시에 닫습니다.[1][2] 월요일은 쉽니다.[3]')).toBe('8시에 닫습니다. 월요일은 쉽니다.')
  })

  it('leaves the brackets of the text itself alone', () => {
    expect(partsOf('arr\\[1]\\[2]를 씁니다.[1]')).toEqual([{ text: 'arr[1][2]를 씁니다.' }, { source: 1 }])
    expect(partsOf('C:\\글\\[메모]')).toEqual([{ text: 'C:\\글\\[메모]' }])
    expect(withoutNumbers('arr\\[1]입니다.[2]')).toBe('arr[1]입니다.')
    expect(saidFrom('arr\\[1]입니다.[2] 끝입니다.[1]', 1)).toEqual([' 끝입니다.'])
  })

  it('keeps the last word of a sentence with its numbers', () => {
    const [closes, monday] = runsOf('8시에 닫습니다.[1][2] 월요일은 쉽니다.[3]')
    expect([closes, monday]).toEqual([{ text: '8시에 닫습니다.', sources: [1, 2] }, { text: ' 월요일은 쉽니다.', sources: [3] }])
    expect([closes, monday].map((run) => run.text.slice(lastWordAt(run)))).toEqual(['닫습니다.', '쉽니다.'])
    // What has no number may break anywhere.
    expect(runsOf('주소는 example.com[1] 끝').map((run) => run.text.slice(lastWordAt(run)))).toEqual(['example.com', ''])
    expect(runsOf('[1] 앞에 섰습니다.')).toEqual([{ text: '', sources: [1] }, { text: ' 앞에 섰습니다.', sources: [] }])
  })

  it('marks the sentences an answer resembles, whatever their endings', () => {
    expect(marked(TTEOK, '국물이 걸쭉해질 때까지 약한 불에서 5분을 더 끓이면 된다.[1]')).toEqual(['국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.'])
    // One sentence of the answer may be made from two of the post.
    expect(marked(TTEOK, '어묵과 대파를 넣고 국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓이면 된다.[1]')).toEqual([
      '5분 뒤에 어묵과 대파를 넣습니다.',
      '국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.',
    ])
    expect(linesOf(TTEOK, []).map((line) => [line.sentences.length, line.heading])).toEqual([[1, true], [2, false], [1, true], [3, false]])
  })

  it('leaves alone what another source says, what is only a word, and what is nowhere', () => {
    expect(marked(TTEOK, '국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.[2]')).toEqual([])
    expect(marked(TTEOK, '재료는 마트에서 삽니다.[1]')).toEqual([])
    expect(marked(TTEOK, '국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.')).toEqual([])
  })
})

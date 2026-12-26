import { describe, expect, it } from 'vitest'
import { linesOf, partsOf, withoutNumbers } from './parts'

const TTEOK = {
  n: 1,
  text: '재료\n\n두 사람이 먹을 양입니다. 떡 300그램, 어묵 두 장, 대파 한 대를 준비합니다.\n\n만드는 순서\n\n냄비에 물 두 컵을 넣고 끓입니다. 5분 뒤에 어묵과 대파를 넣습니다. 국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.',
}
const marked = (source: typeof TTEOK, answer: string) =>
  linesOf(source, answer)
    .flat()
    .filter((s) => s.alike)
    .map((s) => s.text)

describe('A13 the parts of an answer', () => {
  it('finds the numbers of the sources', () => {
    expect(partsOf('8시에 닫습니다.[1][2] 월요일은 쉽니다.[3]')).toEqual([{ text: '8시에 닫습니다.' }, { source: 1 }, { source: 2 }, { text: ' 월요일은 쉽니다.' }, { source: 3 }])
    expect(partsOf('[메모] 아직 [12')).toEqual([{ text: '[메모] 아직 [12' }])
    expect(partsOf('')).toEqual([])
    expect(withoutNumbers('8시에 닫습니다.[1][2] 월요일은 쉽니다.[3]')).toBe('8시에 닫습니다. 월요일은 쉽니다.')
  })

  it('marks the sentences an answer resembles, whatever their endings', () => {
    expect(marked(TTEOK, '국물이 걸쭉해질 때까지 약한 불에서 5분을 더 끓이면 된다.[1]')).toEqual(['국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.'])
    // One sentence of the answer may be made from two of the post.
    expect(marked(TTEOK, '어묵과 대파를 넣고 국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓이면 된다.[1]')).toEqual([
      '5분 뒤에 어묵과 대파를 넣습니다.',
      '국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.',
    ])
    expect(linesOf(TTEOK, '').map((line) => line.length)).toEqual([1, 2, 1, 3])
  })

  it('leaves alone what another source says, what is only a word, and what is nowhere', () => {
    expect(marked(TTEOK, '국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.[2]')).toEqual([])
    expect(marked(TTEOK, '재료는 마트에서 삽니다.[1]')).toEqual([])
    expect(marked(TTEOK, '국물이 걸쭉해질 때까지 약한 불에서 5분 더 끓입니다.')).toEqual([])
  })
})

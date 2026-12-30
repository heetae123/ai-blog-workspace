// The three cards of every step, and how a choice is told in a few words. The cards lie far enough apart that the
// picture beside them changes; how well each of them finds was measured with the exam (B02 8.5).
import { by } from '../format'
import { changesOf, knobOf, START, textOf, valueOf, type KnobName, type Part, type Recipe } from './recipe'

export interface Option {
  value: number
  title: string
  text: string
  said: string // in the list of the steps
}
export const OPTIONS: Record<Part, { knob: KnobName; options: readonly Option[] }> = {
  cut: {
    knob: 'longest',
    options: [
      { value: 150, title: '짧게', text: '한 조각에 150자까지', said: '150자' },
      { value: 400, title: '보통', text: '한 조각에 400자까지', said: '400자' },
      { value: 1000, title: '길게', text: '한 조각에 1,000자까지', said: '1,000자' },
    ],
  },
  words: {
    knob: 'repeat',
    options: [
      { value: 0, title: '한 번만 세기', text: '열 번 나와도 한 번과 같아요', said: '한 번만 세기' },
      { value: 1.2, title: '조금 더 주기', text: '처음 몇 번만 점수가 올라요', said: '조금 더 주기' },
      { value: 3, title: '많이 더 주기', text: '나올 때마다 점수가 올라요', said: '많이 더 주기' },
    ],
  },
  meaning: {
    knob: 'share',
    options: [
      { value: 0, title: '낱말만', text: '글자가 똑같은지만 봐요', said: '낱말만' },
      { value: 40, title: '뜻도 조금', text: '낱말 60 · 뜻 40', said: '낱말 60 · 뜻 40' },
      { value: 100, title: '뜻만', text: '뜻이 가까운지만 봐요', said: '뜻만' },
    ],
  },
  pick: {
    knob: 'pieces',
    options: [
      { value: 3, title: '조금', text: '조각 3개', said: '3개' },
      { value: 5, title: '보통', text: '조각 5개', said: '5개' },
      { value: 8, title: '넉넉히', text: '조각 8개', said: '8개' },
    ],
  },
  answer: {
    knob: 'freedom',
    options: [
      { value: 0, title: '늘 같은 답', text: '가장 그럴듯한 말만 골라요', said: '늘 같은 답' },
      { value: 0.7, title: '조금 자유롭게', text: '가끔 다른 말을 골라요', said: '조금 자유롭게' },
      { value: 1.5, title: '많이 자유롭게', text: '드문 말도 골라요', said: '많이 자유롭게' },
    ],
  },
}

const inPart = (recipe: Recipe, part: Part) => changesOf(recipe).filter((k) => k.part === part)

/** The value of one setting in a few words: "150자", "낱말 60 · 뜻 40". */
function shortOf(recipe: Recipe, name: KnobName): string {
  const knob = knobOf(name)
  const value = valueOf(recipe, knob)
  const card = OPTIONS[knob.part].knob === name ? OPTIONS[knob.part].options.find((o) => o.value === value) : undefined
  if (card) return card.said
  if (name === 'share') return `낱말 ${100 - Number(value)} · 뜻 ${value}`
  return textOf(recipe, knob)
}

/** What a part does, by its most important setting: "400자", "낱말만", "5개". */
export const mainOf = (recipe: Recipe, part: Part) => shortOf(recipe, OPTIONS[part].knob)

/** What was chosen in a part, for the list of the steps. */
export function saidOf(recipe: Recipe, part: Part): string {
  const [first, ...others] = inPart(recipe, part)
  if (!first) return '그대로'
  const name = first.name as KnobName
  const isMain = OPTIONS[part].knob === name || /[자개]$/.test(textOf(recipe, first))
  return `${isMain ? '' : `${first.label} `}${shortOf(recipe, name)}${others.length ? ` 외 ${others.length}개` : ''}`
}

/** All of a part in one line, for the table at the end. */
export function fullOf(recipe: Recipe, part: Part): string {
  const main = shortOf(recipe, OPTIONS[part].knob)
  const line = { cut: `한 조각에 ${main}까지`, words: main, meaning: main, pick: `조각 ${main}`, answer: main }[part]
  const others = inPart(recipe, part).filter((k) => k.name !== OPTIONS[part].knob)
  return [part === 'words' && /^\d/.test(main) ? `더 주는 정도 ${main}` : part === 'answer' && /^\d/.test(main) ? `자유로움 ${main}` : line, ...others.map((k) => `${k.label} ${textOf(recipe, k)}`)].join(', ')
}

/** "400자로 되돌리고 다음", "150자로 계속하기": the value itself where it is one number with its unit. */
export function wordsFor(recipe: Recipe, part: Part): { back: string; on: string } {
  const [only, ...others] = inPart(recipe, part)
  const told = only && others.length === 0 ? [textOf(START, only), textOf(recipe, only)] : []
  const isPlain = told.length > 0 && told.every((t) => /^[\d,]+[가-힣]+$/.test(t))
  return isPlain ? { back: `${by(told[0])} 되돌리고 다음`, on: `${by(told[1])} 계속하기` } : { back: '되돌리고 다음', on: '이대로 계속하기' }
}

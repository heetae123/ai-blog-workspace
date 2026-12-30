// The way to a RAG of one's own (B02 10.5): three questions, or the five parts of lab/tune with every setting; then both
// are compared with the RAG in use, get a name and are kept.
import type { Stop } from '../Looks'
import { useSeen } from '../seen'
import { mainOf } from '../tune/options'
import { changesOf, isSame, useRecipe, type Part, type Recipe } from '../tune/recipe'
import { useStops } from '../tune/stops'
import { tunePath } from '../tune/views'
import { allOf, BASIC, type AskRags, type Shown } from '../../rags'

export const LAB = { label: 'RAG 실험실', to: '/lab' } as const
export const makePath = (question?: number) => (question === undefined ? '/lab/make' : `/lab/make/${question}`)
export const ragPath = (id: string | null) => `/lab/rags/${id ?? BASIC}`

/** What the easy way asks: one setting of three of the parts. */
export const QUESTIONS = [
  { part: 'cut', name: '글 자르기' },
  { part: 'meaning', name: '중요하게 볼 것' },
  { part: 'pick', name: '읽을 조각' },
] as const satisfies readonly { part: Part; name: string }[]

/** The steps of the way that was taken, and where its settings can be changed again. */
export function useWay(): { stops: Stop[]; again: string } {
  const { recipe } = useRecipe()
  const { seen } = useSeen('make')
  const parts = useStops()
  const easy = QUESTIONS.map(({ part, name }, i) => ({ name, to: makePath(i + 1), done: seen.has(`${i + 1}/end`), value: mainOf(recipe, part) }))
  const isDetailed = parts.every((s) => s.done) && !easy.every((s) => s.done)
  return {
    stops: [...(isDetailed ? parts : easy), { name: '견줘 보기', to: '/lab/compare', done: seen.has('compare/end') }, { name: '이름 짓고 켜기', to: '/lab/save', done: false }],
    again: isDetailed ? tunePath('end') : makePath(1),
  }
}

/** Something has been begun already: that is not thrown away without a word. */
export function useIsBegun(): boolean {
  const { recipe } = useRecipe()
  const make = useSeen('make')
  const tune = useSeen('tune')
  return changesOf(recipe).length > 0 || make.seen.size > 0 || tune.seen.size > 0
}

/** Forgets what has been made so far, so that the next RAG begins anew: with the basic values, or with those of another. */
export function useMakeAnew(): (recipe?: Recipe) => void {
  const { begin, reset } = useRecipe()
  const make = useSeen('make')
  const tune = useSeen('tune')
  return (recipe) => {
    if (recipe) begin(recipe)
    else reset()
    make.forget()
    tune.forget()
  }
}

/** The RAG that does just the same, if there is one already. */
export const twinOf = (rags: AskRags, recipe: Recipe): Shown | undefined => allOf(rags).find((r) => isSame(r.recipe, recipe))

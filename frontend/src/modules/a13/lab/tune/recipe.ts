// The settings that are tried in the lab (B02 8.1): their names, their ranges, and the ones on trial. They are kept for
// this tab only and change no answer until a RAG is made of them (B02 10).
import { useSyncExternalStore } from 'react'
import type { components } from '../../../../shared/api/schema'

export type Recipe = components['schemas']['LabRecipe']
export type Part = keyof Recipe
export const PARTS = ['cut', 'words', 'meaning', 'pick', 'answer'] as const satisfies readonly Part[]

/** The basic RAG: what answers when nobody has chosen another one ("기본 값" on the screens). */
export const START: Recipe = {
  cut: { where: 'sentence', longest: 400, overlap: 1 },
  words: { repeat: 1.2, length: 0.75 },
  meaning: { share: 0, numbers: 24 },
  pick: { candidates: 20, variety: 0, pieces: 5 },
  answer: { freedom: 0, reads: 8192 },
}

export const PART_NAMES: Record<Part, { title: string; sub: string }> = {
  cut: { title: '글 자르기', sub: '글을 조각으로 나눠요' },
  words: { title: '낱말 점수', sub: '같은 낱말을 세요' },
  meaning: { title: '뜻 점수', sub: '뜻이 가까운지 재요' },
  pick: { title: '고르기', sub: '순위를 정하고 추려요' },
  answer: { title: 'AI가 답하기', sub: '조각을 읽고 써요' },
}

export interface Knob {
  part: Part
  name: string
  label: string
  en: string // the name that is used elsewhere
  options?: readonly (readonly [string | number, string])[] // one of a few; otherwise a range
  min?: number
  max?: number
  step?: number
  text: (value: number | string) => string
}

const wheres = [['sentence', '문장 끝'], ['heading', '소제목'], ['fixed', '글자 수']] as const
const reads = [[4096, '4,096'], [8192, '8,192'], [16384, '16,384']] as const
const named = (options: readonly (readonly [string | number, string])[]) => (value: number | string) => options.find(([v]) => v === value)![1]

export const KNOBS = [
  { part: 'cut', name: 'where', label: '자르는 곳', en: 'strategy', options: wheres, text: named(wheres) },
  { part: 'cut', name: 'longest', label: '조각의 최대 길이', en: 'max_chars', min: 100, max: 1000, step: 50, text: (v) => `${Number(v).toLocaleString('en-US')}자` },
  { part: 'cut', name: 'overlap', label: '앞 조각과 겹치기', en: 'overlap', min: 0, max: 3, step: 1, text: (v) => (v === 0 ? '안 겹침' : `${v}문장`) },
  { part: 'words', name: 'repeat', label: '여러 번 나오면 더 줄까', en: 'k1', min: 0, max: 3, step: 0.1, text: (v) => Number(v).toFixed(1) },
  { part: 'words', name: 'length', label: '긴 조각은 깎을까', en: 'b', min: 0, max: 1, step: 0.05, text: (v) => Number(v).toFixed(2) },
  { part: 'meaning', name: 'share', label: '낱말과 뜻의 비중', en: 'weights', min: 0, max: 100, step: 5, text: (v) => `${100 - Number(v)} : ${v}` },
  { part: 'meaning', name: 'numbers', label: '뜻을 적는 숫자의 개수', en: 'dim', min: 4, max: 64, step: 4, text: (v) => `${v}개` },
  { part: 'pick', name: 'candidates', label: '먼저 뽑을 후보', en: 'top_k', min: 10, max: 50, step: 5, text: (v) => `${v}개` },
  { part: 'pick', name: 'variety', label: '서로 비슷한 조각 빼기', en: 'MMR λ', min: 0, max: 90, step: 10, text: (v) => (v === 0 ? '끔' : `${v}%`) },
  { part: 'pick', name: 'pieces', label: 'AI에게 줄 조각', en: 'top_n', min: 1, max: 8, step: 1, text: (v) => `${v}개` },
  { part: 'answer', name: 'freedom', label: '답의 자유로움', en: 'temperature', min: 0, max: 1.5, step: 0.1, text: (v) => (v === 0 ? '0' : Number(v).toFixed(1)) },
  { part: 'answer', name: 'reads', label: '한 번에 읽는 양', en: 'num_ctx', options: reads, text: named(reads) },
] as const satisfies readonly Knob[]
export type KnobName = (typeof KNOBS)[number]['name']
export const knobOf = (name: KnobName): Knob => KNOBS.find((k) => k.name === name)!

type Values = Record<string, number | string>
export const valueOf = (recipe: Recipe, knob: Knob): number | string => (recipe[knob.part] as Values)[knob.name]
export const withValue = (recipe: Recipe, knob: Knob, value: number | string): Recipe => ({ ...recipe, [knob.part]: { ...recipe[knob.part], [knob.name]: value } })

/** The settings that differ from the basic ones. With fixed cutting the overlap is counted in letters. */
export const changesOf = (recipe: Recipe): Knob[] => KNOBS.filter((k) => valueOf(recipe, k) !== valueOf(START, k))
export function textOf(recipe: Recipe, knob: Knob): string {
  const value = valueOf(recipe, knob)
  if (knob.name === 'overlap' && recipe.cut.where === 'fixed') return value === 0 ? '안 겹침' : `${Math.min(Number(value) * 50, Math.floor(recipe.cut.longest / 2))}자`
  return knob.text(value)
}

/** The same with another weight between words and meaning. */
export const withShare = (recipe: Recipe, share: number): Recipe => ({ ...recipe, meaning: { ...recipe.meaning, share } })

/** Two RAGs that do the same. */
export const isSame = (one: Recipe, other: Recipe) => KNOBS.every((k) => valueOf(one, k) === valueOf(other, k))

function isAllowed(knob: Knob, value: unknown): boolean {
  if (knob.options) return knob.options.some(([v]) => v === value)
  return typeof value === 'number' && value >= knob.min! && value <= knob.max!
}

/** Why a setting moves nothing as things stand. */
export function idle(name: KnobName, recipe: Recipe): string | undefined {
  if (name === 'numbers' && recipe.meaning.share === 0) return '지금은 뜻의 비중이 0%라서, 숫자의 개수를 바꿔도 결과가 같아요.'
  if ((name === 'repeat' || name === 'length') && recipe.meaning.share === 100) return '지금은 뜻만 보고 있어서, 낱말 점수를 바꿔도 결과가 같아요.'
  if (name === 'candidates' && recipe.pick.variety === 0) return '비슷한 조각 빼기가 꺼져 있으면, 후보를 늘려도 앞에서부터 고르는 것은 같아요.'
  return undefined
}

// ---- the ones on trial ----

const KEY = 'aibw.lab.recipe'

/** What was kept, as far as it still makes sense. */
function read(): Recipe {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<Record<Part, Values>> | null
    return (KNOBS as readonly Knob[]).reduce((recipe, knob) => {
      const value = kept?.[knob.part]?.[knob.name]
      return value !== undefined && isAllowed(knob, value) ? withValue(recipe, knob, value) : recipe
    }, START)
  } catch {
    return START
  }
}

let current: Recipe | undefined
const watchers = new Set<() => void>()
const getRecipe = () => (current ??= read())
function setRecipe(recipe: Recipe): void {
  current = recipe
  try {
    sessionStorage.setItem(KEY, JSON.stringify(recipe))
  } catch {
    // It is not kept then.
  }
  watchers.forEach((tell) => tell())
}
/** Forgets what is held in memory, as loading the page anew does (for tests). */
export const reloadRecipe = () => {
  current = undefined
}

export function useRecipe() {
  const recipe = useSyncExternalStore((tell) => {
    watchers.add(tell)
    return () => watchers.delete(tell)
  }, getRecipe)
  return {
    recipe,
    changes: changesOf(recipe),
    change: (name: KnobName, value: number | string) => setRecipe(withValue(getRecipe(), knobOf(name), value)),
    /** Begins with the values of a RAG that there is already. */
    begin: setRecipe,
    /** Back to the first values: of one part, or of all. */
    reset: (part?: Part) => setRecipe(part ? { ...getRecipe(), [part]: START[part] } : START),
    /** One setting back to its first value. */
    undo: (name: KnobName) => setRecipe(withValue(getRecipe(), knobOf(name), valueOf(START, knobOf(name)))),
  }
}

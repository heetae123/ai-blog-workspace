// What the server calculates for the settings on trial: the search in one's own posts, and the marks of the exam.
import { useCallback, useEffect, useState } from 'react'
import { keepPreviousData, skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '../../../../shared/api/client'
import type { components } from '../../../../shared/api/schema'
import { ASK_TIMEOUT_MS, askKeys, tidyQuestion } from '../../../../shared/ask'
import { listTalks } from '../../api'
import { START, type Recipe } from './recipe'

export type LabTry = components['schemas']['LabTry']
export type LabView = components['schemas']['LabView']
export type LabPiece = LabView['ranked'][number]
export type LabExam = components['schemas']['LabExam']
export type LabScore = LabExam['base']

const postTry = async (body: components['schemas']['LabTryRequest']) => (await apiFetch<LabTry>('/ask/lab/try', { method: 'POST', body, timeoutMs: ASK_TIMEOUT_MS })).data
const postExam = async (recipes: Recipe[]) => (await apiFetch<LabExam>('/ask/lab/exam', { method: 'POST', body: { recipes }, timeoutMs: ASK_TIMEOUT_MS })).data

/** What decides which pieces are found: how the AI writes has no part in it. */
const searchKey = ({ cut, words, meaning, pick }: Recipe) => JSON.stringify([cut, words, meaning, pick])

// ---- the question of the lab ----

/** One of the conversations: with these it is asked for again when something was asked or deleted. */
const LAST = [...askKeys.talks, 'last question'] as const
const HELD = ['a13', 'lab', 'question'] as const
interface Held {
  question: string | null
  over: string // the question of the address that it has taken the place of
}

/**
 * The question of the lab: the one that was typed here, before that the one of the address (`given`), before that the one
 * that was asked last. Null when there is none: then the server has one. It is held with the other answers of the server,
 * which are forgotten when somebody logs out.
 */
export function useQuestion(given = '') {
  const client = useQueryClient()
  const { data: held } = useQuery<Held>({ queryKey: HELD, queryFn: skipToken, staleTime: Infinity, gcTime: Infinity })
  const typed = held && (given === '' || held.over === given) ? held : undefined
  const { data: last, isPending } = useQuery({
    queryKey: LAST,
    queryFn: async ({ signal }) => tidyQuestion((await listTalks(undefined, signal)).items[0]?.title ?? '') || null,
    enabled: given === '' && held === undefined,
    staleTime: Infinity,
    gcTime: Infinity,
    networkMode: 'always',
    retry: false,
  })
  /** `over`: when the question comes with an address, and is not typed. */
  const ask = useCallback((question: string, over?: string) => client.setQueryData<Held>(HELD, (before) => ({ question: tidyQuestion(question) || null, over: over ?? before?.over ?? '' })), [client])
  return { question: typed ? typed.question : given || (last ?? null), isKnown: typed !== undefined || given !== '' || !isPending, ask }
}

/**
 * What the settings find, next to what is found now. While a slider moves, one request is under way at a time, and the
 * last value is asked for when it is back; until then the picture of before stays (`isLate`). `waits`: it is not known yet
 * whose settings these are.
 */
export function useTry(recipe: Recipe, { meaning = false, instead, waits = false }: { meaning?: boolean; instead?: string; waits?: boolean } = {}) {
  const { question: asked, isKnown } = useQuestion()
  const question = instead ?? asked
  const wanted = JSON.stringify([question, searchKey(recipe), meaning])
  const [sent, setSent] = useState({ key: wanted, recipe, question })
  const query = useQuery({
    queryKey: ['a13', 'lab', 'try', sent.key],
    queryFn: () => postTry({ recipe: sent.recipe, meaning, ...(sent.question !== null && { question: sent.question }) }),
    enabled: !waits && (isKnown || instead !== undefined) && (sent.question !== null || question === null),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    networkMode: 'always',
    retry: false,
  })
  if (!query.isFetching && sent.key !== wanted) setSent({ key: wanted, recipe, question })
  return { data: query.data, isLate: sent.key !== wanted || query.isPlaceholderData, isError: query.isError && sent.key === wanted, retry: () => void query.refetch() }
}

/** The marks of one recipe, with the questions that it answers and the settings in use do not, or the other way round. */
export function useExam(recipe: Recipe) {
  const key = searchKey(recipe)
  return useQuery({ queryKey: ['a13', 'lab', 'exam', key], queryFn: () => postExam([recipe]), placeholderData: keepPreviousData, staleTime: Infinity, networkMode: 'always', retry: false })
}

const marks = new Map<string, LabScore>()
let exam: Pick<LabExam, 'n_questions' | 'n_texts' | 'base'> | undefined
/** Forgets the marks (for tests). */
export function forgetMarks(): void {
  marks.clear()
  exam = undefined
}
const AT_ONCE = 3

/** The marks of many recipes, a few at a time: the picture grows while they come. */
export function useMarks(recipes: readonly Recipe[]) {
  const [, redraw] = useState(0)
  const [failed, setFailed] = useState<string>()
  const [round, setRound] = useState(0)
  const key = JSON.stringify(recipes.map(searchKey))
  useEffect(() => {
    let on = true
    const work = async () => {
      const missing = recipes.filter((r) => !marks.has(searchKey(r)))
      for (let i = 0; i < missing.length && on; i += AT_ONCE) {
        const some = missing.slice(i, i + AT_ONCE)
        const found = await postExam(some)
        some.forEach((r, at) => marks.set(searchKey(r), found.scores[at]))
        exam = found
        if (on) redraw((n) => n + 1)
      }
    }
    work().catch(() => on && setFailed(key))
    return () => {
      on = false
    }
    // oxlint-disable-next-line react/exhaustive-deps -- the key says all of the recipes
  }, [key, round])
  const again = () => {
    setFailed(undefined)
    setRound((n) => n + 1)
  }
  return { exam, scores: recipes.map((r) => marks.get(searchKey(r))), isError: failed === key, retry: again }
}

/** Among the example texts: by the words a piece about an airplane (비행기) is first, by the meaning the one about rain (비). */
export const TURNING = '비 오는 날에는 무엇을 해?'
/** What is told of these two pieces: the answer, and the sentence that only has a letter in common with the question. */
export const TURNING_QUOTES = ['비가 오면 바다 대신 수족관에 간다.', '비행기는 김포공항에서 아침 10시에 떠난다.']

/** The same with the meaning. As long as nobody has asked anything, the example texts get the question at which the
 *  meaning makes a difference. */
export function useMeaning(recipe: Recipe) {
  const { question } = useQuestion()
  const plain = useTry(START)
  const isExample = question === null && plain.data?.source === 'example'
  const tried = useTry(recipe, { meaning: true, instead: isExample ? TURNING : undefined })
  // Until it is known whose texts these are, nothing is shown that would change at once.
  return plain.data ? tried : { ...plain, data: undefined }
}

// One question answered with settings that are on trial. The answer belongs to no conversation and is not kept (B02 10.3).
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '../../../../shared/api/client'
import type { components } from '../../../../shared/api/schema'
import { ASK_TIMEOUT_MS } from '../../../../shared/ask'
import { isGone } from '../../api'
import type { Recipe } from '../tune/recipe'

export type LabAnswer = components['schemas']['LabAnswer']
const LOOK_AGAIN_MS = 400

export interface Trial {
  question: string
  round: number
}
let rounds = 0
/** Asked once more, it is another one, also after somebody was on another page: the AI may have been switched on. */
export const newTrial = (question: string): Trial => ({ question, round: (rounds += 1) })

export function useLabAnswer(recipe: Recipe | undefined, trial: Trial | undefined, isNext: boolean) {
  const begun = useQuery({
    queryKey: ['a13', 'lab', 'answer', JSON.stringify(recipe), trial?.question, trial?.round],
    queryFn: async () => (await apiFetch<LabAnswer>('/ask/lab/answer', { method: 'POST', body: { question: trial!.question, recipe }, timeoutMs: ASK_TIMEOUT_MS })).data,
    enabled: recipe !== undefined && trial !== undefined && isNext,
    staleTime: Infinity,
    networkMode: 'always',
    retry: false,
  })
  const id = begun.data?.id
  const live = useQuery({
    queryKey: ['a13', 'lab', 'answered', id],
    queryFn: async ({ signal }) => (await apiFetch<LabAnswer>(`/ask/lab/answers/${id}`, { signal })).data,
    enabled: id !== undefined,
    staleTime: Infinity,
    networkMode: 'always',
    retry: (times, error) => times < 6 && !isGone(error),
    retryDelay: 1000,
    refetchInterval: ({ state }) => (state.data?.state === 'DONE' || state.status === 'error' ? false : LOOK_AGAIN_MS),
  })
  const answer = live.data ?? begun.data
  const error = begun.error ?? live.error
  return { answer, error, isOver: error !== null || answer?.state === 'DONE' }
}

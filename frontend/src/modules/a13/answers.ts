// The answers of this browser tab. An answer is written elsewhere while it is read here, so there are two steps: asking
// gives it a number, and then it is read again and again until it is finished. Both are kept in the query cache by the
// question: whoever comes back from a post or from the 3D page finds the same answer.
import { queryOptions, QueryObserver, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { askKeys, readyQuery } from '../../shared/ask'
import { getAnswer, postQuestion, type AskAnswer } from './api'

const LOOK_AGAIN_MS = 400
/** The service forgets an answer after half an hour as well. */
const KEPT_MS = 30 * 60_000

/** An answer that is still being written for an earlier question of this tab. */
function unfinished(client: QueryClient): AskAnswer | undefined {
  return client
    .getQueriesData<AskAnswer>({ queryKey: askKeys.answers })
    .map(([, answer]) => answer)
    .find((answer) => answer !== undefined && answer.state !== 'DONE')
}

/** Asks once. No signal: leaving the page early must not lose the number of an answer that is being written already. */
export const askedQuery = (question: string) =>
  queryOptions({
    queryKey: askKeys.asked(question),
    queryFn: async ({ client }) => {
      // The posts are just being read for this question: once is enough, and one reader keeps one of the few workers of
      // the server busy, not two.
      if (client.getQueryState(askKeys.ready)?.fetchStatus === 'fetching') await client.query(readyQuery).catch(() => undefined)
      const left = unfinished(client)
      const answer = await postQuestion(question, left?.id)
      if (left) {
        // Given up now. Whoever goes back to that question asks it anew.
        client.removeQueries({ queryKey: askKeys.answer(left.id) })
        if (left.question !== question) client.removeQueries({ queryKey: askKeys.asked(left.question) })
      }
      client.setQueryData(askKeys.answer(answer.id), answer)
      return answer.id
    },
    staleTime: Infinity,
    gcTime: KEPT_MS,
    networkMode: 'always', // see readyQuery
  })

export const answerQuery = (id: string) =>
  queryOptions({
    queryKey: askKeys.answer(id),
    queryFn: ({ signal }) => getAnswer(id, signal),
    staleTime: Infinity,
    gcTime: KEPT_MS,
    networkMode: 'always',
    // A request that gets lost does not lose the answer, nor does the server when it tries nothing for five seconds
    // after it could not reach the search once. An answer that is gone does not come back.
    retry: (times, error) => times < 6 && !(error instanceof ApiError && error.status === 404),
    retryDelay: 1000,
    refetchInterval: ({ state }) => (state.data?.state === 'DONE' || state.status === 'error' ? false : LOOK_AGAIN_MS),
  })

export interface Asked {
  /** Undefined until the question has been taken. */
  answer: AskAnswer | undefined
  error: Error | null
  again: () => void
}

/** The answer to a question as far as it is; asks it if nobody has yet. */
export function useAnswer(question: string): Asked {
  const client = useQueryClient()
  const asked = useQuery({ ...askedQuery(question), enabled: question !== '' })
  const id = asked.data
  const kept = useQuery({ ...answerQuery(id ?? ''), enabled: id !== undefined })
  return {
    answer: id === undefined ? undefined : kept.data,
    error: asked.error ?? (id === undefined || kept.data?.state === 'DONE' ? null : kept.error),
    again: () => void client.resetQueries({ queryKey: askKeys.asked(question) }),
  }
}

type Watched = Pick<AskAnswer, 'state' | 'result' | 'text' | 'trouble' | 'sources'>
const NOT_WRITTEN: Watched = { state: 'DONE', result: null, text: '', trouble: 'AI_FAILED', sources: [] }

/** The same answer for something that is not a React component (the 3D scene). */
export function watchAnswer(client: QueryClient, question: string) {
  const asked = askedQuery(question)
  const idNow = () => client.getQueryData(asked.queryKey)
  return {
    /** null before anything is known. */
    get now(): Watched | null {
      const id = idNow()
      if (client.getQueryState(id === undefined ? asked.queryKey : askKeys.answer(id))?.status === 'error') return NOT_WRITTEN
      return (id === undefined ? undefined : client.getQueryData(answerQuery(id).queryKey)) ?? null
    },
    listen(run: () => void): () => void {
      let followed: string | undefined
      let leaveIt = () => {}
      const follow = () => {
        const id = idNow()
        if (id === followed || id === undefined) return
        followed = id
        leaveIt()
        leaveIt = new QueryObserver(client, answerQuery(id)).subscribe(run)
      }
      const stop = new QueryObserver(client, asked).subscribe(() => {
        follow()
        run()
      })
      follow()
      return () => {
        stop()
        leaveIt()
      }
    },
  }
}

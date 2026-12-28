// Asking a question about one's own posts (A13), as far as other modules offer it: the home page, the post list and
// the sidebar have a way there. The page itself is modules/a13.
import { useCallback } from 'react'
import { queryOptions, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiFetch } from './api/client'
import type { components } from './api/schema'

/** Offer to ask only where this route is registered. */
export const ASK_ROUTE_ID = 'a13.ask'
/** Letters of a question; the server accepts no more. */
export const MAX_QUESTION = 200
/** The server first sends posts that have changed to the search, so this can take longer than an ordinary request. */
export const ASK_TIMEOUT_MS = 35_000
const LOOK_AGAIN_MS = 5_000

export const askKeys = {
  ready: ['a13', 'ready'] as const,
  /** Which answer and conversation a question has begun (Begun). */
  asked: (question: string) => ['a13', 'asked', question] as const,
  answer: (id: string) => ['a13', 'answer', id] as const,
  /** The list of the conversations, and one of them. */
  talks: ['a13', 'talks'] as const,
  talk: (id: string) => ['a13', 'talk', id] as const,
  /** Asking within a conversation: a mutation, not a query. */
  askOn: ['a13', 'ask-on'] as const,
}

/** A question as it is asked: without spaces around it and not longer than allowed. No emoji is cut in two. */
export function tidyQuestion(text: string): string {
  return [...text.trim()].slice(0, MAX_QUESTION).join('').trim()
}

/** What came of a question that began a conversation. */
export interface Begun {
  answer: string
  talk: string
}

/** Asks a question: a new conversation begins with it. */
export function askPath(question: string): string {
  const q = tidyQuestion(question)
  return q ? `/ask?q=${encodeURIComponent(q)}` : '/ask'
}

/**
 * Has the posts that changed read and the AI woken, so that the first question need not wait for it. Changes nothing
 * that can be seen, so it is a query: not asked again within a minute.
 */
export const readyQuery = queryOptions({
  queryKey: askKeys.ready,
  queryFn: async () => (await apiFetch<components['schemas']['AskReady']>('/ask/ready', { method: 'POST', timeoutMs: ASK_TIMEOUT_MS })).data,
  staleTime: 60_000,
  // The workspace and its AI are on this computer: they also work without the internet.
  networkMode: 'always',
  // Where it is shown how the AI can be started or installed, it also shows by itself that this worked.
  refetchInterval: ({ state }) => (state.data && state.data.posts > 0 && state.data.ai !== 'READY' ? LOOK_AGAIN_MS : false),
})

/**
 * To be called with a question that somebody asks by hand, wherever that is: it is answered from the posts as they are
 * now, also when the same question has been answered before. One that is just being sent (a double click) is not sent
 * twice, and an answer that is growing before somebody's eyes does not begin again.
 */
export function useAskAnew(): (question: string) => void {
  const client = useQueryClient()
  return useCallback(
    (question) => {
      const queryKey = askKeys.asked(tidyQuestion(question))
      if (client.isFetching({ queryKey }) === 0 && !isGrowing(client, client.getQueryData<Begun>(queryKey)?.answer)) void client.resetQueries({ queryKey })
    },
    [client],
  )
}

function isGrowing(client: QueryClient, id: string | undefined): boolean {
  const answer = id && client.getQueryCache().find<components['schemas']['AskAnswer']>({ queryKey: askKeys.answer(id) })
  return Boolean(answer && answer.isActive() && answer.state.status === 'success' && answer.state.data?.state !== 'DONE')
}

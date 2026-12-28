// The conversations and their answers in this browser tab. An answer is written elsewhere while it is read here, so there
// are two steps: asking gives it a number, and then it is read again and again until it is finished. The server keeps it
// when somebody reads it for the first time after that.
import { infiniteQueryOptions, queryOptions, QueryObserver, useMutation, useMutationState, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { askKeys, readyQuery, type Begun } from '../../shared/ask'
import { deleteTalk, getAnswer, getTalk, listTalks, postQuestion, type AskAnswer, type AskConversationDetail, type AskConversationPage, type AskTurn, type Within } from './api'

const LOOK_AGAIN_MS = 400
/** For an answer that is not on the screen any more. */
const LOOK_FROM_AFAR_MS = 2_000
const KEPT_MS = 30 * 60_000

export const answerQuery = (id: string) =>
  queryOptions({
    queryKey: askKeys.answer(id),
    queryFn: ({ signal }) => getAnswer(id, signal),
    staleTime: Infinity,
    gcTime: KEPT_MS,
    networkMode: 'always', // see readyQuery
    // A request that gets lost does not lose the answer, nor does the server when it tries nothing for five seconds
    // after it could not reach the search once. An answer that is gone does not come back.
    retry: (times, error) => times < 6 && !isGone(error),
    retryDelay: 1000,
    refetchInterval: ({ state }) => (state.data?.state === 'DONE' || state.status === 'error' ? false : LOOK_AGAIN_MS),
  })

export const isGone = (error: unknown) => error instanceof ApiError && error.status === 404

/* ---------- conversations ---------- */

type Talk = InfiniteData<AskConversationDetail, string | undefined>
type Talks = InfiniteData<AskConversationPage, string | undefined>

/** One conversation. Its first page has the last questions, the next one those before them. */
export const talkQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: askKeys.talk(id),
    queryFn: ({ pageParam, signal }) => getTalk(id, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.has_earlier ? page.turns[0]?.id : undefined),
    staleTime: 30_000,
    networkMode: 'always',
  })

export const talksQuery = infiniteQueryOptions({
  queryKey: askKeys.talks,
  queryFn: ({ pageParam, signal }) => listTalks(pageParam, signal),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page) => page.next_cursor ?? undefined,
  networkMode: 'always',
})

export const turnsOf = (talk: Pick<Talk, 'pages'> | undefined): AskTurn[] => (talk ? [...talk.pages].reverse().flatMap((page) => page.turns) : [])

/** The conversation with a question that has just been taken. Asked once more, it stays where it was. */
function withTurn(talk: Talk, answer: AskAnswer, insteadOf: string | undefined): Talk {
  const { id, question } = answer
  const isOld = (turn: AskTurn) => turn.id === insteadOf && turn.question === question
  const turn = (asked_at: string): AskTurn => ({ id, question, asked_at, answer: null, forgotten: false })
  if (turnsOf(talk).some(isOld)) {
    return { ...talk, pages: talk.pages.map((page) => ({ ...page, turns: page.turns.map((old) => (isOld(old) ? turn(old.asked_at) : old)) })) }
  }
  return { ...talk, pages: talk.pages.map((page, i) => (i === 0 ? { ...page, turns: [...page.turns, turn(new Date().toISOString())] } : page)) }
}

async function ask(client: QueryClient, question: string, within?: Within): Promise<AskAnswer> {
  // The posts are just being read for this question: once is enough, and one reader keeps one of the few workers of the
  // server busy, not two.
  if (client.getQueryState(askKeys.ready)?.fetchStatus === 'fetching') await client.query(readyQuery).catch(() => undefined)
  const answer = await postQuestion(question, within)
  const { id, conversation_id } = answer
  client.setQueryData(askKeys.answer(id), answer)
  const { queryKey } = talkQuery(conversation_id)
  await client.cancelQueries({ queryKey }) // it would not know the new question
  client.setQueryData<Talk>(queryKey, (talk) => {
    const nothing = { id: conversation_id, title: question, updated_at: new Date().toISOString(), turns: [], has_earlier: false }
    return talk ? withTurn(talk, answer, within?.insteadOf) : within ? undefined : withTurn({ pages: [nothing], pageParams: [undefined] }, answer, undefined)
  })
  // Something may have been asked in it in another window, too.
  if (within) void client.invalidateQueries({ queryKey })
  void client.invalidateQueries({ queryKey: askKeys.talks })
  void readToTheEnd(client, id)
  return answer
}

/** Somebody may go to another page while an answer is written. It is kept only when it is read, so it is read all the same. */
async function readToTheEnd(client: QueryClient, id: string): Promise<void> {
  const { queryKey, ...query } = answerQuery(id)
  for (;;) {
    const known = client.getQueryData(queryKey)
    if (!known || known.state === 'DONE') return // gone with everything else at the logout, or finished
    await new Promise((resolve) => setTimeout(resolve, LOOK_FROM_AFAR_MS))
    if (!client.getQueryData(queryKey)) return
    try {
      await client.query({ ...query, queryKey, staleTime: LOOK_FROM_AFAR_MS / 2 })
    } catch {
      return
    }
  }
}

/** A question that begins a conversation. It is kept by the question, so that it is asked once, whoever waits for it. */
export const askedQuery = (question: string) =>
  queryOptions({
    queryKey: askKeys.asked(question),
    // No signal: leaving the page early must not lose the number of an answer that is being written already.
    queryFn: async ({ client }): Promise<Begun> => {
      const { id, conversation_id } = await ask(client, question)
      return { answer: id, talk: conversation_id }
    },
    staleTime: Infinity,
    gcTime: KEPT_MS,
    networkMode: 'always',
  })

type Sending = Within & { question: string }

/**
 * Asks within a conversation. What is known of the last question that was sent in `talk` is kept for each of them: with
 * another one on the screen meanwhile, a question that could not be sent must not get lost.
 */
export function useAskOn(talk: string | undefined) {
  const client = useQueryClient()
  const { mutate } = useMutation({
    mutationKey: askKeys.askOn,
    mutationFn: ({ question, ...within }: Sending) => ask(client, question, within),
    networkMode: 'always',
    gcTime: KEPT_MS,
  })
  const sent = useMutationState({
    filters: { mutationKey: askKeys.askOn, predicate: ({ state }) => talk !== undefined && (state.variables as Sending | undefined)?.talk === talk },
    select: ({ state }) => ({ what: state.variables as Sending, status: state.status, error: state.error, answer: (state.data as AskAnswer | undefined)?.id }),
  }).at(-1)
  return { mutate, sent }
}

export function useDeleteTalk() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      deleteTalk(id).catch((error: unknown) => {
        if (!isGone(error)) throw error // deleted in another window
      }),
    networkMode: 'always',
    onSuccess: (_, id) => {
      client.removeQueries({ queryKey: askKeys.talk(id) })
      client.setQueryData<Talks>(askKeys.talks, (talks) => talks && { ...talks, pages: talks.pages.map((page) => ({ ...page, items: page.items.filter((talk) => talk.id !== id) })) })
      void client.invalidateQueries({ queryKey: askKeys.talks })
    },
  })
}

/* ---------- for the 3D scene ---------- */

type Watched = Pick<AskAnswer, 'state' | 'result' | 'text' | 'trouble' | 'sources'>
const NOT_WRITTEN: Watched = { state: 'DONE', result: null, text: '', trouble: 'AI_FAILED', sources: [] }

/** An answer for something that is not a React component. Without its id the question is asked, if nobody has yet. */
export function watchAnswer(client: QueryClient, question: string, answer?: string) {
  const asked = askedQuery(question)
  const idNow = () => answer ?? client.getQueryData(asked.queryKey)?.answer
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
      const stop = answer
        ? () => {}
        : new QueryObserver(client, asked).subscribe(() => {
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

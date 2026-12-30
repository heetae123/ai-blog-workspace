// The RAGs that somebody has made in the lab, and which one answers (B02 10). The server decides which RAG a question is
// answered with; nothing here goes along with a question.
import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ApiError, apiFetch } from '../../shared/api/client'
import { errorMessage } from '../../shared/api/messages'
import type { components } from '../../shared/api/schema'
import { askKeys, readyQuery } from '../../shared/ask'
import { isGone } from './api'
import { ASK } from './text'

export type AskRags = components['schemas']['AskRags']
export type AskRag = components['schemas']['AskRag']
export type RagProfile = components['schemas']['RagProfile']
export type Recipe = components['schemas']['LabRecipe']
type Setting = components['schemas']['AskSettingWrite']

export const BASIC_NAME = '기본 RAG'
/** Letters of a name; the server accepts no more. */
export const MAX_NAME = 30
/** What stands for the basic RAG in an address: it has no id. */
export const BASIC = 'basic'

const KEY = ['a13', 'rags'] as const
export const ragsQuery = queryOptions({
  queryKey: KEY,
  queryFn: async ({ signal }) => (await apiFetch<AskRags>('/ask/rags', { signal })).data,
  staleTime: 30_000,
  networkMode: 'always', // the workspace is on this computer
  refetchOnWindowFocus: 'always', // it may have been changed in another window, a moment ago
})

/** One RAG as it is shown: the basic one, or one of the caller's. */
export interface Shown {
  id: string | null
  name: string
  recipe: Recipe
  isApproved: boolean
}
const shown = ({ id, name, recipe, approved_at }: RagProfile): Shown => ({ id, name, recipe, isApproved: approved_at !== null })

/** The basic one first, then the caller's. */
export const allOf = (rags: AskRags): Shown[] => [{ id: null, name: BASIC_NAME, recipe: rags.basic, isApproved: true }, ...rags.items.map(shown)]
/** The one that is chosen, also while the answers from the posts are switched off. */
export const chosenOf = (rags: AskRags): Shown => allOf(rags).find((r) => r.id === rags.chosen) ?? allOf(rags)[0]

/** What a RAG does, in one line. */
export function lineOf({ cut, meaning, pick, answer }: Recipe): string {
  const how = meaning.share === 0 ? '같은 낱말이 있는 글을 찾아요' : meaning.share === 100 ? '뜻이 가까운 글을 찾아요' : '같은 낱말도 보고, 뜻도 봐요'
  const more = [
    cut.longest < 400 && '글을 짧게 잘라요',
    cut.longest > 400 && '글을 길게 잘라요',
    pick.pieces < 5 && '조금만 읽어요',
    pick.pieces > 5 && '넉넉히 읽어요',
    answer.freedom > 0 && '자유롭게 답해요',
  ].filter((line) => line !== false)
  return [how, ...more.slice(0, 2)].join('. ')
}

/** A name to begin with, by what is special about it. */
export function nameFor({ cut, meaning, pick, answer }: Recipe, taken: readonly string[]): string {
  const name =
    meaning.share === 100
      ? '뜻만 보는 RAG'
      : meaning.share > 0
        ? '뜻도 보는 RAG'
        : cut.longest < 400
          ? '짧게 자르는 RAG'
          : cut.longest > 400
            ? '길게 자르는 RAG'
            : pick.pieces > 5
              ? '넉넉히 읽는 RAG'
              : pick.pieces < 5
                ? '조금만 읽는 RAG'
                : answer.freedom > 0
                  ? '자유롭게 답하는 RAG'
                  : '내가 고친 RAG'
  if (!taken.includes(name)) return name
  let n = 2
  while (taken.includes(`${name} ${n}`)) n += 1
  return `${name} ${n}`
}

/** What is wrong with the name that was sent: it is empty, or another RAG has it. */
export function nameProblem(error: unknown): string | undefined {
  const fields = error instanceof ApiError ? (error.details?.fields as { name?: unknown } | undefined) : undefined
  const [first] = Array.isArray(fields?.name) ? fields.name : []
  return typeof first === 'string' ? first : undefined
}

/** Another RAG has another search: it is made ready while somebody still thinks of a question. */
function settle(client: QueryClient, rags: AskRags): void {
  client.setQueryData(KEY, rags)
  void client.invalidateQueries({ queryKey: askKeys.ready, refetchType: 'none' })
  void client.query(readyQuery).catch(() => undefined)
}

function useChange<T>(send: (what: T) => Promise<AskRags>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: send,
    networkMode: 'always',
    onSuccess: (rags) => settle(client, rags),
    onError: (error) => {
      if (isGone(error)) void client.invalidateQueries({ queryKey: KEY }) // deleted in another window
    },
  })
}
export const useMakeRag = () => useChange(async (body: components['schemas']['RagWrite']) => (await apiFetch<AskRags>('/ask/rags', { method: 'POST', body })).data)
export const useEditRag = () => useChange(async ({ id, ...body }: components['schemas']['RagPatch'] & { id: string }) => (await apiFetch<AskRags>(`/ask/rags/${id}`, { method: 'PATCH', body })).data)

export function useDeleteRag() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/ask/rags/${id}`, { method: 'DELETE' }).catch((error: unknown) => {
        if (!isGone(error)) throw error // deleted in another window
      }),
    networkMode: 'always',
    onSuccess: (_, id) => {
      const rags = client.getQueryData<AskRags>(KEY)
      if (rags) settle(client, { ...rags, chosen: rags.chosen === id ? null : rags.chosen, items: rags.items.filter((r) => r.id !== id) })
    },
  })
}

const SETTING = ['a13', 'setting'] as const
/**
 * The page shows a change before the server has it. A question that is sent meanwhile would be answered in the old way: it
 * waits. When the change could not be kept, the question is not sent at all. Somebody may just have switched off that the
 * posts are read.
 */
export async function settingIsKept(client: QueryClient): Promise<void> {
  const cache = client.getMutationCache()
  const last = () => cache.findAll({ mutationKey: SETTING }).at(-1)?.state
  if (last()?.status !== 'pending') return // the page says already what became of it
  await new Promise<void>((go) => {
    const stop = cache.subscribe(() => {
      if (last()?.status === 'pending') return
      stop()
      go()
    })
  })
  const end = last()
  if (end?.status === 'error') throw new ApiError({ status: 0, code: 'A13_NOT_SENT', message: ASK.notSent(errorMessage(end.error)) })
}

/** An answer says how it was asked. When the page thought otherwise, it was changed in another window. */
export function noticeRag(client: QueryClient, used: AskRag | null): void {
  const known = client.getQueryData<AskRags>(KEY)
  if (!known || (used ? known.with_posts && known.chosen === used.id : !known.with_posts)) return
  client.setQueryData<AskRags>(KEY, { ...known, with_posts: used !== null, chosen: used ? used.id : known.chosen })
  void client.invalidateQueries({ queryKey: KEY })
}

/** On, off, and which one. The page shows it at once, and takes it back when it could not be kept. */
export function useSetting() {
  const client = useQueryClient()
  return useMutation({
    mutationKey: SETTING,
    mutationFn: async (body: Setting) => (await apiFetch<AskRags>('/ask/setting', { method: 'PUT', body })).data,
    networkMode: 'always',
    onMutate: async (setting) => {
      await client.cancelQueries({ queryKey: KEY })
      const before = client.getQueryData<AskRags>(KEY)
      if (before) client.setQueryData<AskRags>(KEY, { ...before, ...setting })
      return { before }
    },
    onError: (_, __, kept) => {
      if (kept?.before) client.setQueryData(KEY, kept.before)
      void client.invalidateQueries({ queryKey: KEY }) // somebody may have deleted it in another window
    },
    onSuccess: (rags) => settle(client, rags),
  })
}

import { ApiError, apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'
import { ASK_TIMEOUT_MS } from '../../shared/ask'

export type AskAnswer = components['schemas']['AskAnswer']
export type AskReady = components['schemas']['AskReady']
export type AskSource = components['schemas']['AskSource']
export type AskTurn = components['schemas']['AskTurn']
export type AskConversation = components['schemas']['AskConversation']
export type AskConversationPage = components['schemas']['AskConversationPage']
export type AskConversationDetail = components['schemas']['AskConversationDetail']
type AskWrite = components['schemas']['AskWrite']

export const isGone = (error: unknown) => error instanceof ApiError && error.status === 404

/** Goes on with a conversation. `insteadOf`: an answer of it that nobody waits for any more, or that is to be written anew. */
export interface Within {
  talk: string
  insteadOf?: string
}

export async function postQuestion(question: string, within?: Within): Promise<AskAnswer> {
  const body: AskWrite = { question, ...(within && { conversation_id: within.talk }), ...(within?.insteadOf && { instead_of: within.insteadOf }) }
  return (await apiFetch<AskAnswer>('/ask', { method: 'POST', body, timeoutMs: ASK_TIMEOUT_MS })).data
}

export async function getAnswer(id: string, signal?: AbortSignal): Promise<AskAnswer> {
  return (await apiFetch<AskAnswer>(`/ask/answers/${id}`, { signal })).data
}

export async function listTalks(cursor: string | undefined, signal?: AbortSignal): Promise<AskConversationPage> {
  return (await apiFetch<AskConversationPage>(`/ask/conversations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { signal })).data
}

/** The last questions of a conversation, or the last ones before the question `before`. */
export async function getTalk(id: string, before: string | undefined, signal?: AbortSignal): Promise<AskConversationDetail> {
  return (await apiFetch<AskConversationDetail>(`/ask/conversations/${id}${before ? `?before=${before}` : ''}`, { signal })).data
}

export async function deleteTalk(id: string): Promise<void> {
  await apiFetch<void>(`/ask/conversations/${id}`, { method: 'DELETE' })
}

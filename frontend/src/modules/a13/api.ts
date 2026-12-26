import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'
import { ASK_TIMEOUT_MS } from '../../shared/ask'

export type AskAnswer = components['schemas']['AskAnswer']
export type AskReady = components['schemas']['AskReady']
export type AskScene = components['schemas']['AskScene']
export type AskSource = components['schemas']['AskSource']
type AskWrite = components['schemas']['AskWrite']

/** `insteadOf`: an answer that nobody waits for any more. */
export async function postQuestion(question: string, insteadOf?: string): Promise<AskAnswer> {
  const body: AskWrite = { question, ...(insteadOf ? { instead_of: insteadOf } : {}) }
  return (await apiFetch<AskAnswer>('/ask', { method: 'POST', body, timeoutMs: ASK_TIMEOUT_MS })).data
}

export async function getAnswer(id: string, signal?: AbortSignal): Promise<AskAnswer> {
  return (await apiFetch<AskAnswer>(`/ask/answers/${id}`, { signal })).data
}

/** What the 3D scene of the search shows. Without a question: only what happens before one is asked. */
export async function postScene(question: string | null): Promise<AskScene> {
  return (await apiFetch<AskScene>('/ask/scene', { method: 'POST', body: question ? { question } : {}, timeoutMs: ASK_TIMEOUT_MS })).data
}

export async function getFixedScene(name: 'learning' | 'settings'): Promise<unknown> {
  return (await apiFetch<unknown>(`/ask/scenes/${name}`, { timeoutMs: ASK_TIMEOUT_MS })).data
}

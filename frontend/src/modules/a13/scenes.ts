import { tidyQuestion } from '../../shared/ask'

/** The 3D scenes: what happens between a question and its answer, how a network learns, what other settings do. */
export const SCENES = ['search', 'learn', 'settings'] as const
export type SceneName = (typeof SCENES)[number]

export const isScene = (name: string | undefined): name is SceneName => (SCENES as readonly string[]).includes(name ?? '')

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** An id out of the address of a page. It becomes part of the address of a request, so nothing else is let through. */
export const idFrom = (text: string | null): string | undefined => (text !== null && UUID.test(text) ? text : undefined)

/** A conversation that is kept. */
export const talkPath = (id: string) => `/ask?c=${id}`

/** The question goes along, so that every scene leads back to its answer; and the answer, if there is one already. */
export function scenePath(scene: SceneName, question: string, answer?: string): string {
  const q = tidyQuestion(question)
  return `/ask/how/${scene}${q ? `?q=${encodeURIComponent(q)}${answer ? `&a=${answer}` : ''}` : ''}`
}

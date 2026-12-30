import { tidyQuestion } from '../../shared/ask'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** An id out of the address of a page. It becomes part of the address of a request, so nothing else is let through. */
export const idFrom = (text: string | null): string | undefined => (text !== null && UUID.test(text) ? text : undefined)

/** A conversation that is kept. */
export const talkPath = (id: string) => `/ask?c=${id}`

/** How an answer is found, step by step (B02): for this question, and with the answer if there is one already. */
export function howPath(question = '', answer?: string): string {
  const q = tidyQuestion(question)
  return `/lab/how/1${q ? `?q=${encodeURIComponent(q)}${answer ? `&a=${answer}` : ''}` : ''}`
}

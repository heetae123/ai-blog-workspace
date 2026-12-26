import { tidyQuestion } from '../../shared/ask'

/** The 3D scenes: what happens between a question and its answer, how a network learns, what other settings do. */
export const SCENES = ['search', 'learn', 'settings'] as const
export type SceneName = (typeof SCENES)[number]

export const isScene = (name: string | undefined): name is SceneName => (SCENES as readonly string[]).includes(name ?? '')

/** The question goes along, so that every scene leads back to its answer. */
export function scenePath(scene: SceneName, question: string): string {
  const q = tidyQuestion(question)
  return `/ask/how/${scene}${q ? `?q=${encodeURIComponent(q)}` : ''}`
}

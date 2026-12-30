// The RAGs and the setting as the server keeps them, for tests: with its rules (one name once, approved ones only).
import { errorBody, type Handler } from '../../test/harness'
import { START, type Recipe } from './lab/tune/recipe'
import type { AskRag, AskRags, RagProfile } from './rags'

export const BASIC_RAG: AskRag = { id: null, name: '기본 RAG', recipe: START }
export const profile = (n: number, name: string, recipe: Recipe = { ...START, meaning: { share: 40, numbers: 24 } }, isApproved = true): RagProfile => ({
  id: `7a1b0c2d-1111-4111-8111-0000000005${String(n).padStart(2, '0')}`,
  name,
  recipe,
  created_at: '2026-12-30T01:00:00Z',
  approved_at: isApproved ? '2026-12-30T01:00:00Z' : null,
})
export const ragsWith = (items: RagProfile[] = [], more: Partial<AskRags> = {}): AskRags => ({ with_posts: true, chosen: null, items, basic: START, most: 10, ...more })

const invalid = (message: string) => ({ status: 422, body: errorBody('VALIDATION_FAILED', '입력값을 확인해 주세요.', { details: { fields: { name: [message] } } }) })
const missing = { status: 404, body: errorBody('NOT_FOUND', '찾을 수 없습니다.') }

export function ragApi(start: AskRags = ragsWith()): Record<string, Handler> {
  let rags = start
  const taken = (name: string, but?: string) => name === '기본 RAG' || rags.items.some((r) => r.name === name && r.id !== but)
  const one: Record<string, Handler> = {}
  const register = (id: string) => {
    one[`PATCH /ask/rags/${id}`] = ({ body }) => {
      const { name, turn_on } = body as { name?: string; turn_on?: true }
      if (!rags.items.some((r) => r.id === id)) return missing
      if (name && taken(name, id)) return invalid('이미 있는 이름입니다.')
      rags = { ...rags, items: rags.items.map((r) => (r.id === id ? { ...r, name: name ?? r.name, approved_at: turn_on ? (r.approved_at ?? '2026-12-30T02:00:00Z') : r.approved_at } : r)), ...(turn_on && { with_posts: true, chosen: id }) }
      return { body: rags }
    }
    one[`DELETE /ask/rags/${id}`] = () => {
      rags = { ...rags, chosen: rags.chosen === id ? null : rags.chosen, items: rags.items.filter((r) => r.id !== id) }
      return { status: 204 }
    }
  }
  const NEW = 50 // the numbers of the RAGs that a test makes
  start.items.forEach((r) => register(r.id))
  for (let n = NEW; n < NEW + 3; n += 1) register(profile(n, '').id)
  return {
    ...one,
    'GET /ask/rags': () => ({ body: rags }),
    'POST /ask/rags': ({ body }) => {
      const { name, recipe, turn_on } = body as { name: string; recipe: Recipe; turn_on: boolean }
      if (rags.items.length >= rags.most) return { status: 409, body: errorBody('A13_RAG_LIMIT', 'RAG는 10개까지 만들 수 있습니다.', { details: { limit: 10 } }) }
      if (taken(name)) return invalid('이미 있는 이름입니다.')
      const made = profile(NEW + rags.items.filter((r) => Number(r.id.slice(-2)) >= NEW).length, name, recipe, turn_on)
      rags = { ...rags, items: [made, ...rags.items], ...(turn_on && { with_posts: true, chosen: made.id }) }
      return { status: 201, body: rags }
    },
    'PUT /ask/setting': ({ body }) => {
      const { with_posts, chosen } = body as { with_posts: boolean; chosen: string | null }
      const wanted = rags.items.find((r) => r.id === chosen)
      if (chosen !== null && !wanted) return missing
      if (wanted && wanted.approved_at === null) return { status: 409, body: errorBody('A13_RAG_NOT_APPROVED', '아직 승인하지 않은 RAG입니다.') }
      rags = { ...rags, with_posts, chosen }
      return { body: rags }
    },
  }
}

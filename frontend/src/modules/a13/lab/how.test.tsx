// "질문 하나가 답이 되기까지" (/lab/how), and the addresses of the 3D scenes that it has taken the place of (B02, B-17).
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { errorBody, installFakeApi, renderApp } from '../../../test/harness'
import type { AskAnswer } from '../api'
import { BASIC_RAG } from '../fakeRags'
import { reloadSeen } from './seen'
import { labApi, OFF } from './tune/fake'
import { reloadRecipe } from './tune/recipe'

const ID = '7a1b0c2d-1111-4111-8111-000000000001'
const TALK = '7a1b0c2d-1111-4111-8111-0000000000c1'
const Q = '콩이 목욕은 언제 해?'
const how = (n: number, more = '') => `/lab/how/${n}?q=${encodeURIComponent(Q)}${more}`
const answer: AskAnswer = {
  id: ID,
  conversation_id: TALK,
  understood_as: null,
  question: Q,
  state: 'DONE',
  result: 'ANSWERED',
  text: '2주에 한 번 시킵니다.[1]',
  trouble: null,
  missing_words: [],
  unsupported_numbers: [],
  other_words: false,
  model: 'gemma4:e4b-it-qat',
  seconds: 3.2,
  sources: [],
  rag: BASIC_RAG,
  looked_at: { posts: 22, pieces: 60 },
}
const title = (name: string) => screen.findByRole('heading', { level: 1, name }, { timeout: 10_000 })
const big = () => document.querySelector('[data-lab-next]') as HTMLElement
let api = installFakeApi({})
const open = (path: string) => {
  const { router } = renderApp({ path })
  return () => decodeURIComponent(router.state.location.pathname + router.state.location.search).replaceAll('+', ' ')
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  reloadRecipe()
  reloadSeen()
  api = installFakeApi(labApi({ [`GET /ask/answers/${ID}`]: { body: answer } }))
})

describe('how an answer is found', () => {
  it('goes from the text to the answer that there is, and asks the AI nothing', async () => {
    const at = open(how(1, `&a=${ID}`))
    for (const [i, name] of ['글을 작은 조각으로 잘라 둬요', '질문과 같은 낱말이 있는지 견줘요', '점수가 높은 조각만 골라요', '고른 조각과 질문을 AI에게 건네요', 'AI가 읽고 새 문장으로 답해요'].entries()) {
      await title(name)
      expect(at()).toBe(`/lab/how/${i + 1}?q=${Q}&a=${ID}`)
      if (i < 4) await userEvent.click(big())
    }
    // The number of the post belongs to the talk, where the post is.
    expect(await screen.findByText('2주에 한 번 시킵니다.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '‹ 답으로 돌아가기' })).toHaveAttribute('href', `/ask?c=${TALK}`)
    expect(api.count('POST /ask')).toBe(0)
    const tries = api.calls.filter((c) => c.path === '/ask/lab/try')
    expect(tries.map((c) => (c.body as { question: string }).question)).toEqual(tries.map(() => Q))
    await userEvent.click(big())
    await waitFor(() => expect(at()).toBe('/lab/tune'))
  }, 30_000)

  it('tells of the question in the address, also when the last conversation is known only later', async () => {
    const other = { id: TALK, title: '떡볶이는 몇 분 끓여?', created_at: '2026-12-01T00:00:00Z', last_asked_at: '2026-12-01T00:00:00Z' }
    let arrive = () => {}
    api.set('GET /ask/conversations', async () => {
      await new Promise<void>((go) => (arrive = go))
      return { body: { items: [other], next_cursor: null } }
    })
    open(how(2))
    expect(await screen.findByText(`“${Q}”`, {}, { timeout: 10_000 })).toBeInTheDocument()
    await act(async () => arrive())
    await new Promise((go) => setTimeout(go, 50))
    expect(screen.getByText(`“${Q}”`)).toBeInTheDocument()
    expect(api.calls.filter((c) => c.path === '/ask/lab/try')).toHaveLength(1)
  })

  it('shows the nearest sentence when there is no answer, and the way to get one', async () => {
    open(how(5))
    await title('AI가 읽고 새 문장으로 답해요')
    expect(await screen.findByText('목욕은 2주에 한 번 시킨다.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '‹ 내 글에 물어보기' })).toHaveAttribute('href', `/ask?q=${encodeURIComponent(Q)}`)
  })

  it.each([
    [{ result: 'NOT_IN_POSTS', text: '' }, 'AI가 읽었지만 글에 답이 없었어요', '모르는 것을 지어내지 않고, 없으면 없다고 말하게 했어요.'],
    [{ result: 'NOT_IN_POSTS', text: '', trouble: 'AI_OFF' }, 'AI를 쓸 수 없었고, 옮길 문장도 없었어요', /^AI가 꺼져 있거나/],
    [{ result: 'QUOTED', text: '목욕은 2주에 한 번 시킨다.', trouble: 'AI_OFF' }, 'AI를 쓸 수 없어서 글의 문장을 옮겼어요', /^AI가 꺼져 있거나/],
    [{ other_words: true }, 'AI가 읽고 새 문장으로 답해요', /다른 조각도 읽었어요/],
  ] as [Partial<AskAnswer>, string, string | RegExp][])('says what kind of an answer it was: %o', async (kind, name, note) => {
    api.set(`GET /ask/answers/${ID}`, { body: { ...answer, ...kind } })
    open(how(5, `&a=${ID}`))
    await title(name)
    expect(await screen.findByText(note)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /AI에게 진짜로 물어보기/ })).toBeNull()
  })

  it('does not show the answer below another question that is typed here', async () => {
    open(how(2, `&a=${ID}`))
    await userEvent.click(await screen.findByRole('button', { name: '다른 질문으로' }, { timeout: 10_000 }))
    await userEvent.type(screen.getByRole('textbox', { name: '다른 질문' }), '간식은?{Enter}')
    await screen.findByText('“간식은?”')
    await userEvent.click(within(screen.getByRole('navigation', { name: '질문 하나가 답이 되기까지' })).getByRole('link', { name: /답하기/ }))
    await title('AI가 읽고 새 문장으로 답해요')
    expect(screen.queryByText(/2주에 한 번 시킵니다/)).toBeNull()
    expect(screen.getByText('“간식은?”')).toBeInTheDocument()
  })

  it('goes on without an answer that is gone, and says when the search is off', async () => {
    api.set(`GET /ask/answers/${ID}`, { status: 404, body: errorBody('A13_ANSWER_GONE', '이 답은 더 이상 없습니다.') })
    api.set('POST /ask/lab/try', OFF)
    open(how(5, `&a=${ID}`))
    await title('AI가 읽고 새 문장으로 답해요')
    expect(await screen.findByText(/지금은 실험할 수 없어요/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
  })
})

describe('the addresses of the 3D scenes', () => {
  it.each([
    [`/ask/how/search?q=${encodeURIComponent(Q)}&a=${ID}`, `/lab/how/1?q=${Q}&a=${ID}`],
    [`/ask/how/search?q=${encodeURIComponent(Q)}&a=../../auth/me`, `/lab/how/1?q=${Q}`],
    ['/ask/how/search', '/lab/how/1'],
    ['/ask/how/anything', '/lab/how/1'],
    ['/ask/how/settings', '/lab/tune'],
    ['/ask/how/learn', '/lab/learn/network/1'],
  ])('%s leads to %s', async (old, now) => {
    const at = open(old)
    await waitFor(() => expect(at()).toBe(now), { timeout: 10_000 })
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
  })
})

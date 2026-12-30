// On, off, and which RAG answers, on the page of the questions (B02 10.5, 10.6).
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp, type Handler } from '../../test/harness'
import type { AskAnswer, AskConversationDetail, AskTurn } from './api'
import { BASIC_RAG, profile, ragApi, ragsWith } from './fakeRags'
import { START } from './lab/tune/recipe'
import { examFor } from './lab/tune/fake'
import { forgetMarks } from './lab/tune/data'
import { lineOf, nameFor, type AskRag, type AskRags, type Recipe } from './rags'
import { ASK } from './text'

const TALK = '7a1b0c2d-1111-4111-8111-0000000000c1'
const id = (n: number) => `7a1b0c2d-1111-4111-8111-00000000000${n}`
const MEANING = profile(1, '뜻도 보는 RAG')
const DRAFT = profile(2, '아직 승인하지 않은 것', START, false)
const rag = (p = MEANING): AskRag => ({ id: p.id, name: p.name, recipe: p.recipe })

const answer = (n: number, more: Partial<AskAnswer> = {}): AskAnswer => ({
  id: id(n), conversation_id: TALK, question: `질문 ${n}`, understood_as: null, state: 'DONE', result: 'ANSWERED', text: `답 ${n}입니다.`, trouble: null, missing_words: [], unsupported_numbers: [], other_words: false, model: 'gemma4:e4b-it-qat', seconds: 2,
  sources: [{ n: 1, cited: true, post_id: id(9), title: '강아지 돌보기', section: '', text: '목욕은 2주에 한 번 합니다.', headings: [] }],
  rag: BASIC_RAG, looked_at: { posts: 9, pieces: 24 }, ...more,
})
const without = (n: number, more: Partial<AskAnswer> = {}) => answer(n, { result: 'WITHOUT_POSTS', sources: [], rag: null, looked_at: null, ...more })
const turn = (made: AskAnswer): AskTurn => ({ id: made.id, question: made.question, asked_at: '2026-12-28T01:00:00Z', answer: made, forgotten: false, rag: made.rag })
const talk = (...answers: AskAnswer[]): AskConversationDetail => ({ id: TALK, title: '질문 1', updated_at: '2026-12-28T01:00:00Z', turns: answers.map(turn), has_earlier: false })

const clients: QueryClient[] = []
function open(path: string, rags: AskRags, extra: Record<string, Handler> = {}) {
  const api = installFakeApi(
    loggedInApi({
      'POST /ask/ready': { body: { posts: 9, ai: 'READY', model: 'gemma4:e4b-it-qat' } },
      'GET /ask/conversations': { body: { items: [], next_cursor: null } },
      'POST /ask/lab/exam': ({ body }) => ({ body: examFor((body as { recipes: Recipe[] }).recipes) }),
      ...ragApi(rags),
      ...extra,
    }),
  )
  const app = renderApp({ path })
  clients.push(app.queryClient)
  return { ...app, api }
}
const theSwitch = () => screen.findByRole('switch', { name: ASK.withPosts })
const inOrder = (first: Element, second: Element) => expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

afterEach(() => {
  clients.splice(0).forEach((client) => client.clear())
  forgetMarks()
  vi.unstubAllGlobals()
})

describe('on and off', () => {
  it('TS-46 off: says that the posts are not read, and offers nothing that needs them', async () => {
    const { api } = open('/ask', ragsWith())
    await screen.findByText(ASK.lead(9))
    await userEvent.click(await theSwitch())
    expect(await screen.findByText(ASK.leadOff)).toBeInTheDocument()
    expect(await theSwitch()).not.toBeChecked()
    expect(screen.getByRole('textbox', { name: ASK.boxOff })).toHaveAttribute('placeholder', ASK.placeholderOff)
    expect(screen.queryByText(ASK.stepsTitle)).toBeNull()
    expect(screen.queryByRole('button', { name: /다른 RAG 고르기/ })).toBeNull()
    expect(api.calls.filter((c) => c.path === '/ask/setting').map((c) => c.body)).toEqual([{ with_posts: false, chosen: null }])
    // Off and on again, the RAG is the one of before.
    await userEvent.click(await theSwitch())
    expect(await screen.findByText(ASK.lead(9))).toBeInTheDocument()
  })

  it('TS-46 without a post it can be asked all the same when it is off', async () => {
    open('/ask', ragsWith([], { with_posts: false }), { 'POST /ask/ready': { body: { posts: 0, ai: 'READY', model: 'm' } } })
    expect(await screen.findByRole('textbox', { name: ASK.boxOff })).toBeInTheDocument()
    expect(screen.queryByText(ASK.noPostsTitle)).toBeNull()
    await userEvent.click(await theSwitch())
    expect(await screen.findByText(ASK.noPostsTitle)).toBeInTheDocument()
  })

  it('TS-50 what could not be kept goes back, and says why', async () => {
    const { api } = open('/ask', ragsWith([MEANING], { chosen: MEANING.id }), { 'PUT /ask/setting': { status: 500, body: errorBody('INTERNAL_ERROR', 'x') } })
    await userEvent.click(await theSwitch())
    expect(await screen.findByRole('alert')).toHaveTextContent('바꾸지 못해서 원래대로 두었습니다.')
    await waitFor(async () => expect(await theSwitch()).toBeChecked())
    expect(screen.getByRole('button', { name: ASK.changeRag(MEANING.name) })).toBeInTheDocument()
    expect(api.count('PUT /ask/setting')).toBe(1)
  })

  it('a question waits until the server has the change: otherwise it would be answered in the old way', async () => {
    let keep = () => {}
    const made = answer(1)
    const { api } = open(`/ask?c=${TALK}`, ragsWith([], { with_posts: false }), {
      [`GET /ask/conversations/${TALK}`]: { body: talk(without(2)) },
      'POST /ask': { status: 202, body: made },
      'PUT /ask/setting': async () => {
        await new Promise<void>((go) => (keep = go))
        return { body: ragsWith() }
      },
    })
    await screen.findByText('답 2입니다.')
    await userEvent.click(await theSwitch())
    await userEvent.type(screen.getByRole('textbox', { name: ASK.box }), '목욕은?{Enter}')
    await new Promise((go) => setTimeout(go, 60))
    expect(api.count('POST /ask')).toBe(0)
    keep()
    await waitFor(() => expect(api.count('POST /ask')).toBe(1))
    // Which RAG it is answered with is never sent along (TS-44).
    expect(api.calls.find((c) => c.method === 'POST' && c.path === '/ask')!.body).toEqual({ question: '목욕은?', conversation_id: TALK })
  })

  it('a question is not sent when the switch could not be moved: it would be answered from the posts all the same', async () => {
    let fail = () => {}
    const { api } = open('/ask', ragsWith(), {
      'POST /ask': { status: 202, body: answer(1) },
      [`GET /ask/conversations/${TALK}`]: { body: talk(answer(1)) },
      'PUT /ask/setting': async () => {
        await new Promise<void>((go) => (fail = go))
        return { status: 500, body: errorBody('INTERNAL_ERROR', 'x') }
      },
    })
    await screen.findByText(ASK.lead(9))
    await userEvent.click(await theSwitch())
    await userEvent.type(await screen.findByRole('textbox', { name: ASK.boxOff }), '하늘은 왜 파래?{Enter}')
    fail()
    expect(await screen.findByText(/방금 누른 것을 바꾸지 못해서, 질문을 보내지 않았습니다/)).toBeInTheDocument()
    expect(await theSwitch()).toBeChecked()
    expect(api.count('POST /ask')).toBe(0)
    // Whoever wants it all the same asks once more, with the switch as it is shown.
    await userEvent.click(screen.getByRole('button', { name: ASK.again }))
    expect(await screen.findByText('답 1입니다.')).toBeInTheDocument()
    expect(api.count('POST /ask')).toBe(1)
  })

  it('what was changed in another window is seen when somebody comes back, and with the next answer', async () => {
    const { api } = open(`/ask?c=${TALK}`, ragsWith(), { [`GET /ask/conversations/${TALK}`]: { body: talk(answer(1)) } })
    await screen.findByText('답 1입니다.')
    expect(await theSwitch()).toBeChecked()
    const looks = api.count('GET /ask/rags')
    api.set('GET /ask/rags', { body: ragsWith([], { with_posts: false }) })
    // This one has not been left: the answer is what tells it.
    const made = without(2, { text: '원래 아는 답입니다.' })
    api.set('POST /ask', { status: 202, body: made })
    api.set(`GET /ask/conversations/${TALK}`, { body: talk(answer(1), made) })
    await userEvent.type(screen.getByRole('textbox', { name: ASK.box }), '하늘은?{Enter}')
    expect(await screen.findByText('원래 아는 답입니다.')).toBeInTheDocument()
    await waitFor(async () => expect(await theSwitch()).not.toBeChecked())
    expect(screen.queryByText(ASK.turnedOn('기본 RAG'))).toBeNull()
    expect(screen.getAllByText(ASK.turnedOff)).toHaveLength(1)
    // Coming back to the window: also when it was looked at a moment ago.
    await waitFor(() => expect(api.count('GET /ask/rags')).toBe(looks + 1))
    api.set('GET /ask/rags', { body: ragsWith() })
    window.dispatchEvent(new Event('visibilitychange'))
    await waitFor(async () => expect(await theSwitch()).toBeChecked())
  })

  it('tells when it is not known how answers come about', async () => {
    const { api } = open('/ask', ragsWith(), { 'GET /ask/rags': { status: 500, body: errorBody('INTERNAL_ERROR', 'x') } })
    expect(await screen.findByText(ASK.ragsFailed, { exact: false })).toBeInTheDocument()
    api.set('GET /ask/rags', { body: ragsWith() })
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await theSwitch()).toBeChecked()
  })
})

describe('which RAG', () => {
  it('offers what was approved, by the keyboard, and answers with what is chosen', async () => {
    const { api } = open('/ask', ragsWith([MEANING, DRAFT]))
    const opener = await screen.findByRole('button', { name: ASK.changeRag('기본 RAG') })
    opener.focus()
    await userEvent.keyboard('{Enter}')
    const window = await screen.findByRole('dialog', { name: ASK.pickTitle })
    expect(within(window).getAllByRole('radio')).toHaveLength(2)
    expect(within(window).queryByText(DRAFT.name)).toBeNull()
    expect(within(window).getByRole('link', { name: ASK.notApproved(1) })).toHaveAttribute('href', '/lab')
    expect(await within(window).findAllByText(ASK.marks(90, 80))).toHaveLength(2)
    // The one in use is where the keyboard begins. Tab does not leave the window at either end.
    const [basic, meaning] = within(window).getAllByRole('radio')
    expect(basic).toHaveFocus()
    await userEvent.click(meaning)
    await userEvent.tab({ shift: true })
    expect(within(window).getByRole('button', { name: ASK.pickYes })).toHaveFocus()
    await userEvent.tab()
    expect(meaning).toHaveFocus()
    await userEvent.click(within(window).getByRole('button', { name: ASK.pickYes }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.calls.filter((c) => c.path === '/ask/setting').map((c) => c.body)).toEqual([{ with_posts: true, chosen: MEANING.id }])
    expect(screen.getByRole('button', { name: ASK.changeRag(MEANING.name) })).toHaveFocus()
  })

  it('changes nothing when it is closed, or when the same one is confirmed', async () => {
    const { api } = open('/ask', ragsWith([MEANING]))
    await userEvent.click(await screen.findByRole('button', { name: ASK.changeRag('기본 RAG') }))
    await userEvent.click(screen.getAllByRole('radio')[1])
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: ASK.changeRag('기본 RAG') }))
    expect(screen.getAllByRole('radio')[0]).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: ASK.pickYes }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.count('PUT /ask/setting')).toBe(0)
  })

  it('TS-45 the chosen one was deleted in another window: says so, and goes back to what there is', async () => {
    const { api } = open('/ask', ragsWith([MEANING]))
    await userEvent.click(await screen.findByRole('button', { name: ASK.changeRag('기본 RAG') }))
    api.set('GET /ask/rags', { body: ragsWith() })
    api.set('PUT /ask/setting', { status: 404, body: errorBody('NOT_FOUND', 'x') })
    await userEvent.click(screen.getAllByRole('radio')[1])
    await userEvent.click(screen.getByRole('button', { name: ASK.pickYes }))
    expect(await screen.findByRole('alert')).toHaveTextContent('바꾸지 못해서 원래대로 두었습니다.')
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(1))
  })
})

describe('what is said at the answers', () => {
  it('TS-41 TS-45 every answer names what it was asked with, and a line stands where that was changed', async () => {
    open(`/ask?c=${TALK}`, ragsWith([MEANING], { chosen: MEANING.id }), {
      [`GET /ask/conversations/${TALK}`]: { body: talk(answer(1), answer(2, { rag: rag() }), without(3), answer(4, { rag: { ...rag(), id: id(8), name: '지운 RAG' } })) },
    })
    const answers = await screen.findAllByRole('group', { name: ASK.answerTitle })
    expect(answers).toHaveLength(4)
    expect(answers[0]).toHaveTextContent(`${ASK.found}기본 RAG`)
    expect(answers[1]).toHaveTextContent(`${ASK.found}${MEANING.name}`)
    expect(answers[2]).toHaveTextContent(ASK.without + ASK.withoutText)
    expect(answers[3]).toHaveTextContent('지운 RAG')
    // The first of each: the same words stand once more at the end, for the setting of now.
    const lines = [ASK.changedTo(MEANING.name), ASK.turnedOff, ASK.turnedOn('지운 RAG')].map((text) => screen.getAllByText(text)[0])
    lines.forEach((line, i) => {
      inOrder(answers[i], line)
      inOrder(line, answers[i + 1])
    })
    // The setting has been changed since the last answer.
    await waitFor(() => expect(screen.getAllByText(ASK.changedTo(MEANING.name))).toHaveLength(2))
    const now = screen.getAllByText(ASK.changedTo(MEANING.name))[1]
    inOrder(answers[3], now)
    // Only what was found in the posts can be looked at; the short account stands at the last answer.
    expect(within(answers[2]).queryByRole('link', { name: ASK.how })).toBeNull()
    expect(screen.getAllByText(ASK.trailTitle)).toHaveLength(1)
    expect(answers[3]).toHaveTextContent('어떻게 찾았나:글 9개조각 24개점수 매기기1개 고르기답')
  })

  it('a new name alone draws no line', async () => {
    open(`/ask?c=${TALK}`, ragsWith([{ ...MEANING, name: '새 이름' }], { chosen: MEANING.id }), { [`GET /ask/conversations/${TALK}`]: { body: talk(answer(1, { rag: rag() }), answer(2, { rag: rag({ ...MEANING, name: '새 이름' }) })) } })
    expect(await screen.findAllByRole('group', { name: ASK.answerTitle })).toHaveLength(2)
    await theSwitch()
    expect(document.querySelector('.a13-changeover')).toBeNull()
  })

  it('without posts and without the AI there is nothing to quote: what helps is said', async () => {
    open(`/ask?c=${TALK}`, ragsWith([], { with_posts: false }), {
      'POST /ask/ready': { body: { posts: 9, ai: 'OFF', model: 'm' } },
      [`GET /ask/conversations/${TALK}`]: { body: talk(without(1, { text: '', trouble: 'AI_OFF' })) },
    })
    const [said] = await screen.findAllByRole('group', { name: ASK.answerTitle })
    expect(said).toHaveTextContent(ASK.withoutNothing)
    expect(said).toHaveTextContent(ASK.withoutTroubles.AI_OFF)
    expect(await within(said).findByText(ASK.aiOffNextOff)).toBeInTheDocument()
    expect(within(said).getByRole('button', { name: ASK.again })).toBeInTheDocument()
    expect(said).not.toHaveTextContent(ASK.aiOffNext)
  })
})

describe('names', () => {
  const like = (more: { [K in keyof Recipe]?: Partial<Recipe[K]> }) => Object.fromEntries(Object.entries(START).map(([k, v]) => [k, { ...v, ...more[k as keyof Recipe] }])) as Recipe
  it('are offered by what is special, and never twice', () => {
    expect(nameFor(like({ meaning: { share: 40 } }), [])).toBe('뜻도 보는 RAG')
    expect(nameFor(like({ meaning: { share: 40 } }), ['뜻도 보는 RAG', '뜻도 보는 RAG 2'])).toBe('뜻도 보는 RAG 3')
    expect(nameFor(like({ cut: { longest: 150 } }), [])).toBe('짧게 자르는 RAG')
    expect(nameFor(like({ words: { repeat: 2 } }), [])).toBe('내가 고친 RAG')
  })
  it('come with one line of what the RAG does', () => {
    expect(lineOf(START)).toBe('같은 낱말이 있는 글을 찾아요')
    expect(lineOf(like({ meaning: { share: 100 }, pick: { pieces: 8 } }))).toBe('뜻이 가까운 글을 찾아요. 넉넉히 읽어요')
  })
})

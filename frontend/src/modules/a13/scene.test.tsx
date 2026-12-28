// The 3D page with the scenes themselves (rag/aibw_rag/web/sim). jsdom has no 3D, so they show what a computer without
// it shows: the same steps, texts and numbers without the picture. The picture is tested in rag/tests/test_screen*.py.
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp as render, type Handler, type RenderOptions } from '../../test/harness'
import type { AskAnswer } from './api'
import { SCENE, UNASKED } from './fixtures'
import { ASK } from './text'

const ID = '7a1b0c2d-1111-4111-8111-000000000001'
const TALK = '7a1b0c2d-1111-4111-8111-0000000000c1'
const OTHER = '7a1b0c2d-1111-4111-8111-0000000000c2'
const { query: Q } = SCENE
const how = (scene: string, question = '', answer = '') => `/ask/how/${scene}${question && `?q=${encodeURIComponent(question)}`}${answer && `&a=${answer}`}`

const answer = (more: Partial<AskAnswer> = {}): AskAnswer => ({
  id: ID,
  conversation_id: TALK,
  understood_as: null,
  question: Q,
  state: 'DONE',
  result: 'ANSWERED',
  text: '도서관은 저녁 8시에 닫습니다.[1]',
  trouble: null,
  missing_words: [],
  unsupported_numbers: [],
  other_words: false,
  model: 'gemma4:e4b-it-qat',
  seconds: 3.2,
  sources: [{ n: 1, cited: true, post_id: ID, title: '마을 도서관 안내', section: '', text: '도서관은 아침 9시에 열고 저녁 8시에 닫습니다.', headings: [] }],
  ...more,
})

const api = (extra: Record<string, Handler> = {}) =>
  installFakeApi(
    loggedInApi({
      'POST /ask/scene': ({ body }) => {
        const { question } = body as { question?: string }
        return { body: question ? { ...SCENE, query: question } : UNASKED }
      },
      'POST /ask': { status: 202, body: answer() },
      'POST /ask/ready': { body: { posts: 2, ai: 'READY', model: 'x' } },
      ...extra,
    }),
  )

/** To the last step, where the answer is. */
async function toTheAnswer() {
  const steps = await screen.findAllByRole('button', { name: /^\d번 장면: / })
  await userEvent.click(steps[steps.length - 1])
}
const title = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name })
const theAnswer = () => document.querySelector('.sim-answer') as HTMLElement
const askIn3d = async (question: string) => {
  const input = screen.getByRole('textbox', { name: '질문' })
  await userEvent.clear(input)
  await userEvent.type(input, `${question}{Enter}`)
  expect(await title('질문을 낱말로 나눕니다')).toBeInTheDocument()
}
/** Until then a press on the last button counts as the rest of a double click. */
const pressLast = async (name: string) => {
  await new Promise((resolve) => setTimeout(resolve, 450))
  await userEvent.click(screen.getByRole('button', { name }))
}
const answersWith = ({ body }: { body: unknown }) => {
  const { question } = body as { question: string }
  return { status: 202, body: answer({ id: `7a1b0c2d-1111-4111-8111-0000000000${10 + question.length}`, question, conversation_id: question === Q ? TALK : OTHER, text: `${question} 그 답입니다.[1]` }) }
}
const address = (router: { state: { location: { pathname: string; search: string } } }) => decodeURIComponent(router.state.location.pathname + router.state.location.search)

/** Draws nothing, but takes everything: the sheets of the scenes are written on also when nobody sees them. */
const pen = new Proxy<Record<string, unknown>>(
  { measureText: (text: string) => ({ width: text.length * 10 }), createRadialGradient: () => ({ addColorStop: () => {} }) },
  { get: (known, name) => known[name as string] ?? (() => {}), set: () => true },
)

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => (kind === '2d' ? pen : null)) as never)
})
/** An answer is read to its end wherever somebody goes: after a test there is nobody left who waits for one. */
const clients: QueryClient[] = []
const renderApp = (options: RenderOptions) => {
  const app = render(options)
  clients.push(app.queryClient)
  return app
}

afterEach(() => {
  clients.splice(0).forEach((client) => client.clear())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('A13 the 3D page', () => {
  it('L-05 shows the search in the own posts and lets the answer of the AI grow at its end', async () => {
    const states = [answer({ state: 'WRITING', result: null, text: '도서관은 저녁', seconds: null }), answer()]
    const fake = api({
      'POST /ask': { status: 202, body: answer({ state: 'READING', result: null, text: '', seconds: null }) },
      [`GET /ask/answers/${ID}`]: () => ({ body: states.length > 1 ? states.shift() : states[0] }),
    })
    const { router } = renderApp({ path: how('search', Q) })
    expect(await title('글을 읽습니다')).toBeInTheDocument()
    expect(within(document.querySelector<HTMLElement>('.sim-names')!).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['마을 도서관 안내', '집안일 나누기'])
    await toTheAnswer()
    expect(await title(/AI가/)).toBeInTheDocument()
    await waitFor(() => expect(theAnswer()).toHaveTextContent('도서관은 저녁'))
    await waitFor(() => expect(theAnswer()).toHaveTextContent('도서관은 저녁 8시에 닫습니다. [1]'))
    expect(screen.getByRole('button', { name: /^1번: 마을 도서관 안내/ })).toBeInTheDocument()
    expect(fake.count('POST /ask')).toBe(1)

    // The last button and the bar above both lead back to the answer, which is still there.
    const back = screen.getAllByText(ASK.toAnswer)
    expect(back.map((one) => one.closest('a, button')?.tagName).sort()).toEqual(['A', 'BUTTON'])
    await userEvent.click(screen.getByRole('button', { name: ASK.toAnswer }))
    expect(await screen.findByRole('link', { name: ASK.how })).toBeInTheDocument()
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${TALK}`))
    expect(fake.count('POST /ask')).toBe(1)
    expect(document.querySelector('.sim')).toBeNull()
  })

  it('takes another question; the address follows, and both ways back lead to its answer', async () => {
    const fake = api({ 'POST /ask': answersWith })
    const { router } = renderApp({ path: how('search', Q) })
    await title('글을 읽습니다')
    // It goes on with the new question at the step where it is cut, and was looked for once.
    await askIn3d('책은 몇 권?')
    await waitFor(() =>
      expect(within(screen.getByRole('main')).getByRole('link', { name: ASK.toAnswer })).toHaveAttribute('href', `/ask?q=${encodeURIComponent('책은 몇 권?')}`),
    )
    // With its answer: loading the page once more does not ask once more.
    await waitFor(() => expect(address(router)).toMatch(/^\/ask\/how\/search\?q=책은 몇 권\?&a=[0-9a-f-]{36}$/))
    expect(screen.getByRole('textbox', { name: '질문' })).toHaveValue('책은 몇 권?')
    expect(fake.calls.filter((c) => c.path === '/ask/scene').map((c) => c.body)).toEqual([{ question: Q }, { question: '책은 몇 권?' }])
    await toTheAnswer()
    await waitFor(() => expect(theAnswer()).toHaveTextContent('책은 몇 권? 그 답입니다. [1]'))
    await pressLast(ASK.toAnswer)
    expect(await screen.findByRole('link', { name: ASK.how })).toBeInTheDocument()
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${OTHER}`))
    expect(fake.calls.filter((c) => c.path === '/ask').at(-1)?.body).toMatchObject({ question: '책은 몇 권?' })
  })

  it('loaded once more, it shows the answer that there is and asks nothing', async () => {
    const fake = api()
    const { router, unmount } = renderApp({ path: how('search', Q) })
    await title('글을 읽습니다')
    await waitFor(() => expect(address(router)).toContain(`&a=${ID}`))
    const there = address(router)
    unmount()
    for (const client of clients) client.clear()
    fake.set(`GET /ask/answers/${ID}`, { body: answer() })
    renderApp({ path: there })
    await title('글을 읽습니다')
    await toTheAnswer()
    await waitFor(() => expect(theAnswer()).toHaveTextContent('도서관은 저녁 8시에 닫습니다. [1]'))
    expect(fake.count('POST /ask')).toBe(1)
  })

  it('the same question asked there once more is answered from the posts as they are now', async () => {
    let n = 0
    const fake = api({ 'POST /ask': () => ({ status: 202, body: answer({ id: ID.replace(/1$/, String(++n)), text: `답 ${n}[1]` }) }) })
    const { router } = renderApp({ path: how('search', Q) })
    for (const n of [1, 2, 3]) {
      await title(n === 1 ? '글을 읽습니다' : '질문을 낱말로 나눕니다')
      await toTheAnswer()
      await waitFor(() => expect(theAnswer()).toHaveTextContent(`답 ${n} [1]`))
      if (n < 3) await askIn3d(Q)
    }
    expect(fake.count('POST /ask')).toBe(3)
    // And that is the one the way back leads to.
    await pressLast(ASK.toAnswer)
    expect((await screen.findAllByRole('link', { name: ASK.how })).length).toBeGreaterThan(0)
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${TALK}`))
    expect(screen.getAllByRole('group', { name: ASK.answerTitle }).at(-1)).toHaveTextContent('답 3')
    expect(fake.count('POST /ask')).toBe(3)
  })

  it('says that a question that was pasted there has been cut', async () => {
    api()
    renderApp({ path: how('search', Q) })
    await title('글을 읽습니다')
    const input = screen.getByRole('textbox', { name: '질문' })
    const note = () => within(input.closest('form') as HTMLElement).getByRole('status')
    expect(note()).toHaveTextContent('내 글로 보여 줍니다.')
    await userEvent.clear(input)
    await userEvent.paste('가'.repeat(250))
    expect(input).toHaveValue('가'.repeat(200))
    expect(note()).toHaveTextContent('질문은 200자까지 쓸 수 있습니다.')
    await userEvent.type(input, '{Backspace}')
    expect(note()).toHaveTextContent('내 글로 보여 줍니다.')
  })

  it('opened without a question, it leads to the answer of the one that is asked there', async () => {
    api({ 'POST /ask': answersWith })
    const { router } = renderApp({ path: how('search') })
    await title('글을 읽습니다')
    await askIn3d('책은 몇 권?')
    await toTheAnswer()
    await pressLast(ASK.toAnswer)
    expect(await screen.findByRole('link', { name: ASK.how })).toBeInTheDocument()
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${OTHER}`))
  })

  it('leads from scene to scene without loading the page anew, and is one page for the back button', async () => {
    const fake = api({ 'POST /ask': answersWith })
    const answered = `7a1b0c2d-1111-4111-8111-0000000000${10 + Q.length}`
    const { router } = renderApp({ path: '/ask' })
    await screen.findByText(ASK.lead(2))
    await act(() => router.navigate(`/ask?q=${encodeURIComponent(Q)}`))
    const open3d = async () => userEvent.click(await screen.findByRole('link', { name: ASK.how }))
    await open3d()
    await title('글을 읽습니다')
    const scenes = screen.getByRole('navigation', { name: '어떤 과정을 볼까요?' })
    const links = within(scenes).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['search', 'learn', 'settings'].map((scene) => how(scene, Q, answered)))
    await userEvent.click(links[2])
    // This one could not be fetched here (404): what to do is said, and the other scenes still work.
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/ask/how/settings')
    expect(fake.count('GET /ask/scenes/settings')).toBe(1)
    await userEvent.click(within(scenes).getAllByRole('link')[0])
    expect(await title('글을 읽습니다')).toBeInTheDocument()
    await act(() => router.navigate(-1))
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${TALK}`))

    // The link above does the same as the back button, so that this does not lead into the 3D page once more.
    await open3d()
    await title('글을 읽습니다')
    await userEvent.click(within(screen.getByRole('navigation', { name: '어떤 과정을 볼까요?' })).getAllByRole('link')[2])
    await screen.findByRole('button', { name: '다시 시도' })
    await userEvent.click(within(screen.getByRole('main')).getByRole('link', { name: ASK.toAnswer }))
    await screen.findByRole('link', { name: ASK.how })
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${TALK}`))
    await act(() => router.navigate(-1))
    expect(address(router)).toBe('/ask')

    // With another question the first answer stays where it was, before the new one.
    await act(() => router.navigate(1))
    await open3d()
    await title('글을 읽습니다')
    await askIn3d('책은 몇 권?')
    const back = within(screen.getByRole('main')).getByRole('link', { name: ASK.toAnswer })
    await waitFor(() => expect(back).toHaveAttribute('href', `/ask?q=${encodeURIComponent('책은 몇 권?')}`))
    await userEvent.click(back)
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${OTHER}`))
    await act(() => router.navigate(-1))
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${TALK}`))
  })

  it('opened with an answer that is kept, it shows this one and asks nothing', async () => {
    const meant = '도서관은 주말에 몇 시에 닫아?'
    const fake = api({
      [`GET /ask/answers/${ID}`]: { body: answer({ question: '주말에는?', understood_as: meant }) },
      [`GET /ask/conversations/${TALK}`]: { body: { id: TALK, title: Q, updated_at: '2026-12-28T01:00:00Z', has_earlier: false, turns: [] } },
    })
    const { router } = renderApp({ path: how('search', meant, ID) })
    await title('글을 읽습니다')
    await toTheAnswer()
    await waitFor(() => expect(theAnswer()).toHaveTextContent('도서관은 저녁 8시에 닫습니다. [1]'))
    const back = within(screen.getByRole('main')).getByRole('link', { name: ASK.toAnswer })
    expect(back).toHaveAttribute('href', `/ask?c=${TALK}`)
    await pressLast(ASK.toAnswer)
    await waitFor(() => expect(address(router)).toBe(`/ask?c=${TALK}`))
    expect(fake.count('POST /ask')).toBe(0)
  })

  it('an id in its address that is none goes nowhere', async () => {
    const fake = api()
    renderApp({ path: how('search', Q, encodeURIComponent('../../posts')) })
    await title('글을 읽습니다')
    expect(fake.calls.filter((c) => c.url.includes('..'))).toEqual([])
  })

  it('leads to the login when the session is over', async () => {
    const fake = api()
    const { router } = renderApp({ path: how('search', Q) })
    await title('글을 읽습니다')
    const over = { status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') }
    fake.set('GET /auth/me', over)
    fake.set('POST /ask/scene', over)
    await userEvent.type(screen.getByRole('textbox', { name: '질문' }), ' 그리고?{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
  })

  it.each([
    ['the posts have changed since', { other_words: false }, '이 답을 쓴 뒤에 글이 바뀌었습니다.'],
    ['the AI looked with other words', { other_words: true }, '질문에 쓴 낱말로는 답을 찾지 못했습니다.'],
  ])('says why the picture does not have the pieces of the answer: %s', async (_, more, why) => {
    const [first] = answer().sources
    api({ 'POST /ask': { status: 202, body: answer({ ...more, text: 'arr\\[1]은 9시입니다.[1]', sources: [{ ...first, text: '도서관은 아침 10시에 엽니다.' }] }) } })
    renderApp({ path: how('search', Q) })
    await title('글을 읽습니다')
    await toTheAnswer()
    expect(await screen.findByText(new RegExp(`^${why}`))).toBeInTheDocument()
    expect(theAnswer()).toHaveTextContent('arr[1]은 9시입니다. [1]')
    expect(screen.queryByRole('button', { name: /^1번: / })).toBeNull()
  })

  it('L-03 says what is wrong when the service is off, and tries again', async () => {
    const fake = api({ 'POST /ask/scene': { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) } })
    renderApp({ path: how('search', Q) })
    expect(await screen.findByText('지금은 물어볼 수 없습니다. 글쓰기와 저장, 발행은 그대로 됩니다.')).toBeInTheDocument()
    fake.set('POST /ask/scene', { body: SCENE })
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await title('글을 읽습니다')).toBeInTheDocument()
  })

  it.each([
    ['is off', { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) }],
    ['has no AI', { status: 202, body: answer({ result: 'QUOTED', trouble: 'AI_OFF', text: SCENE.answer.text }) }],
  ])('L-03 quotes the sentence at the end when the service %s', async (_, reply) => {
    api({ 'POST /ask': reply })
    renderApp({ path: how('search', Q) })
    await title('글을 읽습니다')
    await toTheAnswer()
    expect(await title('문장을 그대로 옮깁니다')).toBeInTheDocument()
    expect(theAnswer()).toHaveTextContent(SCENE.answer.text)
  })

  it('without a question it shows what comes before one, asks for one, and does not wake the AI', async () => {
    const fake = api()
    const { router } = renderApp({ path: how('something-else') })
    await title('글을 읽습니다')
    expect(router.state.location.pathname).toBe('/ask/how/search')
    await toTheAnswer()
    await pressLast('질문 적기')
    expect(screen.getByRole('textbox', { name: '질문' })).toHaveFocus()
    expect(within(screen.getByRole('main')).getByRole('link', { name: ASK.toAsk })).toHaveAttribute('href', '/ask')
    expect(fake.count('POST /ask')).toBe(0)
  })
})

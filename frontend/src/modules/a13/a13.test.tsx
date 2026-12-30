import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp as render, SIDEBAR_RECENT_KEY, type Handler, type RenderOptions } from '../../test/harness'
import type { AskAnswer, AskConversationDetail, AskSource, AskTurn } from './api'
import { BASIC_RAG, ragApi } from './fakeRags'
import { ASK } from './text'

const POST = '7a1b0c2d-1111-4111-8111-000000000101'
const TALK = '7a1b0c2d-1111-4111-8111-0000000000c1'
const id = (n: number) => `7a1b0c2d-1111-4111-8111-00000000000${n}`

const source = (n: number, more: Partial<AskSource> = {}): AskSource => ({
  n,
  cited: false,
  post_id: POST,
  title: '마을 도서관 안내',
  section: '',
  text: '도서관은 아침 9시에 열고 저녁 8시에 닫습니다. 매주 월요일은 쉽니다.\n\n책 빌리기\n\n책은 한 사람이 다섯 권까지 빌릴 수 있습니다.',
  headings: ['책 빌리기'],
  ...more,
})

const answer = (more: Partial<AskAnswer> = {}): AskAnswer => ({
  id: id(1),
  conversation_id: TALK,
  understood_as: null,
  question: '도서관은 몇 시에 닫아?',
  state: 'DONE',
  result: 'ANSWERED',
  text: '도서관은 저녁 8시에 닫습니다.[1]',
  trouble: null,
  missing_words: [],
  unsupported_numbers: [],
  other_words: false,
  model: 'gemma4:e4b-it-qat',
  seconds: 3.2,
  sources: [source(1, { cited: true }), source(2, { post_id: id(9), title: '집안일 나누기', section: '용돈', text: '쓰레기는 월요일에 버립니다.', headings: [] })],
  rag: BASIC_RAG,
  looked_at: { posts: 8, pieces: 24 },
  ...more,
})

const ready = { posts: 8, ai: 'READY', model: 'gemma4:e4b-it-qat' }
const api = (extra: Record<string, Handler> = {}) =>
  installFakeApi(
    loggedInApi({
      'POST /ask/ready': { body: ready },
      'POST /ask': { status: 202, body: answer() },
      'GET /ask/conversations': { body: { items: [], next_cursor: null } },
      ...ragApi(),
      ...extra,
    }),
  )

const turn = (more: Partial<AskAnswer> = {}): AskTurn => {
  const made = answer(more)
  return { id: made.id, question: made.question, asked_at: '2026-12-28T01:00:00Z', answer: made, forgotten: false, rag: made.rag }
}
const talk = (turns: AskTurn[], more: Partial<AskConversationDetail> = {}): AskConversationDetail => ({ id: TALK, title: turns[0]?.question ?? Q, updated_at: '2026-12-28T01:00:00Z', turns, has_earlier: false, ...more })
const TALK_KEY = `GET /ask/conversations/${TALK}`
const THERE = `/ask?c=${TALK}`

const ask = (question: string) => `/ask?q=${encodeURIComponent(question)}`
const Q = '도서관은 몇 시에 닫아?'
const box = () => screen.findByRole('textbox', { name: ASK.box })
const answers = () => screen.queryAllByRole('group', { name: ASK.answerTitle })
/** The last answer on the page. The same words are also read out, so looking for them on the whole page finds them twice. */
const seeAnswer = (text: string) => waitFor(() => expect(answers().at(-1)).toHaveTextContent(text))
const spokenNow = () => screen.getAllByRole('status').map((s) => s.textContent)
const finished = () => screen.findByRole('link', { name: ASK.how })
const chip = (name: string | RegExp) => screen.getByRole('button', { name })
/** A few seconds later: only what is done again and again (setInterval) does not wait for the real clock. */
const later = () => act(() => vi.advanceTimersByTime(5_100))
const address = (router: { state: { location: { pathname: string; search: string } } }) => router.state.location.pathname + router.state.location.search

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
  vi.useRealTimers()
  onlineManager.setOnline(true)
})

describe('A13 before a question', () => {
  it('L-06 says how many posts are read, how it works, and needs no setting', async () => {
    api({
      [SIDEBAR_RECENT_KEY]: {
        body: { items: [{ id: POST, title: '제주도 가족 여행', trashed: false }, { id: id(2), title: '  ', trashed: false }, { id: id(3), title: '가'.repeat(80), trashed: false }], next_cursor: null },
      },
    })
    renderApp({ path: '/ask' })
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: ASK.hello })).toBeInTheDocument()
    for (const { title } of ASK.steps) expect(screen.getByText(title)).toBeInTheDocument()
    // Only a title that reads well inside of a question becomes an example.
    const examples = within(screen.getByRole('region', { name: ASK.examplesTitle })).getAllByRole('link')
    expect(examples.map((a) => a.getAttribute('href'))).toEqual([ask('‘제주도 가족 여행’ 글에는 무슨 내용이 있어?')])
    expect(screen.getByText(ASK.see)).toHaveAttribute('href', '/lab/how/1')
    const main = screen.getByRole('main')
    for (const role of ['combobox', 'checkbox', 'radio', 'slider'] as const) expect(within(main).queryByRole(role)).toBeNull()
    // One switch, and the name of the RAG (B-19): both are as they should be for whoever does nothing.
    expect(within(main).getByRole('switch', { name: ASK.withPosts })).toBeChecked()
    expect(within(main).getByRole('button', { name: ASK.changeRag('기본 RAG') })).toBeInTheDocument()
  })

  it('L-06 without a post there is nothing to ask: write one', async () => {
    api({ 'POST /ask/ready': { body: { ...ready, posts: 0, ai: 'ASLEEP' } } })
    renderApp({ path: '/ask' })
    expect(await screen.findByText(ASK.noPostsTitle)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: ASK.write })).toHaveAttribute('href', '/posts/new')
    expect(screen.queryByRole('textbox', { name: ASK.box })).toBeNull()
  })

  it('L-03 tells what helps when the AI is off or not installed yet', async () => {
    const fake = api({ 'POST /ask/ready': { body: { ...ready, ai: 'OFF' } } })
    const first = renderApp({ path: '/ask' })
    expect(await screen.findByText(ASK.aiOffTitle)).toBeInTheDocument()
    // Whoever has never installed it cannot switch it on.
    const download = screen.getByRole('link', { name: ASK.aiDownload })
    expect(download).toHaveAttribute('href', 'https://ollama.com/download')
    expect(download).toHaveAttribute('target', '_blank')
    first.unmount()

    fake.set('POST /ask/ready', { body: { ...ready, ai: 'NO_MODEL' } })
    const user = userEvent.setup() // brings a clipboard along
    renderApp({ path: '/ask' })
    expect(await screen.findByText('ollama pull gemma4:e4b-it-qat')).toBeInTheDocument()
    expect(screen.getByText(ASK.aiMissingNext)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: ASK.copy }))
    expect(await screen.findByText(ASK.copied)).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe('ollama pull gemma4:e4b-it-qat')
  })

  it('L-03 follows the AI from step to step by itself, and stops looking when it is ready', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const fake = api({ 'POST /ask/ready': { body: { ...ready, ai: 'OFF' } } })
    renderApp({ path: '/ask' })
    expect(await screen.findByText(ASK.aiOffTitle)).toBeInTheDocument()
    expect(spokenNow().join('')).toBe('') // it stands there, like everything the page began with
    fake.set('POST /ask/ready', { body: { ...ready, ai: 'NO_MODEL' } })
    later()
    expect(await screen.findByText(ASK.installCommand(ready.model))).toBeInTheDocument()
    expect(spokenNow()).toContain(ASK.aiMissingTitle)
    // One look that fails does not take away what somebody is just typing off.
    fake.set('POST /ask/ready', { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) })
    later()
    await waitFor(() => expect(fake.count('POST /ask/ready')).toBe(3))
    fake.set('POST /ask/ready', { body: { ...ready, ai: 'WAKING' } })
    expect(await screen.findByText(ASK.installCommand(ready.model))).toBeInTheDocument()
    later()
    await waitFor(() => expect(spokenNow()).toContain(ASK.sleeping))
    expect(screen.queryByText(ASK.installCommand(ready.model))).toBeNull()
    fake.set('POST /ask/ready', { body: ready })
    later()
    await waitFor(() => expect(spokenNow()).toContain(ASK.aiThere))
    expect(screen.queryByText(ASK.sleeping)).toBeNull()
    expect(fake.count('POST /ask/ready')).toBe(5)
    later()
    later()
    expect(fake.count('POST /ask/ready')).toBe(5)
  })

  it('L-03 when the service is off: says that writing goes on, tries again, and offers the search', async () => {
    const fake = api({ 'POST /ask/ready': { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) } })
    renderApp({ path: '/ask' })
    expect(await screen.findByText('지금은 물어볼 수 없습니다. 글쓰기와 저장, 발행은 그대로 됩니다.')).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: ASK.search })).toHaveAttribute('href', '/posts')
    fake.set('POST /ask/ready', { body: ready })
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
  })

  it('an empty question is pointed out and not sent', async () => {
    const fake = api()
    renderApp({ path: '/ask' })
    await userEvent.type(await box(), '   {Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(ASK.empty)
    expect(await box()).toHaveAccessibleDescription(ASK.empty)
    expect(fake.count('POST /ask')).toBe(0)
  })

  it('says that a question that was pasted has been cut', async () => {
    api()
    renderApp({ path: '/ask' })
    const input = await box()
    expect(input).not.toHaveAccessibleDescription()
    await userEvent.click(input)
    await userEvent.paste('가'.repeat(199))
    expect(input).not.toHaveAccessibleDescription()
    await userEvent.paste('나'.repeat(50))
    expect(input).toHaveValue('가'.repeat(199) + '나')
    expect(input).toHaveAccessibleDescription('질문은 200자까지 쓸 수 있습니다.')
  })

  it('works without the internet: everything is on this computer', async () => {
    const fake = api({ [`GET /ask/answers/${id(2)}`]: { body: answer({ id: id(2), text: '다섯 권까지입니다.[1]' }) } })
    const { router } = renderApp({ path: ask(Q) })
    await seeAnswer('도서관은 저녁 8시에 닫습니다.')
    onlineManager.setOnline(false)
    await act(() => router.navigate('/ask'))
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
    fake.set('POST /ask', { status: 202, body: answer({ id: id(2), state: 'READING', result: null, text: '' }) })
    await act(() => router.navigate(ask('책은 몇 권?')))
    await seeAnswer('다섯 권까지입니다.')
  })
})

describe('A13 an answer', () => {
  it('L-04 says what happens, lets the answer grow, and ends with its sources', async () => {
    const views = [
      answer({ state: 'READING', result: null, text: '', seconds: null, sources: answer().sources.map((s) => ({ ...s, cited: false })) }),
      answer({ state: 'WRITING', result: null, text: '도서관은 저녁', seconds: null, sources: answer().sources.map((s) => ({ ...s, cited: false })) }),
      answer(),
    ]
    let looked = 0
    let go: (() => void) | null = null
    const fake = api({
      'POST /ask': { status: 202, body: { ...views[0], state: 'WAITING' } },
      [`GET /ask/answers/${id(1)}`]: async () => {
        await new Promise<void>((resolve) => (go = resolve))
        return { body: views[looked++] }
      },
    })
    /** Lets the server answer the next look at it. */
    const next = async () => {
      await waitFor(() => expect(go).not.toBeNull())
      const answerNow = go
      go = null
      act(() => answerNow?.())
    }
    renderApp({ path: ask(Q) })
    await waitFor(() => expect(spokenNow()).toContain(ASK.waits.WAITING))
    expect(fake.last('POST /ask')?.body).toEqual({ question: Q })
    expect(screen.getByRole('heading', { name: /도서관은 몇 시에 닫아\?$/ })).toBeInTheDocument()

    await next()
    await waitFor(() => expect(spokenNow()).toContain(ASK.waits.READING))
    await next()
    // It grows on the screen; a screen reader is not told every letter of it.
    expect(await screen.findByText('도서관은 저녁')).toBeInTheDocument()
    expect(spokenNow()).toContain(ASK.waits.WRITING)
    expect(answers()[0]).toHaveAttribute('aria-busy', 'true')
    await next()
    await waitFor(() => expect(spokenNow()).toContain(ASK.finished('도서관은 저녁 8시에 닫습니다.')))
    expect(answers()[0]).toHaveAttribute('aria-busy', 'false')

    // The posts are named; what stands in them is opened by a press on the name, or on the number in the text.
    expect(screen.queryByRole('link', { name: ASK.openPostNamed('마을 도서관 안내') })).toBeNull()
    expect(screen.queryByRole('button', { name: /집안일 나누기/ })).toBeNull()
    await userEvent.click(chip(/마을 도서관 안내/))
    const card = screen.getByRole('group', { name: ASK.source(1, '마을 도서관 안내') })
    expect(chip(/마을 도서관 안내/)).toHaveAttribute('aria-expanded', 'true')
    expect(within(card).getByRole('link', { name: ASK.openPostNamed('마을 도서관 안내') })).toHaveAttribute('href', `/posts/${POST}`)
    // The sentence it comes from is marked, the others are not.
    expect([...card.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['도서관은 아침 9시에 열고 저녁 8시에 닫습니다.'])
    // What is a heading in the post looks like one.
    expect([...card.querySelectorAll('.is-heading')].map((p) => p.textContent)).toEqual(['책 빌리기'])
    await userEvent.click(chip(/마을 도서관 안내/))
    expect(card).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: ASK.goSource(1) }))
    expect(screen.getByRole('group', { name: ASK.source(1, '마을 도서관 안내') })).toHaveFocus()
    await userEvent.click(chip(ASK.others(1)))
    expect(chip(/집안일 나누기 › 용돈/)).toBeInTheDocument()
    // Finished is finished: nobody asks for it any more.
    const times = fake.count(`GET /ask/answers/${id(1)}`)
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(fake.count(`GET /ask/answers/${id(1)}`)).toBe(times)
  })

  it('points at figures that no source has', async () => {
    api({ 'POST /ask': { status: 202, body: answer({ text: '저녁 11시에 닫습니다.[1]', unsupported_numbers: ['11'] }) } })
    renderApp({ path: ask(Q) })
    expect(await screen.findByText(ASK.numbers(['11']))).toBeInTheDocument()
    expect(spokenNow().join()).toContain(ASK.numbers(['11']))
  })

  it('a request that gets lost does not lose the answer', async () => {
    let lost = 0
    const fake = api({
      'POST /ask': { status: 202, body: answer({ state: 'READING', result: null, text: '' }) },
      [`GET /ask/answers/${id(1)}`]: () => ((lost += 1) === 1 ? { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) } : { body: answer() }),
    })
    renderApp({ path: ask(Q) })
    expect(await screen.findByRole('link', { name: ASK.how }, { timeout: 4_000 })).toBeInTheDocument()
    expect(fake.count('POST /ask')).toBe(1)
  })

  it('L-04 an answer that names none of its sources shows everything that was read', async () => {
    const parts = [source(1), source(2, { section: '책 빌리기' }), source(3, { post_id: id(9), title: '집안일 나누기' })]
    api({ 'POST /ask': { status: 202, body: answer({ text: '저녁 8시에 닫습니다.', sources: parts }) } })
    renderApp({ path: ask(Q) })
    expect(await screen.findByText(ASK.readTitle)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { expanded: false }).filter((b) => b.classList.contains('a13-chip'))).toHaveLength(3)
    expect(chip(/마을 도서관 안내 › 책 빌리기/)).toBeInTheDocument()
  })

  it('brackets that belong to the text stay in it and are no sources', async () => {
    const fake = api({ 'POST /ask': { status: 202, body: answer({ text: 'items\\[0]은 첫 값이고, [메모]도 남습니다.[1]' }) } })
    const first = renderApp({ path: ask(Q) })
    await seeAnswer('items[0]은 첫 값이고, [메모]도 남습니다.1')
    expect(screen.getAllByRole('button', { name: /^근거/ })).toHaveLength(1)
    first.unmount()
    // A quoted sentence is word for word, also if it looks like the number of a source.
    fake.set('POST /ask', { status: 202, body: answer({ result: 'QUOTED', trouble: 'AI_OFF', text: '값은 list[1]이고 \\[2]는 그대로입니다.' }) })
    renderApp({ path: ask(Q) })
    await seeAnswer('값은 list[1]이고 \\[2]는 그대로입니다.')
    expect(screen.queryByRole('button', { name: /^근거/ })).toBeNull()
    expect(spokenNow()).toContain(ASK.finishedQuoting('값은 list[1]이고 \\[2]는 그대로입니다.'))
  })

  it('L-04 says that nothing was found instead of making something up', async () => {
    api({ 'POST /ask': { status: 202, body: answer({ result: 'NOT_IN_POSTS', text: '', missing_words: ['주차장은'], sources: [source(1), source(2)] }) } })
    renderApp({ path: ask('도서관 주차장은 어디야?') })
    await seeAnswer(ASK.notFoundTitle)
    expect(screen.getByText(ASK.missing(['주차장은']))).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: ASK.search })).toHaveAttribute('href', '/posts')
    expect(screen.queryByRole('button', { name: /마을 도서관 안내/ })).toBeNull()
    await userEvent.click(chip(ASK.closest(2)))
    expect(screen.getByText(ASK.closestTitle)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /마을 도서관 안내/ })).toHaveLength(2)
  })

  it.each([
    ['AI_OFF', 'OFF', ASK.aiOff],
    ['AI_NO_MODEL', 'NO_MODEL', 'ollama pull gemma4:e4b-it-qat'],
    ['AI_FAILED', 'READY', ASK.troubles.AI_FAILED],
    ['AI_TOO_SLOW', 'READY', ASK.troubles.AI_TOO_SLOW],
  ] as const)('L-03 %s: a sentence of the post, why, and once more', async (trouble, ai, help) => {
    const fake = api({
      'POST /ask': { status: 202, body: answer({ result: 'QUOTED', trouble, text: '도서관은 아침 9시에 열고 저녁 8시에 닫습니다.' }) },
      'POST /ask/ready': { body: { ...ready, ai } },
    })
    renderApp({ path: ask(Q) })
    expect(await screen.findByText(ASK.quoteTitle)).toBeInTheDocument()
    expect(screen.getByText(ASK.troubles[trouble])).toBeInTheDocument()
    expect(await screen.findByText(help)).toBeInTheDocument()
    await userEvent.click(chip(/마을 도서관 안내/))
    expect(document.querySelectorAll('mark')).toHaveLength(1)
    fake.set('POST /ask', { status: 202, body: answer({ id: id(2) }) })
    await userEvent.click(screen.getByRole('button', { name: ASK.again }))
    await seeAnswer('도서관은 저녁 8시에 닫습니다.1')
    // It took the place of the other one.
    expect(answers()).toHaveLength(1)
    expect(screen.queryByText(ASK.troubles[trouble])).toBeNull()
    expect(fake.last('POST /ask')?.body).toEqual({ question: Q, conversation_id: TALK, instead_of: id(1) })
  })

  it('L-03 says what is next, and when the AI is there again, after a sentence was quoted', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const quoted = answer({ result: 'QUOTED', trouble: 'AI_OFF', text: '도서관은 아침 9시에 열고 저녁 8시에 닫습니다.' })
    // What was known when the box was touched is old by now: the AI has been switched off since.
    const fake = api({ 'POST /ask': { status: 202, body: quoted } })
    const { router } = renderApp({ path: '/ask' })
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
    let look: ((body: unknown) => void) | undefined
    fake.set('POST /ask/ready', () => new Promise((resolve) => (look = (body) => resolve({ body }))))
    await act(() => router.navigate(ask(Q)))
    expect(await screen.findByText(ASK.aiOff)).toBeInTheDocument()
    expect(screen.queryByText(ASK.aiReady)).toBeNull()
    await waitFor(() => expect(look).toBeDefined())
    fake.set('POST /ask/ready', { body: { ...ready, ai: 'OFF' } })
    act(() => look?.({ ...ready, ai: 'OFF' }))
    expect(await screen.findByRole('link', { name: ASK.aiDownload })).toBeInTheDocument()
    expect(screen.queryByText(ASK.aiOffTitle)).toBeNull() // the answer says so already
    // The answer goes on saying what was lacking, so the next step says itself what it is about.
    fake.set('POST /ask/ready', { body: { ...ready, ai: 'NO_MODEL' } })
    later()
    expect(await screen.findByText(ASK.installCommand(ready.model))).toBeInTheDocument()
    expect(document.querySelector('.a13-help-title')).toHaveTextContent(ASK.aiMissingTitle)
    expect(spokenNow()).toContain(ASK.aiMissingTitle)
    fake.set('POST /ask/ready', { body: ready })
    later()
    await waitFor(() => expect(spokenNow()).toContain(ASK.aiReady))
    expect(document.querySelector('.a13-help')).toBeNull()
  })

  it('L-03 does not take an old look for the AI of now when the new one fails', async () => {
    const fake = api({ 'POST /ask': { status: 202, body: answer({ result: 'QUOTED', trouble: 'AI_OFF', text: '저녁 8시에 닫습니다.' }) } })
    const { router } = renderApp({ path: '/ask' })
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
    fake.set('POST /ask/ready', { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) })
    await act(() => router.navigate(ask(Q)))
    await waitFor(() => expect(fake.count('POST /ask/ready')).toBe(2))
    expect(await screen.findByText(ASK.aiOff)).toBeInTheDocument()
    expect(screen.queryByText(ASK.aiReady)).toBeNull()
  })

  it('a question without any post leads to writing one', async () => {
    api({
      'POST /ask': { status: 202, body: answer({ result: 'NOT_IN_POSTS', text: '', sources: [] }) },
      'POST /ask/ready': { body: { ...ready, posts: 0, ai: 'ASLEEP' } },
    })
    renderApp({ path: ask(Q) })
    expect(await screen.findByText(ASK.noPostsTitle)).toBeInTheDocument()
  })

  it('an answer that is gone is asked for again by hand', async () => {
    const fake = api({
      'POST /ask': { status: 202, body: answer({ state: 'READING', result: null }) },
      [`GET /ask/answers/${id(1)}`]: { status: 404, body: errorBody('A13_ANSWER_GONE', 'x') },
    })
    renderApp({ path: ask(Q) })
    await waitFor(() => expect(answers()[0]).toHaveTextContent(ASK.lost))
    fake.set('POST /ask', { status: 202, body: answer({ id: id(2) }) })
    await userEvent.click(screen.getByRole('button', { name: ASK.again }))
    expect(await finished()).toBeInTheDocument()
    expect(screen.queryByText(ASK.lost)).toBeNull()
  })
})

describe('A13 a conversation', () => {
  /** Every question gets a number of its own; the first `open` of them never end. */
  const many = (open = 0, extra: Record<string, Handler> = {}) => {
    let n = 0
    return api({
      'POST /ask': ({ body }) => {
        n += 1
        const { question } = body as { question: string }
        const unfinished = n <= open ? ({ state: 'READING', result: null, text: '' } as const) : {}
        return { status: 202, body: answer({ id: id(n), question, text: `${question} 답 ${n}[1]`, ...unfinished }) }
      },
      ...Object.fromEntries([1, 2].map((k) => [`GET /ask/answers/${id(k)}`, { body: answer({ id: id(k), state: 'READING', result: null, text: '' }) }])),
      ...extra,
    })
  }

  it('L-09 begins with a question, goes on in the same place, and shows how a short one was understood', async () => {
    const fake = many()
    const { router } = renderApp({ path: '/ask' })
    await userEvent.type(await box(), `${Q}{Enter}`)
    await seeAnswer(`${Q} 답 1`)
    expect(address(router)).toBe(THERE)
    expect(fake.last('POST /ask')?.body).toEqual({ question: Q })
    expect(await box()).toHaveValue('')

    fake.set('POST /ask', { status: 202, body: answer({ id: id(2), question: '그럼 주말에는?', understood_as: '도서관은 주말에 몇 시에 닫아?', text: '주말에는 5시입니다.[1]' }) })
    await userEvent.type(await box(), '그럼 주말에는?{Enter}')
    await seeAnswer('주말에는 5시입니다.')
    expect(fake.last('POST /ask')?.body).toEqual({ question: '그럼 주말에는?', conversation_id: TALK })
    expect(answers()).toHaveLength(2)
    expect(screen.getByText(ASK.understood('도서관은 주말에 몇 시에 닫아?'))).toBeInTheDocument()
    // The picture is about what was meant, and knows which answer it leads back to.
    const hows = screen.getAllByRole('link', { name: ASK.how }).map((a) => decodeURIComponent(a.getAttribute('href') ?? ''))
    expect(hows).toEqual([`/lab/how/1?q=${Q}&a=${id(1)}`, `/lab/how/1?q=도서관은 주말에 몇 시에 닫아?&a=${id(2)}`])
    // One step back leaves the conversation, whatever has been asked in it.
    await act(() => router.navigate(-1))
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
  })

  it('L-10 opens one that is kept, also when nothing can be asked, and asks nothing by itself', async () => {
    const off = { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) }
    const turns = [turn(), turn({ id: id(2), question: '둘째?', text: '둘째 답입니다.' })]
    const fake = api({ [TALK_KEY]: () => ({ body: talk([...turns]) }), 'POST /ask/ready': off, 'POST /ask': off })
    renderApp({ path: THERE })
    await seeAnswer('둘째 답입니다.')
    expect(answers()).toHaveLength(2)
    expect(spokenNow().join('')).toBe('') // nothing has happened
    expect(fake.count('POST /ask')).toBe(0)
    expect(fake.calls.filter((c) => c.path.startsWith('/ask/answers/'))).toEqual([])
    // A question that could not be sent stays there, and is sent again by hand.
    await userEvent.type(await box(), '셋째?{Enter}')
    expect(await screen.findByText('지금은 물어볼 수 없습니다. 글쓰기와 저장, 발행은 그대로 됩니다.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /셋째\?$/ })).toBeInTheDocument()
    const third = turn({ id: id(3), question: '셋째?', text: '셋째 답입니다.' })
    fake.set('POST /ask', () => {
      turns.push(third)
      return { status: 202, body: third.answer }
    })
    await userEvent.click(screen.getByRole('button', { name: ASK.again }))
    await seeAnswer('셋째 답입니다.')
    expect(answers()).toHaveLength(3)
  })

  it('L-10 an answer that was still being written when the page was left', async () => {
    const left: AskTurn = { ...turn(), answer: null }
    const fake = api({ [TALK_KEY]: { body: talk([left]) }, [`GET /ask/answers/${id(1)}`]: { body: answer() } })
    const { unmount } = renderApp({ path: THERE })
    await seeAnswer('도서관은 저녁 8시에 닫습니다.')
    unmount()
    // Too late: it was not read in time.
    fake.set(`GET /ask/answers/${id(1)}`, { status: 404, body: errorBody('A13_ANSWER_GONE', 'x') })
    renderApp({ path: THERE })
    await waitFor(() => expect(answers()[0]).toHaveTextContent(ASK.lost))
    expect(spokenNow()).toContain(ASK.lost)
    expect(await box()).toBeEnabled()
  })

  it('L-11 says why there is no answer to a question about a post that was deleted for good', async () => {
    const fake = api({ [TALK_KEY]: { body: talk([{ ...turn(), answer: null, forgotten: true }]) } })
    renderApp({ path: THERE })
    expect(await screen.findByText(ASK.forgotten)).toBeInTheDocument()
    expect(fake.calls.filter((c) => c.path.startsWith('/ask/answers/'))).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: ASK.again }))
    await waitFor(() => expect(fake.last('POST /ask')?.body).toEqual({ question: Q, conversation_id: TALK, instead_of: id(1) }))
  })

  it('L-09 a new question does not take the answer away that is still being written', async () => {
    const fake = many(1)
    renderApp({ path: ask('첫째 질문?') })
    await waitFor(() => expect(spokenNow()).toContain(ASK.waits.READING))
    await userEvent.type(await box(), '둘째 질문?{Enter}')
    await seeAnswer('둘째 질문? 답 2')
    expect(fake.last('POST /ask')?.body).toEqual({ question: '둘째 질문?', conversation_id: TALK })
    fake.set(`GET /ask/answers/${id(1)}`, { body: answer({ question: '첫째 질문?', text: '첫째 답입니다.' }) })
    await waitFor(() => expect(answers()[0]).toHaveTextContent('첫째 답입니다.'), { timeout: 3_000 })
    expect(answers()).toHaveLength(2)
  })

  const asked = () => screen.getAllByRole('heading', { level: 2 }).filter((h) => h.classList.contains('a13-question')).map((h) => h.lastChild?.textContent)

  it('L-09 an older question that is asked once more stays where it was', async () => {
    const lost: AskTurn = { ...turn({ id: id(2), question: '그럼 주말에는?' }), answer: null, forgotten: true }
    let turns = [turn(), lost, turn({ id: id(3), question: '셋째?', text: '셋째 답입니다.' })]
    let send: (() => void) | undefined
    const fake = api({ [TALK_KEY]: () => ({ body: talk(turns) }) })
    fake.set('POST /ask', async () => {
      await new Promise<void>((resolve) => (send = resolve))
      const now = answer({ id: id(4), question: '그럼 주말에는?', text: '주말에는 5시입니다.' })
      turns = [turns[0], { ...lost, id: id(4), answer: now, forgotten: false }, turns[2]]
      return { status: 202, body: now }
    })
    renderApp({ path: THERE })
    await userEvent.click(await screen.findByRole('button', { name: ASK.again }))
    await waitFor(() => expect(send).toBeDefined())
    expect(asked()).toEqual([Q, '그럼 주말에는?', '셋째?'])
    expect(answers()[1]).toHaveAttribute('aria-busy', 'true')
    act(() => send?.())
    await waitFor(() => expect(answers()[1]).toHaveTextContent('주말에는 5시입니다.'))
    expect(asked()).toEqual([Q, '그럼 주말에는?', '셋째?'])
    expect(fake.last('POST /ask')?.body).toEqual({ question: '그럼 주말에는?', conversation_id: TALK, instead_of: id(2) })
  })

  it('L-10 an answer stays on the page when no new one can be had', async () => {
    const quoted = turn({ result: 'QUOTED', trouble: 'AI_OFF', text: '도서관은 저녁 8시에 닫습니다.' })
    api({ [TALK_KEY]: { body: talk([quoted]) }, 'POST /ask': { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) } })
    renderApp({ path: THERE })
    await userEvent.click(await screen.findByRole('button', { name: ASK.again }))
    expect(await screen.findByText('지금은 물어볼 수 없습니다. 글쓰기와 저장, 발행은 그대로 됩니다.')).toBeInTheDocument()
    expect(answers()).toHaveLength(1)
    expect(answers()[0]).toHaveTextContent('도서관은 저녁 8시에 닫습니다.')
  })

  it('L-10 what was asked in another window comes in with the next question', async () => {
    let turns = [turn()]
    const fake = api({ [TALK_KEY]: () => ({ body: talk(turns) }) })
    renderApp({ path: THERE })
    await finished()
    fake.set('POST /ask', () => {
      const mine = turn({ id: id(3), question: '셋째?' })
      turns = [turns[0], turn({ id: id(2), question: '둘째?' }), mine]
      return { status: 202, body: mine.answer }
    })
    await userEvent.type(await box(), '셋째?{Enter}')
    await waitFor(() => expect(asked()).toEqual([Q, '둘째?', '셋째?']))
  })

  it('L-10 a question that could not be sent waits in its own conversation', async () => {
    const OTHER = '7a1b0c2d-1111-4111-8111-0000000000c2'
    let refuse: (() => void) | undefined
    const other = turn({ id: id(5), conversation_id: OTHER, question: '다른 이야기?' })
    let turns = [other]
    const fake = api({ [TALK_KEY]: { body: talk([turn()]) }, [`GET /ask/conversations/${OTHER}`]: () => ({ body: talk(turns, { id: OTHER }) }) })
    fake.set('POST /ask', async ({ body }) => {
      if ((body as { conversation_id: string }).conversation_id === TALK) {
        await new Promise<void>((resolve) => (refuse = resolve))
        return { status: 503, body: errorBody('A13_UNAVAILABLE', 'x', { retryable: true }) }
      }
      const mine = turn({ id: id(6), conversation_id: OTHER, question: '그쪽 질문?' })
      turns = [other, mine]
      return { status: 202, body: mine.answer }
    })
    const { router } = renderApp({ path: THERE })
    await userEvent.type(await box(), '늦은 질문?{Enter}')
    await waitFor(() => expect(refuse).toBeDefined())
    await act(() => router.navigate(`/ask?c=${OTHER}`))
    await waitFor(() => expect(asked()).toEqual(['다른 이야기?']))
    await userEvent.type(await box(), '그쪽 질문?{Enter}')
    await waitFor(() => expect(asked()).toEqual(['다른 이야기?', '그쪽 질문?']))
    act(() => refuse?.())
    await act(() => router.navigate(THERE))
    await waitFor(() => expect(asked()).toEqual([Q, '늦은 질문?']))
    expect(await screen.findByRole('button', { name: ASK.again })).toBeInTheDocument()
  })

  it('L-10 a question for one that was deleted in another window', async () => {
    const fake = api({ [TALK_KEY]: { body: talk([turn()]) }, 'POST /ask': { status: 404, body: errorBody('NOT_FOUND', 'x') } })
    renderApp({ path: THERE })
    await userEvent.type(await box(), '그럼?{Enter}')
    expect(await screen.findByText(ASK.talkGone)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getAllByRole('link', { name: ASK.newTalk }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: ASK.again })).toBeNull()
    expect(fake.count('POST /ask')).toBe(1)
  })

  it('L-10 an answer that nobody looks at any more is still read to its end, because it is kept only then', async () => {
    const fake = many(1)
    const { router } = renderApp({ path: ask('첫째 질문?') })
    await waitFor(() => expect(spokenNow()).toContain(ASK.waits.READING))
    await act(() => router.navigate('/ask'))
    await screen.findByText(ASK.lead(8))
    let read = 0
    fake.set(`GET /ask/answers/${id(1)}`, () => ((read += 1), { body: answer() }))
    await waitFor(() => expect(read).toBe(1), { timeout: 4_000 })
    await new Promise((resolve) => setTimeout(resolve, 2_200))
    expect(read).toBe(1)
  })

  it('what is typed while a question is being sent is not sent, and not lost', async () => {
    let send: (() => void) | undefined
    const fake = many()
    fake.set('POST /ask', async () => {
      await new Promise<void>((resolve) => (send = resolve))
      return { status: 202, body: answer() }
    })
    renderApp({ path: '/ask' })
    await userEvent.type(await box(), `${Q}{Enter}`)
    await waitFor(() => expect(send).toBeDefined())
    expect(spokenNow()).toContain(ASK.asking)
    await userEvent.type(await box(), '다음 질문{Enter}{Enter}')
    act(() => send?.())
    expect(await finished()).toBeInTheDocument()
    expect(fake.count('POST /ask')).toBe(1)
    expect(await box()).toHaveValue('다음 질문')
  })

  it('Shift Enter begins a new line, and the Enter that ends a syllable sends nothing', async () => {
    const fake = many()
    renderApp({ path: '/ask' })
    const input = await box()
    await userEvent.type(input, '첫 줄{Shift>}{Enter}{/Shift}둘째 줄')
    expect(input).toHaveValue('첫 줄\n둘째 줄')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(input).toHaveValue('첫 줄\n둘째 줄')
    expect(fake.count('POST /ask')).toBe(0)
  })

  it('waits for the posts that are just being read instead of having them read twice', async () => {
    let done: (() => void) | undefined
    const fake = many()
    fake.set('POST /ask/ready', async () => {
      await new Promise<void>((resolve) => (done = resolve))
      return { body: ready }
    })
    renderApp({ path: '/ask' })
    await userEvent.type(await box(), `${Q}{Enter}`)
    await waitFor(() => expect(spokenNow()).toContain(ASK.asking))
    expect(fake.count('POST /ask')).toBe(0)
    act(() => done?.())
    await waitFor(() => expect(fake.count('POST /ask')).toBe(1))
    expect(fake.count('POST /ask/ready')).toBe(1)
  })

  it('a long one shows its last questions, and earlier ones by hand', async () => {
    const fake = api({
      [TALK_KEY]: ({ url }) => ({
        body: url.includes(`before=${id(2)}`) ? talk([turn({ question: '첫째?' })]) : talk([turn({ id: id(2), question: '둘째?' })], { has_earlier: true }),
      }),
    })
    renderApp({ path: THERE })
    await userEvent.click(await screen.findByRole('button', { name: ASK.earlier }))
    await waitFor(() => expect(answers()).toHaveLength(2))
    expect(screen.getAllByRole('heading', { level: 2 }).filter((h) => h.classList.contains('a13-question')).map((h) => h.lastChild?.textContent)).toEqual(['첫째?', '둘째?'])
    expect(screen.queryByRole('button', { name: ASK.earlier })).toBeNull()
    expect(fake.count(TALK_KEY)).toBe(2)
  })

  it('one that is gone, and an address that is none', async () => {
    const fake = api({ [TALK_KEY]: { status: 404, body: errorBody('NOT_FOUND', 'x') } })
    const { router } = renderApp({ path: THERE })
    expect(await screen.findByText(ASK.talkGone)).toBeInTheDocument()
    await act(() => router.navigate('/ask?c=../../posts'))
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
    expect(fake.calls.filter((c) => c.url.includes('..'))).toEqual([])
  })

  it('an example, the sidebar and the post list begin a new one every time', async () => {
    const lists = Object.fromEntries(['posts', 'categories', 'tags'].map((name) => [`GET /${name}`, { body: { items: [], next_cursor: null } }]))
    const fake = many(0, { ...lists, [SIDEBAR_RECENT_KEY]: { body: { items: [{ id: POST, title: '여행', trashed: false }], next_cursor: null } } })
    const { router } = renderApp({ path: '/ask' })
    for (const n of [1, 2]) {
      await act(() => router.navigate('/ask'))
      await userEvent.click(await screen.findByRole('link', { name: ASK.examples[0]('여행') }))
      await seeAnswer(`답 ${n}`)
    }
    const field = screen.getByRole('searchbox', { name: '글 검색' })
    await userEvent.type(field, '떡볶이')
    for (const n of [3, 4]) {
      await userEvent.click(field)
      await userEvent.click(within(field.closest('form') as HTMLElement).getByRole('button', { name: ASK.title }))
      await seeAnswer(`떡볶이 답 ${n}`)
    }
    await act(() => router.navigate(`/posts?q=${encodeURIComponent('떡볶이')}`))
    await userEvent.click(await screen.findByRole('link', { name: `${ASK.title}: ‘떡볶이’` }))
    await seeAnswer('떡볶이 답 5')
    expect(fake.calls.filter((c) => c.path === '/ask').every((c) => !('conversation_id' in (c.body as object)))).toBe(true)
  })

  it('nothing of the questions is left for the next user of this tab', async () => {
    const fake = many(1, { 'POST /auth/logout': { status: 204 } })
    const { queryClient } = renderApp({ path: ask('첫째 질문?') })
    await waitFor(() => expect(spokenNow()).toContain(ASK.waits.READING))
    const kept = () => queryClient.getQueryCache().findAll({ queryKey: ['a13'] })
    expect(kept()).not.toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: '로그아웃' }))
    await waitFor(() => expect(kept()).toHaveLength(0))
    const looked = fake.count(`GET /ask/answers/${id(1)}`)
    await new Promise((resolve) => setTimeout(resolve, 2_300))
    expect(kept()).toHaveLength(0)
    expect(fake.count(`GET /ask/answers/${id(1)}`)).toBe(looked)
  })

  it('a question from the address is cut to what the server accepts', async () => {
    const fake = many()
    renderApp({ path: ask('😀'.repeat(150) + ' ' + '가'.repeat(150)) })
    await waitFor(() => expect(fake.count('POST /ask')).toBe(1))
    const { question } = fake.last('POST /ask')!.body as { question: string }
    expect([...question]).toHaveLength(200)
    expect(question.endsWith('가')).toBe(true)
  })
})

describe('A13 the list of the conversations', () => {
  const OTHER = '7a1b0c2d-1111-4111-8111-0000000000c2'
  const items = [
    { id: TALK, title: Q, updated_at: '2025-12-28T01:00:00Z' },
    { id: OTHER, title: '떡볶이는 몇 분 끓여?', updated_at: '2025-12-27T01:00:00Z' },
  ]
  const list = () => screen.findByRole('complementary', { name: ASK.talks })

  it('L-10 leads to each of them, and to more', async () => {
    const fake = api({
      'GET /ask/conversations': ({ url }) => ({ body: url.includes('cursor=next') ? { items: [items[1]], next_cursor: null } : { items: [items[0]], next_cursor: 'next' } }),
      [TALK_KEY]: { body: talk([turn()]) },
    })
    renderApp({ path: '/ask' })
    const link = await within(await list()).findByRole('link', { name: new RegExp(Q.replace('?', '\\?')) })
    expect(link).toHaveAttribute('href', THERE)
    await userEvent.click(await screen.findByRole('button', { name: ASK.moreTalks }))
    expect(await within(await list()).findByText(items[1].title)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: ASK.moreTalks })).toBeNull()
    expect(fake.count('GET /ask/conversations')).toBe(2)
    await userEvent.click(link)
    await seeAnswer('도서관은 저녁 8시에 닫습니다.')
    expect(within(await list()).getByRole('link', { current: 'page' })).toHaveTextContent(Q)
    expect(within(await list()).getByRole('link', { name: ASK.newTalk })).toHaveAttribute('href', '/ask')
  })

  it('L-10 one is deleted after a question, and the page of the deleted one is left', async () => {
    let there = items
    const fake = api({ 'GET /ask/conversations': () => ({ body: { items: there, next_cursor: null } }), [TALK_KEY]: { body: talk([turn()]) } })
    const { router } = renderApp({ path: THERE })
    const bin = async (title: string) => userEvent.click(await screen.findByRole('button', { name: ASK.deleteTalk(title) }))
    await bin(Q)
    expect(screen.getByRole('dialog', { name: ASK.deleteTitle })).toHaveTextContent(ASK.deleteText(Q))
    await userEvent.click(screen.getByRole('button', { name: ASK.deleteNo }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fake.set(`DELETE /ask/conversations/${OTHER}`, { status: 503, body: errorBody('X', '잠시 뒤에 다시 해 주세요.') })
    await bin(items[1].title)
    await userEvent.click(screen.getByRole('button', { name: ASK.deleteYes }))
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeInTheDocument()
    fake.set(`DELETE /ask/conversations/${OTHER}`, () => ((there = [items[0]]), { status: 204 }))
    await userEvent.click(screen.getByRole('button', { name: ASK.deleteYes }))
    await waitFor(() => expect(screen.queryByText(items[1].title)).toBeNull())
    expect(address(router)).toBe(THERE)
    expect(screen.getByRole('heading', { name: ASK.talks })).toHaveFocus()

    fake.set(`DELETE /ask/conversations/${TALK}`, () => ((there = []), { status: 404, body: errorBody('NOT_FOUND', 'x') })) // in another window
    await bin(Q)
    await userEvent.click(screen.getByRole('button', { name: ASK.deleteYes }))
    expect(await screen.findByText(ASK.noTalks)).toBeInTheDocument()
    expect(address(router)).toBe('/ask')
    expect(document.body).not.toHaveFocus()
  })

  it('says when it cannot be read; asking still works', async () => {
    const fake = api({ 'GET /ask/conversations': { status: 503, body: errorBody('X', 'x') } })
    renderApp({ path: '/ask' })
    const retry = await within(await list()).findByRole('button', { name: '다시 시도' }, { timeout: 4_000 })
    fake.set('GET /ask/conversations', { body: { items, next_cursor: null } })
    await userEvent.click(retry)
    expect(await screen.findByText(items[1].title)).toBeInTheDocument()
  })
})

describe('A13 the ways there', () => {
  const dashboard = {
    total: 1,
    draft: 1,
    published_current: 0,
    drafts: [],
    recent: [{ id: POST, title: '마을 도서관 안내', category_id: null, tag_ids: [], revision: 1, synced_revision: null, published_revision: null, editing_state: 'DRAFT', favorite: false, archived: false, trashed: false, trashed_at: null, updated_at: '2026-12-26T00:00:00Z', created_at: '2026-12-26T00:00:00Z', slug: 'a', content_hash: 'x' }],
  }

  it('L-06 home: one question and Enter; the AI is woken when the box is touched', async () => {
    const fake = api({ 'GET /dashboard': { body: dashboard }, 'GET /categories': { body: { items: [], next_cursor: null } } })
    const { router } = renderApp({ path: '/' })
    const input = await box()
    expect(fake.count('POST /ask/ready')).toBe(0)
    await userEvent.click(input)
    await waitFor(() => expect(fake.count('POST /ask/ready')).toBe(1))
    await userEvent.type(input, `${Q}{Enter}`)
    expect(await finished()).toBeInTheDocument()
    expect(address(router)).toBe(THERE)
  })

  it('home: an empty box leads to the page that explains it', async () => {
    api({ 'GET /dashboard': { body: dashboard }, 'GET /categories': { body: { items: [], next_cursor: null } } })
    renderApp({ path: '/' })
    await userEvent.type(await box(), '{Enter}')
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
  })

  it('sidebar: what is typed can be asked; Enter still searches', async () => {
    api({ 'GET /posts': { body: { items: [], next_cursor: null } } })
    const { router } = renderApp({ path: '/ask' })
    const field = await screen.findByRole('searchbox', { name: '글 검색' })
    const search = field.closest('form') as HTMLElement
    expect(within(search).queryByRole('button', { name: ASK.title })).toBeNull()
    const user = userEvent.setup()
    await user.type(field, '떡볶이')
    const button = within(search).getByRole('button', { name: ASK.title })
    // The field keeps the focus until the button has been pressed: it is only shown as long.
    await user.pointer({ keys: '[MouseLeft>]', target: button })
    expect(field).toHaveFocus()
    await user.pointer({ keys: '[/MouseLeft]', target: button })
    await waitFor(() => expect(address(router)).toBe(THERE))
    expect(router.state.location.pathname).toBe('/ask')
    expect(search).not.toContainElement(document.activeElement as HTMLElement) // it does not lie over the menu any more
    await userEvent.type(field, '{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toBe('/posts'))
  })

  it('sidebar on a phone: asking closes the menu, also on the page of the answers', async () => {
    api()
    renderApp({ path: '/ask' })
    await userEvent.click(await screen.findByRole('button', { name: '전체 메뉴' }))
    expect(document.querySelector('.ws')).toHaveClass('ws--drawer-open')
    await waitFor(() => expect(document.querySelector('.ws-drawer-close')).toHaveFocus())
    const field = screen.getByRole('searchbox', { name: '글 검색' })
    await userEvent.type(field, '떡볶이')
    await userEvent.click(within(field.closest('form') as HTMLElement).getByRole('button', { name: ASK.title }))
    expect(document.querySelector('.ws')).not.toHaveClass('ws--drawer-open')
  })

  it('post list: a search leads on to a question, also when it found nothing', async () => {
    api({ 'GET /posts': { body: { items: [], next_cursor: null } }, 'GET /categories': { body: { items: [], next_cursor: null } }, 'GET /tags': { body: { items: [], next_cursor: null } } })
    renderApp({ path: `/posts?q=${encodeURIComponent('주차장 위치')}` })
    expect(await screen.findByText('조건에 맞는 글이 없습니다.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '내 글에 물어보기: ‘주차장 위치’' })).toHaveAttribute('href', ask('주차장 위치'))
  })

  it('post list: a question that is too long for a search can still be asked', async () => {
    api({ 'GET /posts': { status: 422, body: errorBody('VALIDATION_ERROR', 'x') }, 'GET /categories': { body: { items: [], next_cursor: null } }, 'GET /tags': { body: { items: [], next_cursor: null } } })
    const long = '주차장은 어디에 있어? '.repeat(9).trim()
    renderApp({ path: `/posts?q=${encodeURIComponent(long)}` })
    expect(await screen.findByRole('button', { name: '검색·필터 초기화' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: `내 글에 물어보기: ‘${long}’` })).toHaveAttribute('href', ask(long))
  })

  it('has no menu entry of its own (B-10)', async () => {
    api()
    renderApp({ path: '/ask' })
    await screen.findByText(ASK.lead(8))
    expect(screen.queryAllByRole('link', { name: ASK.title })).toHaveLength(0)
  })
})

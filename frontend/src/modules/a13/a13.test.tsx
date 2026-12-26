import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp, SIDEBAR_RECENT_KEY, type Handler } from '../../test/harness'
import type { AskAnswer, AskSource } from './api'
import { ASK } from './text'

const POST = '7a1b0c2d-1111-4111-8111-000000000101'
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
  ...more,
})

const ready = { posts: 8, ai: 'READY', model: 'gemma4:e4b-it-qat' }
const api = (extra: Record<string, Handler> = {}) =>
  installFakeApi(loggedInApi({ 'POST /ask/ready': { body: ready }, 'POST /ask': { status: 202, body: answer() }, ...extra }))

const ask = (question: string) => `/ask?q=${encodeURIComponent(question)}`
const Q = '도서관은 몇 시에 닫아?'
const box = () => screen.findByRole('textbox', { name: '내 글에 물어볼 질문' })
/** The answer on the page. The same words are also read out, so looking for them on the whole page finds them twice. */
const seeAnswer = (text: string) => waitFor(() => expect(screen.getByRole('region', { name: ASK.answerTitle })).toHaveTextContent(text))
const spokenNow = () => screen.getAllByRole('status').map((s) => s.textContent)
/** A few seconds later: only what is done again and again (setInterval) does not wait for the real clock. */
const later = () => act(() => vi.advanceTimersByTime(5_100))

afterEach(() => {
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
    expect(screen.getAllByRole('listitem').filter((li) => ASK.steps.some((s) => within(li).queryByText(s.title)))).toHaveLength(3)
    // Only a title that reads well inside of a question becomes an example.
    const examples = within(screen.getByRole('region', { name: ASK.examplesTitle })).getAllByRole('link')
    expect(examples.map((a) => a.getAttribute('href'))).toEqual([ask('‘제주도 가족 여행’ 글에는 무슨 내용이 있어?')])
    expect(screen.getByRole('link', { name: ASK.see })).toHaveAttribute('href', '/ask/how/search')
    const main = screen.getByRole('main')
    for (const role of ['combobox', 'checkbox', 'radio', 'slider', 'switch'] as const) expect(within(main).queryByRole(role)).toBeNull()
  })

  it('L-06 without a post there is nothing to ask: write one', async () => {
    api({ 'POST /ask/ready': { body: { ...ready, posts: 0, ai: 'ASLEEP' } } })
    renderApp({ path: '/ask' })
    expect(await screen.findByText(ASK.noPostsTitle)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: ASK.write })).toHaveAttribute('href', '/posts/new')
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
  it('L-04 shows the posts that were found at once, lets the answer grow, and ends with its sources', async () => {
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
    const found = await screen.findByRole('region', { name: ASK.foundTitle })
    expect(within(found).getAllByRole('link').map((a) => a.textContent)).toEqual(['마을 도서관 안내', '집안일 나누기 › 용돈'])
    expect(spokenNow()).toContain(ASK.waits.WAITING)
    expect(fake.last('POST /ask')?.body).toEqual({ question: Q })

    await next()
    await waitFor(() => expect(spokenNow()).toContain(ASK.waits.READING))
    await next()
    // It grows on the screen; a screen reader is not told every letter of it.
    expect(await screen.findByText('도서관은 저녁')).toBeInTheDocument()
    expect(spokenNow()).toContain(ASK.waits.WRITING)
    expect(screen.getByRole('region', { name: ASK.answerTitle })).toHaveAttribute('aria-busy', 'true')
    await next()
    await waitFor(() => expect(spokenNow()).toContain(ASK.finished('도서관은 저녁 8시에 닫습니다.')))
    expect(screen.getByText(ASK.care)).toBeInTheDocument()

    const from = screen.getByRole('region', { name: ASK.sourcesTitle })
    expect(within(from).getByRole('link', { name: ASK.openPostNamed('마을 도서관 안내') })).toHaveAttribute('href', `/posts/${POST}`)
    // The sentence it comes from is marked, the others are not.
    expect([...from.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['도서관은 아침 9시에 열고 저녁 8시에 닫습니다.'])
    expect(within(from).getByText(ASK.others(1))).toBeInTheDocument()
    // What is a heading in the post looks like one. The number is read out with the title.
    expect([...from.querySelectorAll('.is-heading')].map((p) => p.textContent)).toEqual(['책 빌리기'])
    expect(within(from).getByRole('heading', { name: '1번 마을 도서관 안내' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: ASK.goSource(1) }))
    expect(from.querySelector('.is-picked')).toHaveFocus()
    // Finished is finished: nobody asks for it any more.
    const times = fake.count(`GET /ask/answers/${id(1)}`)
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(fake.count(`GET /ask/answers/${id(1)}`)).toBe(times)
  })

  it('a question that is too long for the box stands above its answer, by its length and the width of the page', async () => {
    api({ 'POST /ask': ({ body }) => ({ status: 202, body: answer({ question: (body as { question: string }).question }) }) })
    const { router } = renderApp({ path: '/ask' })
    // The widths belong to these numbers in a13.css; both were measured in a browser.
    for (const [letters, name] of [[9, null], [10, 'is-over-9'], [13, 'is-over-12'], [19, 'is-over-18'], [47, 'is-over-46']] as const) {
      const question = '가'.repeat(letters - 1) + '?'
      await act(() => router.navigate(ask(question)))
      await seeAnswer('도서관은 저녁 8시에 닫습니다.')
      const whole = document.querySelector('.a13-question')
      if (name) expect(whole).toHaveTextContent(question)
      expect(whole?.classList.item(1) ?? null).toBe(name)
    }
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
    expect(await screen.findByText(ASK.care, {}, { timeout: 4_000 })).toBeInTheDocument()
    expect(fake.count('POST /ask')).toBe(1)
  })

  it('L-04 an answer that names none of its sources shows everything that was read', async () => {
    const parts = [source(1), source(2, { section: '책 빌리기' }), source(3, { post_id: id(9), title: '집안일 나누기' })]
    api({ 'POST /ask': { status: 202, body: answer({ text: '저녁 8시에 닫습니다.', sources: parts }) } })
    renderApp({ path: ask(Q) })
    const from = await screen.findByRole('region', { name: ASK.readTitle })
    expect(from.querySelector('details')).toBeNull()
    // The second part of the same post says that it is one.
    expect(within(from).getAllByRole('listitem').map((li) => li.querySelector('h3 + .hint')?.textContent)).toEqual([undefined, `${ASK.samePost} › 책 빌리기`, undefined])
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
    expect(await screen.findByRole('heading', { name: ASK.notFoundTitle })).toBeInTheDocument()
    expect(screen.getByText(ASK.missing(['주차장은']))).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: ASK.search })).toHaveAttribute('href', '/posts')
    const closest = screen.getByText(ASK.closest(2)).closest('details')
    expect(closest).not.toHaveAttribute('open')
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
    expect(await screen.findByRole('heading', { name: ASK.quoteTitle })).toBeInTheDocument()
    expect(screen.getByText(ASK.troubles[trouble])).toBeInTheDocument()
    expect(await screen.findByText(help)).toBeInTheDocument()
    expect(document.querySelectorAll('mark')).toHaveLength(1)
    expect(screen.queryByText(ASK.care)).toBeNull() // the AI has written nothing
    fake.set('POST /ask', { status: 202, body: answer({ id: id(2) }) })
    await userEvent.click(screen.getByRole('button', { name: ASK.again }))
    expect(await screen.findByText(ASK.care)).toBeInTheDocument()
    expect(fake.count('POST /ask')).toBe(2)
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
    expect(await screen.findByText('이 답은 더 이상 없습니다. 다시 물어봐 주세요.')).toBeInTheDocument()
    fake.set('POST /ask', { status: 202, body: answer({ id: id(2) }) })
    await userEvent.click(screen.getByRole('button', { name: ASK.again }))
    expect(await screen.findByText(ASK.care)).toBeInTheDocument()
  })
})

describe('A13 several questions', () => {
  beforeEach(() => {
    // Every question gets a number of its own; the first one never ends.
    let n = 0
    fake = api({
      'POST /ask': ({ body }) => {
        n += 1
        const { question } = body as { question: string }
        return { status: 202, body: answer({ id: id(n), question, text: `${question} 답 ${n}[1]`, ...(n === 1 ? { state: 'READING', result: null, text: '' } : {}) }) }
      },
      [`GET /ask/answers/${id(1)}`]: { body: answer({ state: 'READING', result: null, text: '' }) },
    })
  })
  let fake: ReturnType<typeof installFakeApi>

  it('the answer that nobody waits for any more is given up, and asked anew when somebody goes back to it', async () => {
    const { router } = renderApp({ path: ask('첫째 질문?') })
    await screen.findByRole('region', { name: ASK.foundTitle })
    const input = await box()
    expect(input).toHaveValue('첫째 질문?')
    await userEvent.clear(input)
    await userEvent.type(input, '둘째 질문?{Enter}')
    await seeAnswer('둘째 질문? 답 2')
    expect(fake.last('POST /ask')?.body).toEqual({ question: '둘째 질문?', instead_of: id(1) })

    await act(() => router.navigate(-1))
    await seeAnswer('첫째 질문? 답 3')
    expect(await box()).toHaveValue('첫째 질문?')
    expect(fake.last('POST /ask')?.body).toEqual({ question: '첫째 질문?' })

    // A finished answer is still there after the way back and forth.
    await act(() => router.navigate(1))
    await seeAnswer('둘째 질문? 답 2')
    expect(fake.count('POST /ask')).toBe(3)
  })

  it('the same question asked by hand once more is answered from the posts as they are now', async () => {
    const { router } = renderApp({ path: '/ask' })
    const askIt = async () => {
      const input = await box()
      await userEvent.clear(input)
      await userEvent.type(input, '같은 질문?{Enter}')
    }
    await askIt()
    await screen.findByRole('region', { name: ASK.foundTitle })
    // Not while the answer is on its way: it would only take longer.
    await askIt()
    await userEvent.click(screen.getByRole('button', { name: '물어보기' }))
    expect(fake.count('POST /ask')).toBe(1)
    fake.set(`GET /ask/answers/${id(1)}`, { body: answer({ text: '같은 질문? 답 1[1]' }) })
    for (const n of [1, 2, 3]) {
      if (n > 1) await askIt()
      await seeAnswer(`같은 질문? 답 ${n}`)
      // The post somebody went to was that of the answer before: number 1 of this one may be another.
      expect(document.querySelector('.is-picked')).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: ASK.goSource(1) }))
    }
    expect(fake.calls.filter((c) => c.path === '/ask').map((c) => c.body)).toEqual(Array(3).fill({ question: '같은 질문?' }))
    // One step back leaves the question: asking it again added no pages.
    await act(() => router.navigate(-1))
    expect(await screen.findByText(ASK.lead(8))).toBeInTheDocument()
  })

  it('an answer that cannot be read any more, or that was left alone, is asked anew', async () => {
    const { router } = renderApp({ path: ask('첫째 질문?') })
    await screen.findByRole('region', { name: ASK.foundTitle })
    // Left for another page while it is written, and asked again there: nobody has looked on since.
    await act(() => router.navigate('/ask'))
    await userEvent.type(await box(), '첫째 질문?{Enter}')
    await seeAnswer('첫째 질문? 답 2')
    expect(fake.last('POST /ask')?.body).toEqual({ question: '첫째 질문?', instead_of: id(1) })
    fake.set('POST /ask', { status: 202, body: answer({ id: id(5), state: 'READING', result: null, text: '' }) })
    fake.set(`GET /ask/answers/${id(5)}`, { status: 404, body: errorBody('A13_ANSWER_GONE', 'x') })
    await userEvent.type(await box(), '{Enter}')
    expect(await screen.findByText('이 답은 더 이상 없습니다. 다시 물어봐 주세요.')).toBeInTheDocument()
    fake.set('POST /ask', { status: 202, body: answer({ id: id(6) }) })
    await userEvent.type(await box(), '{Enter}')
    expect(await screen.findByText(ASK.care)).toBeInTheDocument()
  })

  it('an example, the sidebar and the post list ask anew, too', async () => {
    fake.set(SIDEBAR_RECENT_KEY, { body: { items: [{ id: POST, title: '여행', trashed: false }], next_cursor: null } })
    fake.set('GET /posts', { body: { items: [], next_cursor: null } })
    fake.set('GET /categories', { body: { items: [], next_cursor: null } })
    fake.set('GET /tags', { body: { items: [], next_cursor: null } })
    const { router } = renderApp({ path: ask('첫째 질문?') })
    await waitFor(() => expect(fake.count('POST /ask')).toBe(1))
    for (const n of [2, 3]) {
      await act(() => router.navigate('/ask'))
      await userEvent.click(await screen.findByRole('link', { name: ASK.examples[0]('여행') }))
      await seeAnswer(`답 ${n}`)
    }
    const field = screen.getByRole('searchbox', { name: '글 검색' })
    await userEvent.type(field, '떡볶이')
    for (const n of [4, 5]) {
      await userEvent.click(field)
      await userEvent.click(within(field.closest('form') as HTMLElement).getByRole('button', { name: ASK.title }))
      await seeAnswer(`떡볶이 답 ${n}`)
    }
    await act(() => router.navigate(`/posts?q=${encodeURIComponent('떡볶이')}`))
    await userEvent.click(await screen.findByRole('link', { name: `${ASK.title}: ‘떡볶이’` }))
    await seeAnswer('떡볶이 답 6')
  })

  it('a second Enter while the question is being sent does not ask twice', async () => {
    let send: (() => void) | undefined
    fake.set('POST /ask', async () => {
      await new Promise<void>((resolve) => (send = resolve))
      return { status: 202, body: answer() }
    })
    renderApp({ path: '/ask' })
    await userEvent.type(await box(), `${Q}{Enter}`)
    await waitFor(() => expect(send).toBeDefined())
    await userEvent.type(await box(), '{Enter}{Enter}')
    act(() => send?.())
    expect(await screen.findByText(ASK.care)).toBeInTheDocument()
    expect(fake.count('POST /ask')).toBe(1)
  })

  it('waits for the posts that are just being read instead of having them read twice', async () => {
    let done: (() => void) | undefined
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

  it('what was opened under one answer is closed under the next', async () => {
    const { router } = renderApp({ path: ask('첫째 질문?') })
    await screen.findByRole('region', { name: ASK.foundTitle })
    await act(() => router.navigate(ask('둘째 질문?')))
    const open = async () => (await screen.findByText(ASK.others(1))).closest('details') as HTMLDetailsElement
    await act(() => router.navigate(ask('셋째 질문?')))
    ;(await open()).open = true
    await act(() => router.navigate(-1))
    await seeAnswer('둘째 질문?')
    expect((await open()).open).toBe(false)
  })

  it('nothing of the questions is left for the next user of this tab', async () => {
    fake.set('POST /auth/logout', { status: 204 })
    const { queryClient } = renderApp({ path: ask('첫째 질문?') })
    await screen.findByRole('region', { name: ASK.foundTitle })
    const kept = () => queryClient.getQueryCache().findAll({ queryKey: ['a13'] })
    expect(kept()).not.toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: '로그아웃' }))
    await waitFor(() => expect(kept()).toHaveLength(0))
  })

  it('a question from the address is cut to what the server accepts', async () => {
    renderApp({ path: ask('😀'.repeat(150) + ' ' + '가'.repeat(150)) })
    await waitFor(() => expect(fake.count('POST /ask')).toBe(1))
    const { question } = fake.last('POST /ask')!.body as { question: string }
    expect([...question]).toHaveLength(200)
    expect(question.endsWith('가')).toBe(true)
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
    expect(await screen.findByText(ASK.care)).toBeInTheDocument()
    expect(router.state.location.pathname + router.state.location.search).toBe(ask(Q))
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
    await waitFor(() => expect(router.state.location.search).toBe(`?q=${encodeURIComponent('떡볶이')}`))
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

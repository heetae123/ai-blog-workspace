// From the first page of the lab to a RAG that answers (B02 10.5): three questions, the comparison, a name, on.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { errorBody, installFakeApi, renderApp, type Handler } from '../../../../test/harness'
import { profile, ragApi, ragsWith } from '../../fakeRags'
import type { AskRags } from '../../rags'
import { ASK } from '../../text'
import { reloadSeen } from '../seen'
import { forgetMarks } from '../tune/data'
import { labApi, OFF } from '../tune/fake'
import { PARTS, reloadRecipe, START, type Recipe } from '../tune/recipe'
import type { LabAnswer } from './useLabAnswer'

const MEANING = profile(1, '뜻도 보는 RAG')
const DRAFT = profile(2, '넉넉히 읽는 RAG', { ...START, pick: { ...START.pick, pieces: 8 } }, false)
const like = (more: { [K in keyof Recipe]?: Partial<Recipe[K]> }) => Object.fromEntries(Object.entries(START).map(([k, v]) => [k, { ...v, ...more[k as keyof Recipe] }])) as Recipe
const put = (recipe: Recipe) => {
  sessionStorage.setItem('aibw.lab.recipe', JSON.stringify(recipe))
  reloadRecipe()
}
const kept = () => JSON.parse(sessionStorage.getItem('aibw.lab.recipe') ?? 'null') as Recipe | null

const clients: QueryClient[] = []
let api = installFakeApi({})
async function open(path: string, rags: AskRags = ragsWith(), extra: Record<string, Handler> = {}) {
  api = installFakeApi(labApi({ 'POST /ask/ready': { body: { posts: 9, ai: 'READY', model: 'gemma4:e4b-it-qat' } }, ...ragApi(rags), ...extra }))
  const app = renderApp({ path })
  clients.push(app.queryClient)
  await screen.findByRole('heading', { level: 1 }, { timeout: 10_000 })
  return { ...app, at: () => app.router.state.location.pathname }
}
const title = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name }, { timeout: 10_000 })
const big = () => document.querySelector('[data-lab-next]') as HTMLElement
const settled = () => waitFor(() => expect(document.querySelector('.lab [role="status"]:not(.sr-only), .lab .state-loading, .lab [aria-busy="true"]')).toBeNull(), { timeout: 10_000 })
const bodies = <T,>(method: string, path: string) => api.calls.filter((c) => c.method === method && c.path === path).map((c) => c.body as T)
const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  reloadRecipe()
  reloadSeen()
  forgetMarks()
})
afterEach(() => clients.splice(0).forEach((client) => client.clear()))

describe('a RAG of one’s own', () => {
  it('TS-49 is made and turned on with six presses of the big button, and nothing answers in another way before', async () => {
    const { at } = await open('/lab')
    const way = ['/lab/make/1', '/lab/make/2', '/lab/make/3', '/lab/compare', '/lab/save']
    for (const path of way) {
      await waitFor(() => expect(big()).toBeInTheDocument())
      const before = screen.getByRole('heading', { level: 1 }).textContent
      await userEvent.click(big())
      // The address changes a moment before the screen does.
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe(before))
      expect(at()).toBe(path)
      await settled()
      if (path === '/lab/make/2') fireEvent.change(screen.getByRole('slider'), { target: { value: '40' } })
    }
    expect(api.calls.filter((c) => c.path === '/ask/setting' || (c.method === 'POST' && c.path === '/ask/rags'))).toEqual([])
    expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('뜻도 보는 RAG')
    expect(row('중요하게 볼 것')).toHaveTextContent('낱말 60 · 뜻 40')
    await userEvent.click(big())
    await title('켰어요')
    expect(bodies('POST', '/ask/rags')).toEqual([{ name: '뜻도 보는 RAG', recipe: like({ meaning: { share: 40 } }), turn_on: true }])
    expect(at()).toBe('/lab/on')
    // The next one begins anew.
    expect(kept()).toEqual(START)
    await userEvent.click(big())
    expect(await screen.findByRole('button', { name: ASK.changeRag('뜻도 보는 RAG') })).toBeInTheDocument()
  }, 60_000)

  it('the slider puts the pieces in order without asking the server each time', async () => {
    await open('/lab/make/2')
    await settled()
    const before = api.count('POST /ask/lab/try')
    const firsts = [0, 40, 100].map((value) => {
      fireEvent.change(screen.getByRole('slider'), { target: { value: String(value) } })
      return document.querySelector('.lab-rank--first')!.textContent!
    })
    expect(firsts[0]).toMatch(/100점/)
    expect(new Set(firsts).size).toBeGreaterThan(1)
    expect(api.count('POST /ask/lab/try')).toBe(before)
    expect(kept()!.meaning.share).toBe(100)
  })

  it('what was begun is not thrown away without a word', async () => {
    put(like({ cut: { longest: 150 } }))
    const { at } = await open('/lab/make')
    await title('만들던 RAG가 있어요')
    await userEvent.click(screen.getByRole('button', { name: '이어서 하기: 글 자르기' }))
    await waitFor(() => expect(at()).toBe('/lab/make/1'))
    expect(await screen.findByRole('radio', { name: /^짧게/ })).toBeChecked()
  })

  it('… or it is begun from the start, when that is wanted', async () => {
    put(like({ cut: { longest: 150 } }))
    const { at } = await open('/lab/make')
    await userEvent.click(await screen.findByRole('button', { name: '처음부터 새로 만들기' }))
    await waitFor(() => expect(at()).toBe('/lab/make/1'))
    expect(await screen.findByRole('radio', { name: /^보통/ })).toBeChecked()
  })

  it('the way through all the settings leads here as well, and keeps its own steps', async () => {
    put(like({ words: { repeat: 2 } }))
    sessionStorage.setItem('aibw.lab.seen.tune', JSON.stringify(PARTS.map((part) => `${part}/end`)))
    reloadSeen()
    const { at } = await open('/lab/tune/end')
    await waitFor(() => expect(big()).toHaveTextContent('이 값으로 RAG 만들기'))
    await userEvent.click(big())
    await waitFor(() => expect(at()).toBe('/lab/compare'))
    const steps = within(await screen.findByRole('navigation', { name: '새 RAG 만들기' }))
    expect(steps.getAllByRole('link').map((a) => a.textContent)).toEqual(expect.arrayContaining(['낱말 점수 확인함', 'AI가 답하기 확인함', '견줘 보기', '이름 짓고 켜기']))
    await waitFor(() => expect(screen.getByRole('link', { name: '다시 조절하기' })).toHaveAttribute('href', '/lab/tune/end'))
  })

  it('an address that is none leads to the first question', async () => {
    const { at } = await open('/lab/make/9')
    await waitFor(() => expect(at()).toBe('/lab/make/1'))
  })
})

const answered = (id: string, recipe: Recipe, more: Partial<LabAnswer> = {}): LabAnswer => ({ id, question: 'q', source: 'mine', state: 'DONE', result: 'ANSWERED', text: '집에서 공놀이를 합니다.[1]', trouble: null, seconds: 2, model: 'gemma4:e4b-it-qat', read: recipe.pick.pieces, best: { name: '강아지 콩이 돌보기', text: '비가 오는 날에는 집에서 공놀이를 합니다.' }, ...more }) as LabAnswer

describe('the comparison', () => {
  const NEW = like({ pick: { pieces: 8 } })
  const ask = async (question = '비 오는 날엔?') => {
    const box = await screen.findByRole('textbox', { name: '질문' })
    await userEvent.clear(box)
    await userEvent.type(box, `${question}{Enter}`)
  }

  it('asks the one in use first, then the new one, and stores neither', async () => {
    put(NEW)
    let isFirstDone = false
    await open('/lab/compare', ragsWith([MEANING], { chosen: MEANING.id }), {
      'POST /ask/lab/answer': ({ body }) => {
        const { recipe } = body as { recipe: Recipe }
        const isNew = recipe.pick.pieces === 8
        return { status: 202, body: answered(isNew ? 'new' : 'old', recipe, isNew ? {} : { state: 'WRITING', result: null, text: '집에서', seconds: null }) }
      },
      'GET /ask/lab/answers/old': () => ({ body: answered('old', MEANING.recipe, isFirstDone ? {} : { state: 'WRITING', result: null, text: '집에서', seconds: null }) }),
      'GET /ask/lab/answers/new': { body: answered('new', NEW) },
    })
    await ask()
    const old = await screen.findByRole('region', { name: `지금 쓰는 것: ${MEANING.name}` })
    const made = screen.getByRole('region', { name: '방금 만든 것: 새 RAG' })
    expect(await within(old).findByText('집에서')).toBeInTheDocument()
    expect(made).toHaveTextContent('앞의 답이 끝나면 이어서 답해요…')
    expect(bodies('POST', '/ask/lab/answer')).toEqual([{ question: '비 오는 날엔?', recipe: MEANING.recipe }])
    isFirstDone = true
    await waitFor(() => expect(made).toHaveTextContent('조각 8개를 읽고 2초 만에 답했어요'))
    expect(old).toHaveTextContent('조각 5개를 읽고')
    // The marks of the sources belong to a conversation: here they would lead nowhere.
    expect(within(made).getByText('집에서 공놀이를 합니다.')).toBeInTheDocument()
    expect(bodies('POST', '/ask/lab/answer')).toEqual([{ question: '비 오는 날엔?', recipe: MEANING.recipe }, { question: '비 오는 날엔?', recipe: NEW }])
    expect(api.count('POST /ask')).toBe(0)
  })

  it('asks anew after somebody was on another page, and tells which posts it leaves out', async () => {
    put(NEW)
    let n = 0
    const { router } = await open('/lab/compare', ragsWith(), {
      'POST /ask/lab/answer': ({ body }) => ({ status: 202, body: answered(`a${(n += 1)}`, (body as { recipe: Recipe }).recipe, { left_out: 7, text: `답 ${n}` }) }),
      ...Object.fromEntries([1, 2, 3, 4].map((i) => [`GET /ask/lab/answers/a${i}`, { body: answered(`a${i}`, NEW, { left_out: 7, text: `답 ${i}` }) }])),
    })
    await ask()
    expect(await screen.findByText('답 2')).toBeInTheDocument()
    expect(screen.getByText('오래된 글 7편은 빼고, 최근 것만으로 견줘요.')).toBeInTheDocument()
    await router.navigate('/lab')
    await screen.findByRole('switch', { name: '내 글로 답하기' })
    await router.navigate('/lab/compare')
    await ask()
    // The AI may have been switched on meanwhile: the answer of before is not the one of now.
    expect(await screen.findByText('답 4')).toBeInTheDocument()
    expect(bodies('POST', '/ask/lab/answer')).toHaveLength(4)
  })

  it('one that cannot answer does not hold up the other, and the way goes on', async () => {
    put(NEW)
    await open('/lab/compare', ragsWith(), {
      'POST /ask/lab/answer': ({ body }) => ((body as { recipe: Recipe }).recipe.pick.pieces === 8 ? { status: 202, body: answered('new', NEW, { result: 'NOT_IN_POSTS', text: '' }) } : OFF),
      'GET /ask/lab/answers/new': { body: answered('new', NEW, { result: 'NOT_IN_POSTS', text: '' }) },
    })
    await ask()
    expect(within(await screen.findByRole('region', { name: /^지금 쓰는 것/ })).getByRole('alert')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('region', { name: /^방금 만든 것/ })).toHaveTextContent(ASK.notFoundTitle))
    expect(big()).toHaveTextContent('이걸로 할래요')
  })

  it.each([
    [150, '13개를 덜 맞혔어요.'],
    [1000, '5개를 더 맞혔어요.'],
    [400, '똑같이 맞혔어요.'],
  ])('says honestly what the marks say (%i letters)', async (longest, words) => {
    put(like({ cut: { longest }, pick: { pieces: 8 } }))
    await open('/lab/compare')
    expect(await screen.findByText(words)).toBeInTheDocument()
  })

  it('the marks that failed can be tried again, and are not needed', async () => {
    put(NEW)
    await open('/lab/compare', ragsWith(), { 'POST /ask/lab/exam': OFF })
    expect(await screen.findByText(/채점을 끝내지 못했어요/)).toBeInTheDocument()
    expect(big()).toHaveAttribute('href', '/lab/save')
  })

  it('one that is there already is not made once more', async () => {
    put(MEANING.recipe)
    await open('/lab/compare', ragsWith([MEANING]))
    await title(`이미 있는 ‘${MEANING.name}’ 그대로예요`)
    expect(screen.getByRole('link', { name: '그 RAG 보기' })).toHaveAttribute('href', `/lab/rags/${MEANING.id}`)
    expect(big()).toHaveTextContent('값 바꿔 보기')
  })
})

describe('the name', () => {
  const NEW = like({ pick: { pieces: 8 } })
  const field = () => screen.findByRole('textbox', { name: '이름' })

  it('that is taken is said at the field, and what was typed stays', async () => {
    put(NEW)
    await open('/lab/save', ragsWith([MEANING]))
    const name = await field()
    await userEvent.clear(name)
    expect(screen.getByRole('alert')).toHaveTextContent('이름을 적어 주세요.')
    await userEvent.click(big())
    expect(api.count('POST /ask/rags')).toBe(0)
    await userEvent.type(name, MEANING.name)
    await userEvent.click(big())
    await waitFor(() => expect(name).toHaveAccessibleDescription(/이미 있는 이름/))
    expect(name).toHaveFocus()
    expect(name).toHaveValue(MEANING.name)
    await userEvent.type(name, ' 둘째')
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(big())
    await title('켰어요')
  })

  it('only kept: it waits for the approval and answers nothing', async () => {
    put(NEW)
    const { at } = await open('/lab/save')
    await field()
    await userEvent.click(screen.getByRole('button', { name: '저장만 하기' }))
    await waitFor(() => expect(at()).toBe('/lab'))
    expect(await screen.findByText('승인 전')).toBeInTheDocument()
    expect(bodies<{ turn_on: boolean }>('POST', '/ask/rags')[0].turn_on).toBe(false)
    expect(screen.getByRole('link', { name: /^기본 RAG/ })).toHaveTextContent('사용 중')
  })

  it('what could not be kept is not lost', async () => {
    put(NEW)
    const { at } = await open('/lab/save', ragsWith(), { 'POST /ask/rags': { status: 500, body: errorBody('INTERNAL_ERROR', 'x') } })
    await field()
    await userEvent.click(big())
    expect(await screen.findByRole('alert')).toHaveTextContent('저장하지 못했어요.')
    expect(at()).toBe('/lab/save')
    expect(kept()).toEqual(NEW)
  })

  it('there are ten at most: which to delete can be chosen, and what was made stays', async () => {
    put(NEW)
    const ten = Array.from({ length: 10 }, (_, i) => profile(i + 1, `RAG ${i + 1}`, like({ cut: { longest: 450 + i * 50 } })))
    await open('/lab/save', ragsWith(ten))
    await title('RAG는 10개까지 만들 수 있어요')
    await userEvent.click(big())
    expect(await screen.findByText(/쓰지 않는 것을 지우면/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /새 RAG 만들기/ })).toBeNull()
    expect(kept()).toEqual(NEW)
  })

  it('… and that is said before any question is answered', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => profile(i + 1, `RAG ${i + 1}`, like({ cut: { longest: 450 + i * 50 } })))
    for (const path of ['/lab/make', '/lab/make/2']) {
      const { unmount } = await open(path, ragsWith(ten))
      await title('RAG는 10개까지 만들 수 있어요')
      expect(big()).toHaveAttribute('href', '/lab')
      unmount()
    }
  })
})

describe('one RAG', () => {
  it('that is just being turned on is not shown as if it answered already', async () => {
    let fail = () => {}
    await open(`/lab/rags/${MEANING.id}`, ragsWith([MEANING]), {
      'PUT /ask/setting': async () => {
        await new Promise<void>((go) => (fail = go))
        return { status: 500, body: errorBody('INTERNAL_ERROR', 'x') }
      },
    })
    const button = await screen.findByRole('button', { name: '이 RAG로 답하기' })
    await userEvent.click(button)
    expect(await screen.findByRole('button', { name: '켜는 중…' })).toBe(button)
    expect(screen.queryByRole('link', { name: '물어보러 가기' })).toBeNull()
    fail()
    expect(await screen.findByRole('alert')).toHaveTextContent('켜지 못했어요.')
    expect(button).toHaveFocus()
  })

  it('that was deleted in another window is gone here, too', async () => {
    const gone = { status: 404, body: errorBody('NOT_FOUND', '찾을 수 없습니다.') }
    const { at } = await open(`/lab/rags/${MEANING.id}`, ragsWith([MEANING]), { [`DELETE /ask/rags/${MEANING.id}`]: gone })
    await userEvent.click(await screen.findByRole('button', { name: '지우기' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '지우기' }))
    await waitFor(() => expect(at()).toBe('/lab'))
    await screen.findByRole('link', { name: /^기본 RAG/ })
    expect(screen.queryByText(MEANING.name)).toBeNull()
  })

  it('… and says so when something else was wanted of it', async () => {
    const gone = { status: 404, body: errorBody('NOT_FOUND', '찾을 수 없습니다.') }
    await open(`/lab/rags/${DRAFT.id}`, ragsWith([DRAFT]), { [`PATCH /ask/rags/${DRAFT.id}`]: gone })
    const button = await screen.findByRole('button', { name: '승인하고 켜기' })
    api.set('GET /ask/rags', { body: ragsWith() })
    await userEvent.click(button)
    await title('이 RAG는 이제 없어요')
  })

  it('a name has nothing to do with what went wrong before', async () => {
    await open(`/lab/rags/${DRAFT.id}`, ragsWith([DRAFT]), { [`PATCH /ask/rags/${DRAFT.id}`]: { status: 500, body: errorBody('INTERNAL_ERROR', 'x') } })
    await userEvent.click(await screen.findByRole('button', { name: '승인하고 켜기' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('켜지 못했어요.')
    await userEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('textbox', { name: '새 이름' })).toBeValid()
  })

  it('asks before what was begun is thrown away for its values', async () => {
    const begun = like({ cut: { longest: 150 } })
    put(begun)
    const { at } = await open(`/lab/rags/${MEANING.id}`, ragsWith([MEANING]))
    const button = await screen.findByRole('button', { name: '이 값에서 새로 만들기' })
    await userEvent.click(button)
    const window = await screen.findByRole('dialog', { name: '만들던 RAG가 있어요' })
    expect(kept()).toEqual(begun)
    await userEvent.click(within(window).getByRole('button', { name: '이 값에서 새로 만들기' }))
    await waitFor(() => expect(at()).toBe('/lab/make/1'))
    expect(kept()).toEqual(MEANING.recipe)
  })

  it('is approved and turned on in one', async () => {
    await open(`/lab/rags/${DRAFT.id}`, ragsWith([DRAFT]))
    expect(await screen.findByText('승인 전')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '승인하고 켜기' }))
    await title('켰어요')
    expect(bodies('PATCH', `/ask/rags/${DRAFT.id}`)).toEqual([{ turn_on: true }])
    expect(screen.getByText(DRAFT.name)).toBeInTheDocument()
  })

  it('that was approved is chosen, and the answers are turned on again with it', async () => {
    await open(`/lab/rags/${MEANING.id}`, ragsWith([MEANING], { with_posts: false }))
    await userEvent.click(await screen.findByRole('button', { name: '이 RAG로 답하기' }))
    await title('켰어요')
    expect(bodies('PUT', '/ask/setting')).toEqual([{ with_posts: true, chosen: MEANING.id }])
  })

  it('gets another name; the values stay as they are', async () => {
    await open(`/lab/rags/${MEANING.id}`, ragsWith([MEANING, DRAFT]))
    await userEvent.click(await screen.findByRole('button', { name: '이름 바꾸기' }))
    const field = screen.getByRole('textbox', { name: '새 이름' })
    await userEvent.clear(field)
    await userEvent.type(field, `${DRAFT.name}{Enter}`)
    expect(await screen.findByRole('alert')).toHaveTextContent('이미 있는 이름')
    await userEvent.clear(field)
    await userEvent.type(field, '콩이 RAG{Enter}')
    await title('콩이 RAG')
    expect(bodies('PATCH', `/ask/rags/${MEANING.id}`).at(-1)).toEqual({ name: '콩이 RAG' })
    await waitFor(() => expect(screen.getByRole('button', { name: '이름 바꾸기' })).toHaveFocus())
  })

  it('is deleted only after a question; when it was in use the basic one answers', async () => {
    const { at } = await open(`/lab/rags/${MEANING.id}`, ragsWith([MEANING], { chosen: MEANING.id }))
    await userEvent.click(await screen.findByRole('button', { name: '지우기' }))
    const window = screen.getByRole('dialog')
    expect(window).toHaveTextContent('지우면 기본 RAG로 답합니다.')
    await userEvent.click(within(window).getByRole('button', { name: '그대로 두기' }))
    expect(api.count(`DELETE /ask/rags/${MEANING.id}`)).toBe(0)
    await userEvent.click(screen.getByRole('button', { name: '지우기' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '지우기' }))
    await waitFor(() => expect(at()).toBe('/lab'))
    expect(await screen.findByRole('link', { name: /^기본 RAG/ })).toHaveTextContent('사용 중')
    expect(screen.queryByText(MEANING.name)).toBeNull()
  })

  it('the basic one has no name to change and cannot be deleted', async () => {
    await open('/lab/rags/basic', ragsWith([MEANING], { chosen: MEANING.id }))
    expect(await screen.findByRole('button', { name: '이 RAG로 답하기' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '이름 바꾸기' })).toBeNull()
    expect(screen.queryByRole('button', { name: '지우기' })).toBeNull()
  })

  it('is where the next one can begin', async () => {
    const { at } = await open(`/lab/rags/${MEANING.id}`, ragsWith([MEANING]))
    await userEvent.click(await screen.findByRole('button', { name: '이 값에서 새로 만들기' }))
    await waitFor(() => expect(at()).toBe('/lab/make/1'))
    expect(kept()).toEqual(MEANING.recipe)
  })

  it('that is not there any more says so', async () => {
    await open('/lab/rags/nothing', ragsWith())
    await title('이 RAG는 이제 없어요')
    expect(screen.getByRole('link', { name: '‹ RAG 실험실' })).toBeInTheDocument()
  })
})

describe('the first page of the lab', () => {
  it('tells which one answers, turns it off, and puts it back when that fails', async () => {
    await open('/lab', ragsWith([MEANING], { chosen: MEANING.id }))
    const one = await screen.findByRole('switch', { name: '내 글로 답하기' })
    expect(screen.getByRole('link', { name: new RegExp(`^${MEANING.name}`) })).toHaveTextContent('사용 중')
    await userEvent.click(one)
    expect(await screen.findByText(/지금은 내 글을 보지 않고/)).toBeInTheDocument()
    expect(screen.queryByText('사용 중')).toBeNull()
    expect(bodies('PUT', '/ask/setting')).toEqual([{ with_posts: false, chosen: MEANING.id }])
    api.set('PUT /ask/setting', { status: 500, body: errorBody('INTERNAL_ERROR', 'x') })
    await waitFor(() => expect(one).not.toHaveAttribute('aria-disabled', 'true'))
    await userEvent.click(one)
    expect(await screen.findByRole('alert')).toHaveTextContent('바꾸지 못해서 원래대로 두었어요.')
    await waitFor(() => expect(one).not.toBeChecked())
  })

  it('has nothing to say about the marks when they cannot be had', async () => {
    await open('/lab', ragsWith([MEANING]), { 'POST /ask/lab/exam': OFF })
    await screen.findByRole('link', { name: /^기본 RAG/ })
    await waitFor(() => expect(screen.queryByText('채점하는 중…')).toBeNull())
    expect(screen.getByRole('link', { name: /새 RAG 만들기/ })).toBeInTheDocument()
  })

  it('turned off there is nothing to be glad about', async () => {
    const { at } = await open('/lab/on', ragsWith([], { with_posts: false }))
    await waitFor(() => expect(at()).toBe('/lab'))
  })
})

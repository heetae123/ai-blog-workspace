// The settings as steps (B02 8.5): one thing on a screen, a big button that confirms it, and an honest word on what a
// change does. The server is the one of fake.ts.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { installFakeApi, renderApp } from '../../../../test/harness'
import { askKeys } from '../../../../shared/ask'
import { reloadSeen } from '../seen'
import mine from '../testdata/try-mine.json'
import nothing from '../testdata/try-nothing.json'
import { forgetMarks } from './data'
import { examFor, labApi, OFF, tryFor } from './fake'
import { PARTS, reloadRecipe, START, type Recipe } from './recipe'
import { SIDES, type Side } from './views'

const RECIPE = 'aibw.lab.recipe'
const kept = () => JSON.parse(sessionStorage.getItem(RECIPE) ?? 'null') as Recipe | null
const put = (recipe: Partial<Recipe>) => {
  sessionStorage.setItem(RECIPE, JSON.stringify({ ...START, ...recipe }))
  reloadRecipe()
}
const title = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name }, { timeout: 10_000 })
const big = () => document.querySelector('[data-lab-next]') as HTMLElement
const shown = () => (document.querySelector('.lab-kicker')?.textContent ?? '') + document.querySelector('.lab h1')!.textContent!
/** Presses the big button and waits for the next screen: the address changes a moment before it. */
const goOn = async () => {
  const before = shown()
  await userEvent.click(big())
  await waitFor(() => expect(shown()).not.toBe(before))
}
const steps = () => screen.getByRole('navigation', { name: 'RAG 만들기' })
const settled = () => waitFor(() => expect(document.querySelector('.lab [role="status"], .lab .state-loading, .lab [aria-busy="true"]')).toBeNull(), { timeout: 10_000 })

let api = installFakeApi({})
const open = async (path: string) => {
  const app = renderApp({ path })
  await screen.findByRole('heading', { level: 1 }, { timeout: 10_000 })
  const at = () => app.router.state.location.pathname
  return { ...app, at }
}
const triesOf = () => api.calls.filter((c) => c.path === '/ask/lab/try').map((c) => c.body as { question?: string; recipe: Recipe })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  reloadRecipe()
  reloadSeen()
  forgetMarks()
  api = installFakeApi(labApi())
})

describe('the way through the five parts', () => {
  it('leads to the end by the big button only, changes nothing and never wakes the AI', async () => {
    const { at } = await open('/lab/tune')
    expect(big()).toHaveTextContent('시작하기')
    for (const part of PARTS) {
      for (const look of [1, 2, 3]) {
        await goOn()
        expect(at()).toBe(`/lab/tune/${part}/${look}`)
        await settled()
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
        expect(big()).toBeInTheDocument()
      }
    }
    await userEvent.click(big())
    await title('다섯 단계를 모두 확인했어요')
    expect(within(steps()).getAllByText('확인함', { exact: false })).toHaveLength(5)
    expect(within(steps()).getAllByText('그대로')).toHaveLength(5)
    expect(await screen.findByText('90문제 중 80개')).toBeInTheDocument()
    expect(kept()).toBeNull()
    expect(api.count('POST /ask')).toBe(0)
    // Nothing was changed, so there is nothing to make a RAG of.
    expect(big()).toHaveTextContent('실험실로 가기')
    expect(big()).toHaveAttribute('href', '/lab')
    await userEvent.click(screen.getByRole('link', { name: '‹ 처음 화면' }))
    await waitFor(() => expect(at()).toBe('/lab/tune'))
    expect(big()).toHaveTextContent('모두 확인한 화면 열기')
  }, 60_000)

  it('goes back one small step at a time, also into the part before', async () => {
    const { at } = await open('/lab/tune/words/2')
    for (const before of ['/lab/tune/words/1', '/lab/tune/cut/3', '/lab/tune/cut/2', '/lab/tune/cut/1', '/lab/tune']) {
      await userEvent.click(screen.getByRole('link', { name: '이전' }))
      await waitFor(() => expect(at()).toBe(before))
    }
  })

  it('begins where it was left, and from the start when that is wanted', async () => {
    put({ cut: { ...START.cut, longest: 1000 } })
    const { at } = await open('/lab/tune/cut/3')
    await title('바꾸니 더 잘 찾아요')
    await userEvent.click(big())
    await waitFor(() => expect(at()).toBe('/lab/tune/words/1'))
    await userEvent.click(within(steps()).getByRole('link', { name: '‹ 처음 화면' }))
    expect(big()).toHaveTextContent('이어서 하기: 낱말 점수')
    expect(screen.getByText('1,000자')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '처음부터 다시' }))
    expect(big()).toHaveTextContent('시작하기')
    expect(kept()).toEqual(START)
  })

  it('leads to a screen that there is from an address that names none', async () => {
    for (const [wrong, right] of [
      ['/lab/tune/nothing', '/lab/tune'],
      ['/lab/tune/constructor', '/lab/tune'],
      ['/lab/tune/cut', '/lab/tune/cut/1'],
      ['/lab/tune/cut/9', '/lab/tune/cut/1'],
      ['/lab/tune/cut/more', '/lab/tune'],
      ['/lab/tune/cut/why/0', '/lab/tune/cut/why/1'],
    ]) {
      const { at, unmount } = await open(wrong)
      expect(at(), wrong).toBe(right)
      unmount()
    }
  }, 40_000)

  it('gives the focus to the title of the next screen', async () => {
    // As the browser does it after a first step inside of the workspace.
    window.history.replaceState({ idx: 1 }, '')
    await open('/lab/tune/cut/1')
    big().focus()
    await userEvent.keyboard('{Enter}')
    expect(await title('얼마나 길게 자를까요?')).toHaveFocus()
    window.history.replaceState(null, '')
  })

  it('takes a double click for one press', async () => {
    const { at } = await open('/lab/tune/cut/1')
    await userEvent.dblClick(big())
    await title('얼마나 길게 자를까요?')
    expect(at()).toBe('/lab/tune/cut/2')
  })
})

describe('choosing', () => {
  it('shows the pieces of the chosen card, and keeps it on the next screens and after loading anew', async () => {
    const { unmount } = await open('/lab/tune/cut/2')
    expect(await screen.findByText('2조각')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^보통/ })).toBeChecked()
    await userEvent.click(screen.getByRole('radio', { name: /^짧게/ }))
    expect(await screen.findByText('기본 값으로는 2조각')).toBeInTheDocument()
    expect(kept()!.cut.longest).toBe(150)
    unmount()
    reloadRecipe()
    await open('/lab/tune/cut/2')
    expect(screen.getByRole('radio', { name: /^짧게/ })).toBeChecked()
  })

  it('makes a card of a value that was set by its number, and takes it back', async () => {
    await open('/lab/tune/cut/knobs/1')
    fireEvent.change(await screen.findByRole('slider', { name: '조각의 최대 길이' }), { target: { value: '300' } })
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '300자')
    await userEvent.click(within(screen.getByRole('navigation', { name: '글 자르기 · 숫자로 직접 정하기' })).getByRole('link', { name: '‹ 글 자르기' }))
    expect(await screen.findByRole('radio', { name: /^직접 정한 값\s*300자/ })).toBeChecked()
    await userEvent.click(screen.getByRole('link', { name: /^숫자로 직접 정하기/ }))
    await userEvent.click(await screen.findByRole('button', { name: '기본 값(400자)으로 되돌리기' }))
    expect(kept()).toEqual(START)
  })

  it('ignores what was kept wrongly', async () => {
    sessionStorage.setItem(RECIPE, JSON.stringify({ cut: { longest: 7, where: 'nowhere', overlap: 2 }, words: null, other: 1 }))
    reloadRecipe()
    await open('/lab/tune/cut/2')
    await waitFor(() => expect(triesOf()[0].recipe).toEqual({ ...START, cut: { ...START.cut, overlap: 2 } }))
  })

  it('has one request under way while a slider moves, and then asks for the last value', async () => {
    const waiting: (() => void)[] = []
    api.set('POST /ask/lab/try', async ({ body }) => {
      await new Promise<void>((go) => waiting.push(go))
      return { body: tryFor(body as never) }
    })
    await open('/lab/tune/cut/knobs/1')
    await waitFor(() => expect(waiting).toHaveLength(1))
    const slider = screen.getByRole('slider', { name: '조각의 최대 길이' })
    for (const value of [350, 300, 250, 200]) fireEvent.change(slider, { target: { value: String(value) } })
    expect(waiting).toHaveLength(1)
    await act(async () => waiting[0]())
    await waitFor(() => expect(waiting).toHaveLength(2))
    await act(async () => waiting[1]())
    await settled()
    expect(triesOf().map((c) => c.recipe.cut.longest)).toEqual([400, 200])
  })

  it('puts the piece with the answer first when the meaning counts', async () => {
    await open('/lab/tune/meaning/2')
    expect(await screen.findByText(/행기는 김포공항에서/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '바꾸면' })).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: /^뜻도 조금/ }))
    expect(await screen.findByText('진짜 답이 1등으로 올라왔어요.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '바꾸면' })).toBeInTheDocument()
  })
})

describe('trying it out', () => {
  it('compares the three cards as long as nothing was changed', async () => {
    await open('/lab/tune/cut/3')
    await title('기본 값은 90개 가운데 80개를 맞혀요')
    for (const right of [67, 80, 85]) expect(screen.getByRole('img', { name: `90개 가운데 ${right}개` })).toBeInTheDocument()
    expect(screen.getByText('‘길게’ 카드가 5개를 더 맞혀요.')).toBeInTheDocument()
  })

  it('says that a worse value is worse, and takes it back with the big button', async () => {
    put({ cut: { ...START.cut, longest: 150 } })
    const { at } = await open('/lab/tune/cut/3')
    await title('바꾸니 더 못 찾아요')
    expect(screen.getByText('13개를 덜 맞혔어요.')).toBeInTheDocument()
    expect(big()).toHaveTextContent('400자로 되돌리고 다음')
    await userEvent.click(big())
    await waitFor(() => expect(at()).toBe('/lab/tune/words/1'))
    expect(kept()).toEqual(START)
    expect(within(steps()).getByText('그대로')).toBeInTheDocument()
  })

  it('keeps a worse value when that is wanted, and tells it in the list', async () => {
    put({ cut: { ...START.cut, longest: 150 } })
    const { at } = await open('/lab/tune/cut/3')
    await title('바꾸니 더 못 찾아요')
    await userEvent.click(screen.getByRole('link', { name: '150자로 계속하기' }))
    await waitFor(() => expect(at()).toBe('/lab/tune/words/1'))
    expect(kept()!.cut.longest).toBe(150)
    expect(within(steps()).getByText('150자')).toBeInTheDocument()
    // The next part is judged by itself: what was chosen before is on both sides.
    act(() => put({ cut: { ...START.cut, longest: 150 }, words: { ...START.words, repeat: 3 } }))
  })

  it('calls a small difference luck, and compares a part only with itself', async () => {
    put({ cut: { ...START.cut, longest: 150 }, words: { ...START.words, repeat: 3 } })
    await open('/lab/tune/words/3')
    await title('바꿔도 비슷하게 찾아요')
    expect(screen.getByText('바꾸기 전 · 조금 더 주기')).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: '90개 가운데 67개' })).toHaveLength(2)
    expect(big()).toHaveTextContent('다음: 뜻 점수')
  })

  it('counts how often a free answer begins right', async () => {
    put({ answer: { ...START.answer, freedom: 1.5 } })
    const { at } = await open('/lab/tune/answer/3')
    await title('자유롭게 하니 가끔 틀리게 시작해요')
    expect(screen.getByRole('img', { name: '100개 가운데 95개' })).toBeInTheDocument()
    await userEvent.click(big())
    await waitFor(() => expect(at()).toBe('/lab/tune/end'))
    expect(kept()).toEqual(START)
  })

  it('has all values in one table at the end, and takes all of them back at once', async () => {
    put({ cut: { ...START.cut, longest: 150 }, pick: { ...START.pick, pieces: 3 } })
    await open('/lab/tune/end')
    await title('아직 확인하지 않은 단계가 있어요')
    expect(big()).toHaveTextContent('이어서 하기: 글 자르기')
    expect(screen.getByRole('row', { name: /글 자르기 한 조각에 150자까지/ })).toBeInTheDocument()
    expect(await screen.findByText('기본 값은 80개 · 더 못 찾아요')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: /^어느 것이 도움이 됐나요/ }))
    await title('채점이 바뀐 문제는 1개예요')
    await userEvent.click(big())
    await title('하나만 처음 값으로 되돌려 봤어요')
    expect(await screen.findByText('되돌리는 편이 나아요')).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /AI에게 줄 조각/ })).toHaveTextContent('별 차이가 없어요')
    await userEvent.click(big())
    await userEvent.click(await screen.findByRole('link', { name: '모두 처음 값으로' }))
    expect(kept()).toEqual(START)
    expect(await screen.findByText('90문제 중 80개')).toBeInTheDocument()
  }, 30_000)
})

describe('when something is missing', () => {
  it('says that the lab is off, lets one go on and choose all the same, and tries again', async () => {
    api.set('POST /ask/lab/try', OFF)
    api.set('POST /ask/lab/exam', OFF)
    await open('/lab/tune/cut/2')
    expect(await screen.findByText('지금은 실험할 수 없어요. 글쓰기와 저장, 발행은 그대로 됩니다.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: /^길게/ }))
    expect(kept()!.cut.longest).toBe(1000)
    await userEvent.click(big())
    expect(await screen.findByText('채점을 끝내지 못했어요. 시험하지 않고 넘어가도 됩니다.')).toBeInTheDocument()
    expect(big()).toHaveTextContent('다음: 낱말 점수')
    api.set('POST /ask/lab/exam', ({ body }) => ({ body: examFor((body as { recipes: Recipe[] }).recipes) }))
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    await title('바꾸니 더 잘 찾아요')
  })

  it('does not say that nothing has changed when it is not known', async () => {
    api.set('POST /ask/lab/try', OFF)
    put({ meaning: { share: 40, numbers: 24 } })
    await open('/lab/tune/meaning/2')
    expect((await screen.findAllByText(/지금은 실험할 수 없어요/)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/1등이 그대로/)).toBeNull()
  })

  it('shows how the AI answers without any server', async () => {
    api.set('POST /ask/lab/try', OFF)
    await open('/lab/tune/answer/1')
    expect(screen.getByText('99.1%')).toBeInTheDocument()
  })

  it('has something to say on every screen when no word of the question is in the texts', async () => {
    api.set('POST /ask/lab/try', { body: nothing })
    for (const part of ['words', 'meaning', 'pick'] as const) {
      const { unmount } = await open(`/lab/tune/${part}/1`)
      await settled()
      expect((document.querySelector('.lab-show') as HTMLElement).textContent!.length, part).toBeGreaterThan(20)
      expect(screen.getByText(/“zzz qqq”/)).toBeInTheDocument()
      unmount()
    }
  }, 30_000)

  it('tells whose texts these are, also with a text that has no title', async () => {
    api.set('POST /ask/lab/try', { body: { ...mine, left_out: 12 } })
    await open('/lab/tune/cut/1')
    expect(await screen.findByRole('heading', { name: '제목 없는 글' })).toBeInTheDocument()
    expect(screen.getByText(/내 글 2편으로 계산한 진짜 숫자예요/)).toHaveTextContent('오래된 글 12편은 빼고')
  })

  it('takes the question that was asked last, and another one that is typed here', async () => {
    const talk = { id: '7a1b0c2d-1111-4111-8111-0000000000c1', title: '물은 얼마나 줘?', created_at: '2026-12-01T00:00:00Z', last_asked_at: '2026-12-01T00:00:00Z' }
    api.set('GET /ask/conversations', { body: { items: [talk], next_cursor: null } })
    const { queryClient } = await open('/lab/tune/words/1')
    expect(await screen.findByText('“물은 얼마나 줘?”')).toBeInTheDocument()
    // Whatever is done with the conversations (askKeys.talks) makes it look again: this one may have been deleted.
    const last = queryClient.getQueryCache().find({ queryKey: ['a13', 'talks', 'last question'] })
    void queryClient.invalidateQueries({ queryKey: askKeys.talks, refetchType: 'none' })
    expect(last?.state.isInvalidated).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: '다른 질문으로' }))
    const box = screen.getByRole('textbox', { name: '다른 질문' })
    expect(box).toHaveFocus()
    await userEvent.type(box, '  귀는 언제 닦아?{Enter}')
    expect(await screen.findByText('“귀는 언제 닦아?”')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다른 질문으로' })).toHaveFocus()
    expect([...new Set(triesOf().map((c) => c.question))]).toEqual(['물은 얼마나 줘?', '귀는 언제 닦아?'])
  })
})

// ---- the ways aside ----

/** What a written calculation gives: "15.5 ÷ (1 + 0.5)", "ln(1 + 10.333)", "0.5154의 1.429제곱". Undefined for one in words. */
function worked(text: string): number | undefined {
  const sum = text.replaceAll(',', '').replace(/([\d.]+)의 ([\d.]+)제곱/, '($1)**($2)').replaceAll('−', '-').replaceAll('×', '*').replaceAll('÷', '/').replaceAll('ln(', 'Math.log(')
  if (/[^\d\s.()+\-*/]/.test(sum.replaceAll('Math.log', ''))) return undefined
  return Number(new Function(`return ${sum}`)())
}
const numberIn = (text: string) => Number(text.replaceAll('−', '-').replaceAll(',', '').match(/-?[\d.]+/)![0]) / (text.includes('%') ? 100 : 1)

const WAYS: [string, Side, string][] = [
  ['cut', 'why', 'cut/2'],
  ['cut', 'knobs', 'cut/3'],
  ['cut', 'marks', 'cut/3'],
  ['words', 'why', 'words/2'],
  ['words', 'knobs', 'words/3'],
  ['words', 'marks', 'words/3'],
  ['meaning', 'why', 'meaning/2'],
  ['meaning', 'more', 'meaning/2'],
  ['meaning', 'knobs', 'meaning/3'],
  ['meaning', 'marks', 'meaning/3'],
  ['pick', 'why', 'pick/2'],
  ['pick', 'knobs', 'pick/3'],
  ['pick', 'marks', 'pick/3'],
  ['answer', 'why', 'answer/2'],
  ['answer', 'more', 'answer/2'],
  ['answer', 'marks', 'answer/3'],
  ['answer', 'knobs', 'answer/3'],
]
describe.each([
  ['with the values in use', {}],
  ['with changed values', { cut: { ...START.cut, longest: 200 }, meaning: { share: 40, numbers: 24 }, pick: { ...START.pick, variety: 30, pieces: 3 }, answer: { ...START.answer, freedom: 1.2 } }],
] as [string, Partial<Recipe>][])('the ways aside %s', (_, recipe) => {
  it.each(WAYS)('%s/%s leads back to the step, its pictures are described and its calculations work out', async (part, side, end) => {
    put(recipe)
    const { at } = await open(`/lab/tune/${part}/${side}/1`)
    expect(document.querySelector('.lab-rail-head')!.textContent).toContain(' · ')
    let checked = 0
    for (let look = 1; at() === `/lab/tune/${part}/${side}/${look}`; look++) {
      await settled()
      const page = document.querySelector('.lab') as HTMLElement
      const where = `${at()}: ${page.querySelector('h1')!.textContent}`
      for (const picture of page.querySelectorAll('svg')) {
        if (picture.closest('[aria-hidden="true"]')) continue
        expect(picture.getAttribute('role'), where).toBe('img')
        expect(picture.getAttribute('aria-label')?.length, where).toBeGreaterThan(5)
      }
      for (const range of page.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
        expect(range.getAttribute('aria-valuetext'), where).toBeTruthy()
        expect(range.labels?.[0]?.textContent, where).toBeTruthy()
      }
      for (const line of page.querySelectorAll('.lab-step')) {
        const calc = line.querySelector('.lab-nums')!.textContent!
        const value = worked(calc)
        if (value === undefined) continue
        const shown = numberIn(line.querySelector('b')!.textContent!)
        // What is written has three digits, so the last one may differ.
        expect(Math.abs(value - shown), `${where}: ${calc} is ${value}, not ${shown}`).toBeLessThanOrEqual(0.0026 + Math.abs(shown) * 0.001)
        checked++
      }
      expect(page.textContent, where).not.toMatch(/NaN|undefined|Infinity|null/)
      await goOn()
    }
    expect(at()).toBe(`/lab/tune/${end}`)
    if (['words/why', 'meaning/why', 'meaning/more', 'pick/why', 'answer/more'].includes(`${part}/${side}`)) expect(checked).toBeGreaterThan(1)
  }, 40_000)
})

it('has a name for every way aside', () => {
  for (const [, side] of WAYS) expect(SIDES[side]).toBeTruthy()
})

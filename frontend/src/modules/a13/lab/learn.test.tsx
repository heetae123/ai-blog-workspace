// The screens of "배우기" (B02 phase 1) as a row of small screens: TS-05 the shown numbers work out, TS-06 the controls
// recalculate, TS-07 the way through them, TS-09 keyboard and descriptions. The engine is checked in engine.test.ts.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeApi, loggedInApi, renderApp } from '../../../test/harness'
import { reloadSeen } from './seen'
import { STEPS } from './steps'

// The 100 other starts of 16-7 take seconds; two show the same screen.
vi.mock('./seeds', () => ({ SEEDS: 2 }))

type App = ReturnType<typeof renderApp>

const LEARN = '/lab/learn/'
const bigButton = () => document.querySelector('[data-lab-next]') as HTMLAnchorElement
const where = (app: App) => app.router.state.location.pathname

/** Waits until the screen of an address is drawn: its big button then leads away from it. */
async function arrive(app: App, address: string) {
  await waitFor(
    () => {
      expect(where(app)).toBe(address)
      expect(document.querySelector('.lab h1')).not.toBeNull()
      expect(bigButton().getAttribute('href')).not.toBe(address)
    },
    { timeout: 15_000 },
  )
}
/** Opens the app at a screen, given as "step/n". */
async function open(look: string) {
  const app = renderApp({ path: LEARN + look })
  await arrive(app, LEARN + look)
  return app
}
/** Goes to another screen by its address, as typing it does. */
async function go(app: App, look: string) {
  await act(() => app.router.navigate(LEARN + look))
  await arrive(app, LEARN + look)
}
async function press(app: App, element: Element, look: string) {
  await userEvent.click(element)
  await arrive(app, LEARN + look)
}
const next = (app: App, look: string) => press(app, bigButton(), look)
const back = (app: App, look: string) => press(app, screen.getByRole('link', { name: '이전' }), look)

const rail = () => within(screen.getByRole('navigation', { name: '신경망 배우기' }))
// The mark is read as "확인함" before a screen and after a chapter; jsdom drops the space between the two.
const marked = (name: string) => new RegExp(`^확인함\\s*${name}$`)
const chapterMarked = /^신경망 들여다보기\s*확인함$/
const slider = (name: string | RegExp) => screen.getByRole('slider', { name })
const move = (name: string | RegExp, value: number) => fireEvent.change(slider(name), { target: { value: String(value) } })
const select = (name: string) => screen.getByRole('combobox', { name })
const choose = (name: string, value: number | string) => userEvent.selectOptions(select(name), String(value))
const textOf = (selector: string) => document.querySelector(selector)?.textContent ?? ''
const said = () => textOf('.lab-say')
/** The numbers written in a text, in order; the screens write a true minus sign. */
const numbers = (text: string) => (text.replaceAll('−', '-').replaceAll(',', '').match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
/** The lines of a shown calculation: what is done, the calculation, and what comes out. */
const lines = () =>
  [...document.querySelectorAll('.lab-step')].map((line) => ({
    calc: numbers(line.querySelector('.lab-nums')!.textContent!),
    result: numbers(line.querySelector('b')!.textContent!)[0],
  }))
const cellsOf = (row: Element) => [...row.querySelectorAll('td')].map((cell) => numbers(cell.textContent!)[0])

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  reloadSeen()
  window.history.replaceState(null, '')
  installFakeApi(loggedInApi())
})
afterEach(() => {
  vi.unstubAllGlobals()
})

/** Pictures are described, sliders and lists are named, buttons say what they do, and there is one title. */
function expectAccessible(address: string) {
  const page = document.querySelector('.page.lab') as HTMLElement
  for (const picture of page.querySelectorAll('svg')) {
    if (picture.closest('[aria-hidden="true"]')) continue
    expect(picture.getAttribute('role'), address).toBe('img')
    expect(picture.getAttribute('aria-label')?.length, address).toBeGreaterThan(20)
  }
  for (const range of page.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
    expect(range.getAttribute('aria-valuetext'), address).toBeTruthy()
    expect(range.labels?.[0]?.textContent, address).toBeTruthy()
  }
  for (const list of page.querySelectorAll('select')) expect(list.labels?.[0]?.textContent, address).toBeTruthy()
  for (const button of page.querySelectorAll('button')) expect(button.textContent?.trim(), address).toBeTruthy()
  const titles = document.querySelectorAll('h1')
  expect(titles, address).toHaveLength(1)
  expect(titles[0].textContent?.trim(), address).toBeTruthy()
}

describe('the way through the screens (TS-07, TS-09)', () => {
  it('leads from the first screen to the end by the big button only, every screen accessible', async () => {
    const app = renderApp({ path: '/lab/learn' })
    await arrive(app, `${LEARN}network/1`)
    const visited: string[] = []
    while (where(app).startsWith(LEARN)) {
      const address = where(app)
      expect(visited, 'no address comes twice').not.toContain(address)
      visited.push(address)
      // A picture that is still being calculated is checked when it is there.
      await waitFor(() => expect(document.querySelector('.lab-working'), address).toBeNull(), { timeout: 60_000 })
      expectAccessible(address)
      const to = bigButton().getAttribute('href')!
      await userEvent.click(bigButton())
      if (to.startsWith(LEARN)) await arrive(app, to)
      else await waitFor(() => expect(where(app)).toBe(to))
    }
    expect(where(app)).toBe('/lab')

    const steps = visited.map((address) => address.split('/')[3])
    expect([...new Set(steps)]).toEqual(STEPS)
    // The screens of a step stand together and count from 1.
    const expected = STEPS.flatMap((step) => Array.from({ length: steps.filter((s) => s === step).length }, (_, i) => `${LEARN}${step}/${i + 1}`))
    expect(visited).toEqual(expected)
  }, 300_000)

  it.each([
    ['/lab/learn', 'network/1'],
    ['/lab/learn/loss', 'loss/1'],
    ['/lab/learn/loss/last', 'loss/3'],
    ['/lab/learn/loss/2', 'loss/2'],
    ['/lab/learn/loss/9', 'loss/1'],
    ['/lab/learn/loss/0', 'loss/1'],
    ['/lab/learn/loss/abc', 'loss/1'],
    ['/lab/learn/nothing', 'network/1'],
    ['/lab/learn/nothing/2', 'network/1'],
  ])('opens %s as %s', async (address, look) => {
    const app = renderApp({ path: address })
    await arrive(app, LEARN + look)
  })

  it('sends the old 3D scene of learning to these screens', async () => {
    // The page of the scenes asks about the screen as soon as it is loaded, which jsdom cannot answer by itself.
    vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    const app = renderApp({ path: '/ask/how/learn' })
    await arrive(app, `${LEARN}network/1`)
  })

  it('goes back by the grey button, into the step before, and by the browser', async () => {
    const app = await open('network/1')
    expect(screen.queryByRole('link', { name: '이전' })).not.toBeInTheDocument()
    await next(app, 'network/2')
    await next(app, 'wire/1')
    await back(app, 'network/2')
    await back(app, 'network/1')
    await act(() => app.router.navigate(-1))
    await arrive(app, `${LEARN}network/2`)
  })

  it('keeps a check mark at what was confirmed, also after loading anew, and opens it again', async () => {
    const app = await open('network/1')
    expect(rail().queryByRole('link', { name: /확인함/ })).not.toBeInTheDocument()
    await next(app, 'network/2')
    expect(rail().getByRole('link', { name: marked('그림 보기') })).toBeInTheDocument()
    await next(app, 'wire/1')
    expect(rail().getByRole('link', { name: chapterMarked })).toBeInTheDocument()
    expect(rail().getByRole('link', { name: '배우는 방법' })).toBeInTheDocument()

    app.unmount()
    reloadSeen()
    const again = await open('ways/1')
    expect(rail().getByRole('link', { name: chapterMarked })).toBeInTheDocument()
    // The wire was only looked at, not confirmed.
    expect(rail().getByRole('link', { name: '전선 바꿔 보기' })).toBeInTheDocument()
    await press(again, rail().getByRole('link', { name: chapterMarked }), 'network/1')
    expect(rail().getByRole('link', { name: marked('연습 전과 뒤') })).toBeInTheDocument()
  })

  it('switches between the steps of a chapter in the list, and leads up', async () => {
    const app = await open('why/1')
    expect(rail().getByRole('link', { name: '모이는 이유' })).toHaveAttribute('aria-current', 'true')
    await press(app, rail().getByRole('link', { name: '걸어온 길' }), 'path/1')
    expect(rail().getByRole('link', { name: '걸어온 길' })).toHaveAttribute('aria-current', 'true')
    await userEvent.click(screen.getByRole('link', { name: '‹ RAG 실험실' }))
    await waitFor(() => expect(where(app)).toBe('/lab'))
  })
})

describe('what was moved stays on the way to the next screen and back', () => {
  it('keeps the rounds, the wire, the speed and the pushed wire', async () => {
    const app = await open('network/2')
    move('연습한 횟수', 7)
    await back(app, 'network/1')
    await next(app, 'network/2')
    expect(slider('연습한 횟수')).toHaveValue('7')

    await go(app, 'wire/1')
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1.5' } })
    await next(app, 'wire/2')
    expect(screen.getByRole('slider')).toHaveValue('1.5')
    await back(app, 'wire/1')
    expect(screen.getByRole('slider')).toHaveValue('1.5')

    await go(app, 'ways/1')
    move('배우는 속도', 4)
    await next(app, 'ways/2')
    expect(slider('배우는 속도')).toHaveValue('4')
    await back(app, 'ways/1')
    expect(slider('배우는 속도')).toHaveValue('4')

    await go(app, 'slope/3')
    move(/전선 밀어 보기/, 2)
    await next(app, 'slope/4')
    expect(slider(/전선 밀어 보기/)).toHaveValue('2')
    await back(app, 'slope/3')
    expect(slider(/전선 밀어 보기/)).toHaveValue('2')
  }, 60_000)

  it('keeps the chosen experiment, word and words to compare', async () => {
    const app = await open('swap/1')
    await userEvent.click(screen.getByRole('radio', { name: /정답을 마구 뒤섞기/ }))
    await next(app, 'swap/2')
    await back(app, 'swap/1')
    expect(screen.getByRole('radio', { name: /정답을 마구 뒤섞기/ })).toBeChecked()

    await go(app, 'word/1')
    await choose('낱말 고르기', 8)
    await next(app, 'word/2')
    await back(app, 'word/1')
    expect(select('낱말 고르기')).toHaveValue('8')

    await go(app, 'f-likeness/1')
    await choose('기준 낱말', 0)
    await next(app, 'f-likeness/2')
    await back(app, 'f-likeness/1')
    expect(select('기준 낱말')).toHaveValue('0')
  }, 60_000)
})

describe('the controls calculate again (TS-06)', () => {
  it('shows the network before and after the rounds', async () => {
    await open('network/2')
    expect(textOf('.lab-blank')).toBe('먹는다')
    move('연습한 횟수', 0)
    expect(textOf('.lab-blank')).not.toBe('먹는다')
    expect(screen.getByRole('heading', { name: '지금: 아직 연습 전' })).toBeInTheDocument()
    // Who asked for less motion gets the end of the replay at once.
    vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true }))
    await userEvent.click(screen.getByRole('button', { name: '▶ 처음부터 연습시키기' }))
    expect(textOf('.lab-blank')).toBe('먹는다')
  })

  it('changes one wire, and says only what has happened to the answer', async () => {
    await open('wire/1')
    const knob = screen.getByRole('slider') as HTMLInputElement
    expect(said()).toContain('틀려졌어요')
    const changed = knob.value
    fireEvent.change(knob, { target: { value: knob.max } })
    expect(said()).not.toContain('틀려졌어요')
    expect(said()).toContain('답은 그대로')
    await userEvent.click(screen.getByRole('button', { name: '처음 값으로' }))
    expect(said()).toContain('지금은 배운 그대로예요')
    expect(knob.value).not.toBe(changed)

    await userEvent.click(screen.getByRole('button', { name: '다른 전선 고르기' }))
    await userEvent.selectOptions(select('낱말'), '버스')
    expect(slider(/^버스 → \d+번 칸$/)).toBeInTheDocument()
  })

  it('trains again for another speed and another number of cells', async () => {
    const app = await open('ways/2')
    const scores = () => textOf('.lab-scores')
    const first = scores()
    expect(first).not.toContain('내 값')
    // Too fast never settles: a range, not one number that would differ from browser to browser.
    expect(first).toMatch(/0\.1 알맞음105개/)
    expect(first).toMatch(/1\.0 너무 빠름\d+~\d+개/)
    move('배우는 속도', 0)
    expect(scores()).toContain('0.01 느림')
    expect(scores()).not.toContain('내 값')
    move('배우는 속도', 4)
    await screen.findByText('내 값 0.2', { selector: '.lab-scores span' })

    await go(app, 'ways/3')
    const three = scores()
    expect(three).toContain('3칸 (내 값)')
    move('가운데 칸의 수', 6)
    await screen.findByText('6칸 (내 값)', { selector: '.lab-scores span' })
    expect(scores()).not.toBe(three)
    move('가운데 칸의 수', 12)
    await waitFor(() => expect(scores()).not.toContain('내 값'))
    expect(scores()).toContain('12칸 (처음 값)')
  }, 60_000)

  it('draws another map for each of the three experiments', async () => {
    const app = await open('swap/1')
    const other = () => screen.getAllByRole('img', { name: /의 낱말 지도/ })[1].innerHTML
    const seen = [other()]
    for (const name of [/사료가 나오는 문제 빼기/, /정답을 마구 뒤섞기/]) {
      await userEvent.click(screen.getByRole('radio', { name }))
      seen.push(other())
    }
    expect(new Set(seen).size).toBe(3)
    await next(app, 'swap/2')
    expect(await screen.findByText('2번 중 2', {}, { timeout: 30_000 })).toBeInTheDocument()
  }, 60_000)

  it('pushes a wire and takes the slope where it is', async () => {
    await open('slope/4')
    const shown = () => lines().map((line) => line.result)
    const first = shown()
    expect(said()).toContain('‘증거’에서 본 표')
    move(/전선 밀어 보기/, 2)
    expect(shown()).not.toEqual(first)
    expect(said()).not.toContain('‘증거’에서 본 표')
    await userEvent.click(screen.getByRole('button', { name: '처음 자리로' }))
    expect(shown()).toEqual(first)
  })

  it('takes another step for another speed', async () => {
    const app = await open('f-update/2')
    const before = textOf('.lab-parts')
    await go(app, 'f-update/3')
    const after = textOf('.lab-parts')
    move('배우는 속도 η', 6)
    expect(textOf('.lab-parts')).not.toBe(after)
    await go(app, 'f-update/2')
    expect(textOf('.lab-parts')).not.toBe(before)
  })

  it('keeps the chosen problem from formula step to formula step', async () => {
    const app = await open('f-cell/1')
    await choose('문제 고르기', 20)
    await choose('가운데 칸 고르기', 7)
    await next(app, 'f-cell/2')
    await next(app, 'f-cell/3')
    await next(app, 'f-chance/1')
    expect(select('문제 고르기')).toHaveValue('20')
    await press(app, rail().getByRole('link', { name: '기울기 식' }), 'f-gradient/1')
    expect(select('문제 고르기')).toHaveValue('20')
    expect(select('가운데 칸 고르기')).toHaveValue('7')
  }, 60_000)
})

describe('the shown calculations work out with the shown digits (TS-05)', () => {
  // The last written digit may differ by one, which the screens say.
  const near = (a: number, b: number, unit = 0.001) => expect(Math.abs(a - b), `${a} against ${b}`).toBeLessThanOrEqual(unit * 1.5 + 1e-9)
  const PICKS = [
    [0, 0],
    [17, 5],
    [58, 11],
  ]
  /** Chooses a problem (and a cell) on the first screen of a formula step. */
  async function pick(app: App, step: string, problem: number, cell?: number) {
    await go(app, `${step}/1`)
    await choose('문제 고르기', problem)
    if (cell !== undefined) await choose('가운데 칸 고르기', cell)
  }

  it('adds up a place on the map', async () => {
    const app = await open('calc/1')
    const row = (name: string) => cellsOf(within(screen.getByRole('table')).getByRole('row', { name: new RegExp(`^${name}`) }))
    const times = row('곱하는 수')
    expect(times).toHaveLength(12)
    const sums = ['고치기 전', '고친 뒤'].map((name) => [name, row(name).reduce((s, v, k) => s + v * times[k], 0)] as const)
    await next(app, 'calc/2')
    for (const [name, sum] of sums) {
      const shown = numbers(screen.getByRole('group', { name }).querySelector('.lab-result')!.textContent!)[0]
      expect(Math.abs(sum - shown), `${sum} against ${shown}`).toBeLessThan(0.0025)
    }
  })

  it('measures a slope from two shown losses and takes a step against it', async () => {
    const app = await open('slope/3')
    for (const value of [null, -3, 0.5, 2.25]) {
      await go(app, 'slope/3')
      if (value !== null) move(/전선 밀어 보기/, value)
      const [before, after, slope] = lines()
      const [upper, lower, by] = slope.calc
      expect([upper, lower]).toEqual([after.result, before.result])
      near((upper - lower) / by, slope.result)
      // Where the reader arrives, pushing and the formula give the very same digits.
      if (value === null) expect(numbers(said())).toEqual([slope.result])
      if (value === null) expect(said()).toContain('똑같아요')

      await next(app, 'slope/4')
      const [now, times, step] = lines()
      const [rate, formula] = times.calc
      near(rate * formula, times.result)
      near(now.result - rate * formula, step.result)
    }
  }, 60_000)

  it('works out a middle cell', async () => {
    const app = await open('f-cell/1')
    for (const [problem, cell] of PICKS) {
      await pick(app, 'f-cell', problem, cell)
      await go(app, 'f-cell/2')
      const [add, half, base] = lines()
      near(add.calc[0] + add.calc[1], add.result)
      near((half.calc[0] + half.calc[1]) / half.calc[2], half.result)
      near(base.calc[0] + base.calc[1], base.result)
      await go(app, 'f-cell/3')
      const [before, squeezed] = numbers(screen.getByRole('heading', { level: 2 }).textContent!)
      expect(before).toBe(base.result)
      near(Math.tanh(before), squeezed)
    }
  }, 60_000)

  it('turns the scores into chances', async () => {
    const app = await open('f-chance/1')
    for (const [problem] of PICKS) {
      await pick(app, 'f-chance', problem)
      // The score: the two strongest cells, then all of them together.
      await go(app, 'f-chance/2')
      const [one, two, , total] = lines()
      for (const line of [one, two]) near(line.calc.at(-2)! * line.calc.at(-1)!, line.result)
      near(total.calc.reduce((sum, v) => sum + v, 0), total.result)
      await go(app, 'f-chance/3')
      for (const line of [...document.querySelectorAll('.lab-table--chance tbody tr')].slice(0, 4)) {
        const [z, power, under, percent] = cellsOf(line)
        near(Math.exp(z), power, 0.001 * Math.max(1, power))
        near((power / under) * 100, percent, 0.1)
      }
    }
  }, 60_000)

  it('takes the loss out of the chance', async () => {
    await open('f-loss/3')
    for (const line of screen.getByRole('table').querySelectorAll('tbody tr')) {
      const [p, ln, loss] = cellsOf(line)
      expect(ln + loss).toBeCloseTo(0, 9)
      if (p > 2) near(-Math.log(p / 100), loss, 0.03)
    }
  })

  it('multiplies the three pieces of the slope', async () => {
    const app = await open('f-gradient/1')
    for (const [problem, cell] of PICKS) {
      await pick(app, 'f-gradient', problem, cell)
      await go(app, 'f-gradient/3')
      const [gathered, squeeze, half, slope] = [...document.querySelectorAll('.lab-part strong')].map((e) => numbers(e.textContent!)[0])
      near(gathered * squeeze * half, slope)
    }
  }, 60_000)

  it('corrects the two wires', async () => {
    const app = await open('f-update/1')
    for (const [problem, cell] of PICKS) {
      await pick(app, 'f-update', problem, cell)
      await go(app, 'f-update/2')
      const cards = [...document.querySelectorAll('.lab-part')]
      expect(cards).toHaveLength(2)
      for (const card of cards) {
        const [from, rate, slope] = numbers(card.querySelector('.lab-nums')!.textContent!)
        near(from - rate * slope, numbers(card.querySelector('strong')!.textContent!)[0])
      }
    }
  }, 60_000)

  it('divides for the likeness', async () => {
    const app = await open('f-likeness/1')
    // The calculation is written out for the first word to compare with; choose another one too.
    for (const other of [null, 11]) {
      await go(app, 'f-likeness/1')
      if (other !== null) await choose('견줄 낱말 1', other)
      await go(app, 'f-likeness/3')
      const [dot, lengths, divided] = lines()
      expect(divided.calc).toEqual([dot.result, lengths.result])
      near(dot.result / lengths.result, divided.result)
    }
  })

  it('multiplies the two lengths of the likeness with the written digits', async () => {
    await open('f-likeness/3')
    const [, lengths] = lines()
    near(lengths.calc[0] * lengths.calc[1], lengths.result, 0.01)
  })
})

describe('the keyboard (TS-09)', () => {
  // The title takes the focus only after a step in the history; the test router does not write it as the browser does.
  const asInBrowser = () => window.history.replaceState({ idx: 1 }, '')
  const enter = async (app: App, button: HTMLElement, look: string) => {
    button.focus()
    await userEvent.keyboard('{Enter}')
    await arrive(app, LEARN + look)
  }
  const title = () => screen.getByRole('heading', { level: 1 })

  it('moves the focus to the title of the next screen, inside a step and into the next one', async () => {
    const app = await open('network/1')
    asInBrowser()
    await enter(app, bigButton(), 'network/2')
    expect(title()).toHaveFocus()
    await enter(app, bigButton(), 'wire/1')
    await waitFor(() => expect(title()).toHaveFocus())
  })

  it('moves the focus to the title when going back inside a step', async () => {
    const app = await open('network/2')
    asInBrowser()
    await enter(app, screen.getByRole('link', { name: '이전' }), 'network/1')
    expect(title()).toHaveFocus()
  })

  it('moves the focus to the title when going back into the step before', async () => {
    const app = await open('wire/1')
    asInBrowser()
    await enter(app, screen.getByRole('link', { name: '이전' }), 'network/2')
    expect(title()).toHaveFocus()
  })
})

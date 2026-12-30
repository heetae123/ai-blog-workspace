import { expect, test, type Page } from '@playwright/test'
import { compose } from './global-setup'
import { Api, apiPost, textDoc, uuid } from './support/api'
import { who } from './support/env'
import { uiLogin } from './support/ui'

/**
 * A13 (contract 22), "내 글에 물어보기". With Ollama on this computer the AI writes the answer; without it, as in CI, the
 * sentence is quoted from the post. Both have to lead to the same place, so nothing here depends on the words of the AI.
 */
const ANSWER_MS = 90_000 // an AI that was asleep takes its time

type Answer = { id: string; conversation_id: string; state: string; result: string | null; sources: { post_id: string; text: string }[] }

async function ask(api: Api, question: string, talk?: string): Promise<Answer> {
  const asked = await api.post('/ask', { question, ...(talk && { conversation_id: talk }) })
  expect(asked.status(), await asked.text()).toBe(202)
  let answer: Answer = await asked.json()
  await expect
    .poll(
      async () => {
        // Just after the service has come back one of the server's processes may still not ask it (contract 22.8).
        const read = await api.get(`/ask/answers/${answer.id}`)
        if (read.status() === 503) return 'NOT_YET'
        answer = await read.json()
        return answer.state
      },
      { timeout: ANSWER_MS, intervals: [400] },
    )
    .toBe('DONE')
  return answer
}

/** Whether there is an AI here, as the server sees it. In CI there is none, and the page has other words then. */
async function hasAi(api: Api): Promise<boolean> {
  let ai = ''
  await expect
    .poll(
      async () => {
        const read = await api.post('/ask/ready', {})
        if (read.ok()) ai = (await read.json()).ai
        return ai
      },
      { timeout: 40_000, intervals: [500] },
    )
    .not.toBe('')
  expect(['READY', 'WAKING', 'OFF', 'NO_MODEL']).toContain(ai)
  return ai === 'READY' || ai === 'WAKING'
}

const textsOf = (answer: Answer) => answer.sources.map((source) => source.text).join('\n')

const howLink = (page: Page) => page.getByRole('link', { name: '어떻게 찾았는지 보기' })
const answers = (page: Page) => page.getByRole('group', { name: 'AI의 답' })

test('홈에서 물어보고, 근거와 찾은 과정을 보고, 이어서 묻고, 다시 열고, 지운다', async ({ page }, info) => {
  const me = who(info, 'USER')
  const api = await Api.login(me)
  await apiPost(api, '부엌 정리', '유리병은 부엌 둘째 서랍에 넣습니다.', '행주는 매일 삶습니다.')
  await apiPost(api, '화분 돌보기', '화분에는 일주일에 한 번 물을 줍니다.')
  const ai = await hasAi(api)
  await api.dispose()

  const violations: string[] = []
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text())
  })
  let asked = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/ask') asked += 1
  })
  const shot = (name: string) => page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/${name}.png` })

  await uiLogin(page, me)
  await page.goto('/')
  await page.getByRole('textbox', { name: '내 글에 물어볼 질문' }).fill('유리병은 어디에 넣어?')
  await page.getByRole('textbox', { name: '내 글에 물어볼 질문' }).press('Enter')
  await expect(page).toHaveURL(/\/ask\?c=/, { timeout: 40_000 })
  const talk = page.url()
  await expect(howLink(page)).toBeVisible({ timeout: ANSWER_MS })
  await page.getByRole('button', { name: /^\d번 부엌 정리/ }).first().click()
  await expect(page.getByRole('group', { name: /^\d번 부엌 정리/ })).toContainText('유리병은 부엌 둘째 서랍에 넣습니다.')
  await shot('ask-journey-answer')

  // How it was found: five screens, one after the other, with the answer that there already is.
  await howLink(page).click()
  await expect(page).toHaveURL(/\/lab\/how\/1\?q=/)
  const back = page.getByRole('link', { name: '답으로 돌아가기' })
  const looks = ['글을 작은 조각으로 잘라 둬요', '질문과 같은 낱말이 있는지 견줘요', '점수가 높은 조각만 골라요', '고른 조각과 질문을 AI에게 건네요', ai ? 'AI가 읽고 새 문장으로 답해요' : 'AI를 쓸 수 없어서 글의 문장을 옮겼어요']
  for (const [i, name] of looks.entries()) {
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible({ timeout: 30_000 })
    await expect(page).toHaveURL(new RegExp(`/lab/how/${i + 1}\\?q=`))
    if (i === 1) await expect(page.locator('.lab').getByText('유리병은 어디에 넣어?').first()).toBeVisible({ timeout: 30_000 })
    if (i < 4) await page.locator('[data-lab-next]').click()
  }
  await shot('ask-journey-how')
  await back.click()
  await expect(page).toHaveURL(talk)
  await expect(answers(page)).toHaveCount(1)
  expect(asked, '돌아왔을 때 다시 묻지 않는다').toBe(1)

  // It goes on below, and is still there after the page has been loaded anew.
  const box = page.getByRole('textbox', { name: '내 글에 물어볼 질문' })
  await box.fill('그럼 화분에는 물을 얼마나 자주 줘?')
  await box.press('Enter')
  await expect(howLink(page)).toHaveCount(2, { timeout: ANSWER_MS })
  await expect(answers(page).last().getByRole('button', { name: /^\d번 화분 돌보기/ }).first()).toBeVisible()
  await expect(page).toHaveURL(talk)
  await shot('ask-journey-talk')
  const before = await answers(page).allInnerTexts()
  await page.reload()
  await expect(answers(page)).toHaveCount(2)
  expect(await answers(page).allInnerTexts()).toEqual(before)
  expect(asked).toBe(2)

  // The list has it by its first question. Deleted, it is gone, also at its address.
  await page.goto('/ask')
  const list = page.getByRole('complementary', { name: '지난 대화' })
  await list.getByRole('link', { name: /유리병은 어디에 넣어\?/ }).click()
  await expect(answers(page)).toHaveCount(2)
  await page.goto('/ask')
  await list.getByRole('button', { name: '‘유리병은 어디에 넣어?’ 대화 지우기' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '대화 지우기' }).click()
  await expect(list.getByRole('link', { name: /유리병은/ })).toHaveCount(0)
  await page.goto(talk)
  await expect(page.getByText('이 대화는 더 이상 없습니다.')).toBeVisible()
  expect(violations, 'CSP 위반 없음').toEqual([])
})

test('글을 고치거나 휴지통에 넣으면 바로 다음 질문부터 따른다', async ({}, info) => {
  const api = await Api.login(who(info, 'USER'))
  const question = '수영 강습은 언제 시작해?'
  const post = await apiPost(api, '수영 배우기', '수영 강습은 화요일 저녁 7시에 시작합니다.')
  expect(textsOf(await ask(api, question))).toContain('화요일 저녁 7시')

  const saved = await api.put(`/posts/${post.id}/draft`, {
    base_revision: post.revision,
    document: textDoc('수영 강습은 목요일 아침 6시에 시작합니다.'),
    idempotency_key: uuid(),
  })
  expect(saved.status(), await saved.text()).toBe(200)
  const edited = textsOf(await ask(api, question))
  expect(edited).toContain('목요일 아침 6시')
  expect(edited).not.toContain('화요일 저녁 7시')

  expect((await api.delete(`/posts/${post.id}`)).status()).toBe(204)
  expect((await ask(api, question)).sources.map((source) => source.post_id)).not.toContain(post.id)
  await api.dispose()
})

test('다른 사용자의 글로 답하지 않고, 다른 사용자의 답은 404', async ({}, info) => {
  const owner = await Api.login(who(info, 'USER'))
  const intruder = await Api.login(who(info, 'OTHER'))
  await apiPost(owner, '금고', '금고 번호는 8152입니다.')
  await apiPost(intruder, '창고', '창고 번호는 11번입니다.')
  const mine = await ask(owner, '금고 번호는 뭐야?')
  expect(textsOf(mine)).toContain('8152')
  expect(JSON.stringify(await ask(intruder, '금고 번호는 뭐야?'))).not.toContain('8152')
  expect((await intruder.get(`/ask/answers/${mine.id}`)).status()).toBe(404)
  expect((await owner.get(`/ask/conversations/${mine.conversation_id}`)).status()).toBe(200)
  expect((await intruder.get(`/ask/conversations/${mine.conversation_id}`)).status()).toBe(404)
  expect((await intruder.post('/ask', { question: '그럼?', conversation_id: mine.conversation_id })).status()).toBe(404)
  expect((await intruder.delete(`/ask/conversations/${mine.conversation_id}`)).status()).toBe(404)
  expect((await ask(owner, '창고는?', mine.conversation_id)).conversation_id).toBe(mine.conversation_id)
  await owner.dispose()
  await intruder.dispose()
})

test('RAG를 만들어 승인하고 켜고, 끄고, 다른 것을 고르고, 지운다', async ({ page }, info) => {
  const me = who(info, 'OTHER')
  const api = await Api.login(me)
  await apiPost(api, '자전거 고치기', '바퀴에 바람이 빠지면 먼저 밸브를 확인합니다.')
  const ai = await hasAi(api)
  await uiLogin(page, me)
  const goOn = async (path: string) => {
    await page.locator('[data-lab-next]').click()
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await expect(page.locator('.lab [role=status]:not(.sr-only), .lab [aria-busy=true]')).toHaveCount(0, { timeout: 40_000 })
  }
  const theSwitch = page.getByRole('switch', { name: '내 글로 답하기' })
  const nameOf = (rag: string) => page.getByRole('button', { name: new RegExp(`${rag}.*다른 RAG 고르기`) })
  const askHere = async (question: string, nth: number) => {
    const box = page.locator('.a13-composer textarea')
    await box.fill(question)
    await box.press('Enter')
    await expect(answers(page)).toHaveCount(nth, { timeout: 40_000 })
    await expect(answers(page).nth(nth - 1)).toHaveAttribute('aria-busy', 'false', { timeout: ANSWER_MS })
  }

  // Three questions, the comparison, a name. Until it is turned on nothing answers in another way.
  await page.goto('/lab')
  await goOn('/lab/make/1')
  await goOn('/lab/make/2')
  await page.getByRole('slider').fill('40')
  await goOn('/lab/make/3')
  await goOn('/lab/compare')
  await goOn('/lab/save')
  expect((await (await api.get('/ask/rags')).json()).items).toEqual([])
  await page.getByRole('textbox', { name: '이름' }).fill('시험 RAG')
  await goOn('/lab/on')

  await page.locator('[data-lab-next]').click()
  await expect(nameOf('시험 RAG')).toBeVisible()
  await askHere('바퀴에 바람이 빠지면 뭘 확인해?', 1)
  await expect(answers(page).first()).toContainText('시험 RAG')
  await expect(answers(page).first().getByRole('button', { name: /자전거 고치기/ }).first()).toBeVisible()

  // Switched off, what is answered does not come from a post, and says so. Without an AI there is no answer then.
  await theSwitch.click()
  await askHere('자전거 바퀴는 몇 개야?', 2)
  await expect(answers(page).last()).toContainText(ai ? '내 글을 보지 않은 답' : '답하지 못했습니다')
  await expect(answers(page).last().getByRole('button', { name: /자전거 고치기/ })).toHaveCount(0)

  // On again, with the basic one. What was said before stays as it was said.
  await theSwitch.click()
  await nameOf('시험 RAG').click()
  await page.getByRole('dialog').getByRole('radio', { name: /기본 RAG/ }).check({ force: true })
  await page.getByRole('dialog').getByRole('button', { name: '확인' }).click()
  await expect(nameOf('기본 RAG')).toBeVisible()
  await page.reload()
  await expect(answers(page)).toHaveCount(2)
  await expect(answers(page).first()).toContainText('시험 RAG')

  await page.goto('/lab')
  await page.getByRole('link', { name: /^시험 RAG/ }).click()
  await page.getByRole('button', { name: '지우기' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '지우기' }).click()
  await expect(page).toHaveURL(/\/lab$/)
  await expect(page.getByRole('link', { name: /^시험 RAG/ })).toHaveCount(0)
  await api.dispose()
})

test('승인하지 않은 RAG와 다른 사용자의 RAG로는 답하지 않는다', async ({}, info) => {
  const owner = await Api.login(who(info, 'USER'))
  const intruder = await Api.login(who(info, 'OTHER'))
  const { basic } = await (await owner.get('/ask/rags')).json()
  const name = `승인 전 ${uuid().slice(0, 8)}`
  const kept = await owner.post('/ask/rags', { name, recipe: { ...basic, pick: { ...basic.pick, pieces: 3 } }, turn_on: false })
  expect(kept.status(), await kept.text()).toBe(201)
  const { id } = (await kept.json()).items.find((one: { name: string }) => one.name === name)
  const refused = await owner.put('/ask/setting', { with_posts: true, chosen: id })
  expect([refused.status(), (await refused.json()).code]).toEqual([409, 'A13_RAG_NOT_APPROVED'])
  expect((await owner.post('/ask', { question: '유리병은?', rag: id })).status()).toBe(422)
  expect((await owner.patch(`/ask/rags/${id}`, { recipe: basic })).status()).toBe(422)

  expect((await intruder.put('/ask/setting', { with_posts: true, chosen: id })).status()).toBe(404)
  expect((await intruder.patch(`/ask/rags/${id}`, { turn_on: true })).status()).toBe(404)
  expect((await intruder.delete(`/ask/rags/${id}`)).status()).toBe(404)
  expect((await owner.delete(`/ask/rags/${id}`)).status()).toBe(204)
  await owner.dispose()
  await intruder.dispose()
})

test('답하는 서비스가 꺼져 있어도 글쓰기는 되고, 켜지면 저절로 돌아온다', async ({ page }, info) => {
  const me = who(info, 'USER')
  const api = await Api.login(me)
  await apiPost(api, '우산', '우산은 신발장 옆에 있습니다.')
  const kept = await ask(api, '우산은 어디에 있어?')
  compose(['stop', '-t', '5', 'rag'])
  try {
    await uiLogin(page, me)
    await page.goto('/ask')
    await expect(page.getByText('글쓰기와 저장, 발행은 그대로 됩니다.')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('link', { name: '글 검색으로 찾기' })).toBeVisible()
    await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/ask-service-off.png` })
    // What was asked before can be read all the same.
    await page.goto(`/ask?c=${kept.conversation_id}`)
    await expect(answers(page).first()).toContainText('신발장')
    await page.goto('/ask')
    await apiPost(api, '꺼져 있을 때 쓴 글', '손전등은 현관 서랍에 있습니다.')
  } finally {
    compose(['start', 'rag'])
  }
  await expect(async () => {
    const again = page.getByRole('button', { name: '다시 시도' })
    if (await again.isVisible()) await again.click()
    await expect(page.getByText(/모두 읽어 두었습니다/)).toBeVisible({ timeout: 4_000 })
  }).toPass({ timeout: 90_000 })
  // 화면이 돌아왔어도 다른 서버 프로세스는 5초까지 더 쉴 수 있다(계약 22.8).
  await expect(async () => {
    expect(textsOf(await ask(api, '손전등은 어디에 있어?'))).toContain('현관 서랍')
  }).toPass({ timeout: 40_000 })
  await api.dispose()
})

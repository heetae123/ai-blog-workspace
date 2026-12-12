import { expect, test, type Page } from '@playwright/test'
import { faultCmd, seedFakeRepo } from './global-setup'
import { Api, apiConnect, apiPost, uuid } from './support/api'
import { cred, who } from './support/env'
import { uiLogin } from './support/ui'

const RAW_CODE = /\b(A0[0-9]_[A-Z_]+|EXTERNAL_SERVICE_ERROR|RATE_LIMITED|PERMISSION_DENIED|REVIEW_REQUIRED)\b/

async function shot(page: Page, project: string, name: string): Promise<void> {
  await page.screenshot({ path: `../../Test Report/screenshots/e2e/${project}/${name}.png`, fullPage: true })
}

async function driveFaultCase(page: Page, info: import('@playwright/test').TestInfo, error: string, expectState: 'FAILED' | 'REVIEW_REQUIRED', moreText: RegExp): Promise<void> {
  const me = who(info, 'F')
  const email = cred(me).email
  const api = await Api.login(me)
  await apiConnect(api, 'google_drive')
  faultCmd('drive', ['--user', email, '--clear'])
  const post = await apiPost(api, `Drive ${error} ${Date.now().toString(36)}`, '장애 주입 전 본문')
  faultCmd('drive', ['--user', email, '--error', error, '--times', '30'])
  try {
    const started = await api.post('/jobs', { kind: 'DRIVE_SYNC', post_id: post.id, revision: post.revision, idempotency_key: uuid() })
    expect([200, 201, 202], await started.text()).toContain(started.status())
    const jobId = (await started.json()).id as string
    await uiLogin(page, me)
    let state = ''
    await expect.poll(async () => {
      state = (await (await api.get(`/jobs/${jobId}`)).json()).state
      return ['FAILED', 'REVIEW_REQUIRED'].includes(state)
    }, { timeout: 240_000, intervals: [3_000] }).toBe(true)
    expect(state).toBe(expectState)

    await page.goto('/jobs')
    await expect(page.getByRole('heading', { name: '작업 현황' })).toBeVisible()
    await page.goto(`/jobs/${jobId}`)
    await expect(page.getByText(expectState === 'FAILED' ? '실패' : '확인이 필요합니다').first()).toBeVisible()
    await shot(page, info.project.name, `fault-drive-${error.toLowerCase()}`)
    const text = await page.locator('main').innerText()
    expect(text, '원시 오류 코드가 사람 말로 바뀌어야 한다').not.toMatch(RAW_CODE)
    expect(text).toMatch(moreText)

    faultCmd('drive', ['--user', email, '--clear'])
    if (expectState === 'FAILED') {
      await page.getByRole('button', { name: '다시 시도' }).first().click()
      await page.getByRole('dialog').getByRole('button', { name: '다시 시도' }).click()
    } else {
      await page.getByRole('radio').filter({ hasNot: page.locator('[value=ABORT]') }).first().check()
      await page.getByRole('checkbox', { name: /되돌릴 수 없습니다/ }).check()
      await page.getByRole('button', { name: '선택 적용' }).click()
    }
    await expect.poll(async () => (await (await api.get(`/posts/${post.id}`)).json()).synced_revision, { timeout: 240_000, intervals: [3_000] }).toBe(post.revision)
    await page.goto(`/jobs/${jobId}`)
    await shot(page, info.project.name, `fault-drive-${error.toLowerCase()}-recovered`)
  } finally {
    faultCmd('drive', ['--user', email, '--clear'])
    await api.dispose()
  }
}

test('Drive 권한 오류: 확인 필요 작업을 화면에서 풀어 복구한다', async ({ page }, info) => {
  test.setTimeout(8 * 60_000)
  await driveFaultCase(page, info, 'PERMISSION', 'REVIEW_REQUIRED', /연결이나 권한을 확인해야 합니다|권한/)
})

test('Drive 공간 부족: 실패한 작업을 화면에서 다시 시도해 복구한다', async ({ page }, info) => {
  test.setTimeout(8 * 60_000)
  await driveFaultCase(page, info, 'QUOTA', 'FAILED', /저장 용량이 부족합니다|저장 공간이 부족합니다/)
})

test('GitHub 429·403: 한국어 안내가 보이고 원시 코드는 보이지 않는다', async ({ page }, info) => {
  test.setTimeout(5 * 60_000)
  const me = who(info, 'F')
  const email = cred(me).email
  await uiLogin(page, me)
  const api = await Api.login(me)
  await apiConnect(api, 'github')
  const acct = await (await api.get('/auth/me')).json()
  seedFakeRepo(acct.id, 'tester', 'blog')
  faultCmd('github', ['--user', email, '--clear'])

  await page.goto('/publish/github')
  // 429 while listing repositories
  faultCmd('github', ['--user', email, '--op', 'list_repositories', '--error', 'RATE_LIMIT', '--times', '1', '--retry-after', '30'])
  await page.getByRole('button', { name: '저장소 목록 불러오기' }).click()
  await expect(page.getByText('요청이 너무 많습니다').first()).toBeVisible()
  await shot(page, info.project.name, 'fault-github-429')
  expect(await page.locator('main').innerText()).not.toMatch(RAW_CODE)

  // 403 while saving the destination
  faultCmd('github', ['--user', email, '--op', 'get_repository', '--error', 'FORBIDDEN', '--times', '1'])
  await page.getByRole('textbox', { name: '소유자(계정 또는 조직)' }).fill('tester')
  await page.getByRole('textbox', { name: '저장소 이름' }).fill('blog')
  await page.getByRole('button', { name: '발행 대상 저장' }).click()
  await expect(page.getByText('GitHub가 이 작업의 권한을 거부했습니다').first()).toBeVisible()
  await shot(page, info.project.name, 'fault-github-403')
  expect(await page.locator('main').innerText()).not.toMatch(RAW_CODE)

  // Fault consumed: the same action now succeeds.
  await page.getByRole('button', { name: '발행 대상 저장' }).click()
  await expect(page.getByText(/tester\/blog/).first()).toBeVisible()
  await api.dispose()
})

test('GitHub 429 뒤에도 이후 성공 호출로 연결 상태가 회복된다 (E2E-D3)', async ({}, info) => {
  // E2E-D3 (fixed): a 429 is transient; a later successful GitHub call (repository list, settings save, preview) resets ERROR to CONNECTED.
  const me = who(info, 'F')
  const api = await Api.login(me)
  await apiConnect(api, 'github')
  const acct = await (await api.get('/auth/me')).json()
  seedFakeRepo(acct.id, 'tester', 'blog')
  faultCmd('github', ['--user', cred(me).email, '--op', 'list_repositories', '--error', 'RATE_LIMIT', '--times', '1', '--retry-after', '30'])
  expect((await api.get('/publish/repositories')).status()).toBe(429)
  expect((await api.get('/publish/repositories')).status()).toBe(200)
  const conns = await (await api.get('/auth/connections')).json()
  expect(conns.items.find((c: { provider: string }) => c.provider === 'GITHUB').status).toBe('CONNECTED')
  await api.dispose()
})

test('GitHub 발행 중 403: 작업이 확인 필요 또는 실패로 표시되고 한국어로 설명한다', async ({ page }, info) => {
  test.setTimeout(6 * 60_000)
  const me = who(info, 'F')
  const email = cred(me).email
  const api = await Api.login(me)
  await apiConnect(api, 'google_drive')
  faultCmd('drive', ['--user', email, '--clear'])
  await apiConnect(api, 'github') // reconnect so earlier faults cannot leave the connection in ERROR
  const acct = await (await api.get('/auth/me')).json()
  seedFakeRepo(acct.id, 'tester', 'blog')
  faultCmd('github', ['--user', email, '--clear'])
  const post = await apiPost(api, `발행 장애 ${Date.now().toString(36)}`, '발행 장애 본문')
  const dest = await api.put('/publish/settings', { owner: 'tester', repo: 'blog', branch: 'main', posts_dir: 'posts', assets_dir: 'posts/assets', mode: 'DIRECT' })
  expect(dest.ok(), await dest.text()).toBe(true)
  await uiLogin(page, me)
  await page.goto(`/publish/github?post_id=${post.id}`)
  await page.getByRole('button', { name: '발행 미리보기 만들기' }).click()
  await page.getByRole('checkbox').first().check()
  faultCmd('github', ['--user', email, '--op', 'create_commit', '--error', 'FORBIDDEN', '--times', '5'])
  await page.getByRole('button', { name: '발행하기', exact: true }).click()
  await page.getByRole('link', { name: '작업 진행 보기' }).click()
  await expect(page).toHaveURL(/\/jobs\//)
  await expect(page.getByText(/확인 필요|실패/).first()).toBeVisible({ timeout: 180_000 })
  await page.reload()
  await shot(page, info.project.name, 'fault-github-publish-job')
  const text = await page.locator('main').innerText()
  expect(text).not.toMatch(RAW_CODE)
  faultCmd('github', ['--user', email, '--clear'])

  // A notification was raised for the user; another user cannot touch it (404).
  const mine = await (await api.get('/notifications?limit=20')).json()
  expect(mine.items.length, '실패 알림').toBeGreaterThan(0)
  const other = await Api.login(who(info, 'OTHER'))
  expect((await other.post(`/notifications/${mine.items[0].id}/read`, {})).status()).toBe(404)
  await other.dispose()
  await api.dispose()
})

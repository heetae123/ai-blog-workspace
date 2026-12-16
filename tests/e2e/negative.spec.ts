import { expect, test, type APIResponse } from '@playwright/test'
import { Api, BASE, apiConnect, apiPost, uuid } from './support/api'
import { cred, who } from './support/env'
import { uiLogin } from './support/ui'

async function errorCode(r: APIResponse): Promise<string | undefined> {
  const j = await r.json().catch(() => ({}))
  return j.code ?? j.error?.code
}

test.describe('다른 사용자의 자원', () => {
  test('다른 사용자의 글은 API와 화면 모두 404', async ({ page }, info) => {
    const owner = await Api.login(who(info, 'USER'))
    const intruder = await Api.login(who(info, 'OTHER'))
    const post = await apiPost(owner, `비공개 글 ${Date.now().toString(36)}`, '비밀 본문')
    expect((await owner.get(`/posts/${post.id}`)).status()).toBe(200)
    for (const [method, r] of [
      ['GET detail', await intruder.get(`/posts/${post.id}`)],
      ['PATCH', await intruder.patch(`/posts/${post.id}`, { title: '탈취', base_revision: post.revision })],
      ['DELETE', await intruder.delete(`/posts/${post.id}`)],
      ['POST deletion-plan', await intruder.post(`/posts/${post.id}/deletion-plan`, {})],
    ] as const) {
      expect(r.status(), method).toBe(404)
    }
    const list = await (await intruder.get('/posts?limit=100')).json()
    expect(JSON.stringify(list)).not.toContain(post.id)

    await uiLogin(page, who(info, 'OTHER'))
    await page.goto(`/posts/${post.id}`)
    await expect(page.getByText('글을 찾을 수 없습니다').first()).toBeVisible()
    await expect(page.getByText('비밀 본문')).toHaveCount(0)
    await page.goto(`/posts/${post.id}/edit`)
    await expect(page.getByText(/찾을 수 없습니다/).first()).toBeVisible()
    await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/negative-other-post-404.png`, fullPage: true })
    await owner.dispose()
    await intruder.dispose()
  })

  test('다른 사용자의 작업과 알림은 404', async ({ page }, info) => {
    const owner = await Api.login(who(info, 'USER'))
    const intruder = await Api.login(who(info, 'OTHER'))
    await apiConnect(owner, 'google_drive')
    const post = await apiPost(owner, `작업 글 ${Date.now().toString(36)}`, '본문')
    const job = await owner.post('/jobs', { kind: 'DRIVE_SYNC', post_id: post.id, revision: post.revision, idempotency_key: uuid() })
    expect([200, 201, 202], await job.text()).toContain(job.status())
    const jobId = (await job.json()).id as string
    expect((await owner.get(`/jobs/${jobId}`)).status()).toBe(200)
    expect((await intruder.get(`/jobs/${jobId}`)).status()).toBe(404)
    expect((await intruder.post(`/jobs/${jobId}/retry`, {})).status()).toBe(404)
    expect((await intruder.post(`/jobs/${jobId}/cancel`, {})).status()).toBe(404)
    const mine = await (await intruder.get('/jobs?scope=mine&limit=100')).json()
    expect(JSON.stringify(mine)).not.toContain(jobId)
    // Notifications: a foreign / unknown id is a 404 as well (a real foreign notification is covered in faults.spec).
    expect((await intruder.post(`/notifications/${uuid()}/read`, {})).status()).toBe(404)

    await uiLogin(page, who(info, 'OTHER'))
    await page.goto(`/jobs/${jobId}`)
    await expect(page.getByText('작업을 찾을 수 없습니다').first()).toBeVisible()
    await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/negative-other-job-404.png`, fullPage: true })
    await owner.dispose()
    await intruder.dispose()
  })
})

test('USER는 /admin/* 에서 권한 없음 화면과 API 403', async ({ page }, info) => {
  const user = await Api.login(who(info, 'USER'))
  for (const p of ['/admin/health', '/admin/logs', '/admin/users', '/admin/backups']) {
    expect((await user.get(p)).status(), `API ${p}`).toBe(403)
  }
  expect((await user.patch(`/admin/users/${uuid()}`, { role: 'ADMIN' })).status()).toBe(403)
  await user.dispose()

  await uiLogin(page, who(info, 'USER'))
  for (const p of ['/admin/health', '/admin/logs', '/admin/users', '/admin/backups']) {
    await page.goto(p)
    await expect(page.getByText('이 화면을 볼 권한이 없습니다.')).toBeVisible()
  }
  await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/negative-admin-forbidden.png`, fullPage: true })
  // The menu does not offer admin screens to a USER.
  await page.goto('/')
  if (info.project.name === 'mobile') await page.getByRole('button', { name: /메뉴/ }).first().click()
  // The 시스템 group starts collapsed: open it first, otherwise the check below could never fail.
  const system = page.getByRole('button', { name: /시스템/ })
  if ((await system.getAttribute('aria-expanded')) === 'false') await system.click()
  await expect(page.getByRole('link', { name: '계정 설정' })).toBeVisible()
  await expect(page.getByRole('link', { name: '사용자 관리' })).toHaveCount(0)
})

test('영구 삭제 확인 값: 잘못된 값 거부, 한 번 쓰면 재사용 불가', async ({}, info) => {
  const api = await Api.login(who(info, 'USER'))
  const post = await apiPost(api, `삭제 토큰 ${Date.now().toString(36)}`, '본문')
  const submit = (token: string, key = uuid(), revision = post.revision) =>
    api.post('/jobs', { kind: 'POST_DELETE', post_id: post.id, revision, confirm_token: token, idempotency_key: key })

  // Not trashed yet: the plan cannot be confirmed.
  const early = await api.post(`/posts/${post.id}/deletion-plan`, {})
  expect((await early.json().catch(() => ({}))).confirm_token ?? null).toBeNull()

  expect((await api.delete(`/posts/${post.id}`)).status()).toBe(204)
  const plan = await (await api.post(`/posts/${post.id}/deletion-plan`, {})).json()
  expect(plan.confirm_token, '휴지통 글은 확인 값을 받는다').toBeTruthy()

  const wrong = await submit('x'.repeat(40))
  expect(wrong.status()).toBeGreaterThanOrEqual(400)
  expect(await errorCode(wrong)).toBe('A09_DELETE_CONFIRM_INVALID')

  const ok = await submit(plan.confirm_token)
  expect([200, 201, 202], await ok.text()).toContain(ok.status())
  const jobId = (await ok.json()).id as string

  // Reuse with a NEW idempotency key must not start a second deletion.
  const reuse = await submit(plan.confirm_token, uuid())
  expect(reuse.status(), '확인 값 재사용').toBeGreaterThanOrEqual(400)
  void jobId
  await api.dispose()
})

test('영구 삭제 확인 값 만료(10분)', async ({}, info) => {
  test.skip(!process.env.E2E_SLOW_EXPIRY, '만료는 실제로 10분을 기다려야 한다. E2E_SLOW_EXPIRY=1 로 켠다.')
  test.setTimeout(14 * 60_000)
  const api = await Api.login(who(info, 'USER'))
  const post = await apiPost(api, `만료 ${Date.now().toString(36)}`, '본문')
  await api.delete(`/posts/${post.id}`)
  const plan = await (await api.post(`/posts/${post.id}/deletion-plan`, {})).json()
  await new Promise((r) => setTimeout(r, 10 * 60_000 + 15_000))
  const late = await api.post('/jobs', { kind: 'POST_DELETE', post_id: post.id, revision: post.revision, confirm_token: plan.confirm_token, idempotency_key: uuid() })
  expect(await errorCode(late)).toBe('A09_DELETE_CONFIRM_INVALID')
  await api.dispose()
})

test('같은 idempotency_key 재전송은 같은 결과, 다른 요청이면 409', async ({}, info) => {
  const api = await Api.login(who(info, 'USER'))
  const key = uuid()
  const title = `멱등 ${Date.now().toString(36)}`
  const first = await api.post('/posts', { idempotency_key: key, title })
  expect(first.status()).toBe(201)
  const firstBody = await first.json()
  const replay = await api.post('/posts', { idempotency_key: key, title })
  expect([200, 201]).toContain(replay.status())
  expect((await replay.json()).id).toBe(firstBody.id)
  const all = await (await api.get('/posts?limit=100')).json()
  expect((all.items as { title: string }[]).filter((p) => p.title === title)).toHaveLength(1)
  const mismatch = await api.post('/posts', { idempotency_key: key, title: `${title} 다름` })
  expect(mismatch.status()).toBe(409)
  expect(await errorCode(mismatch)).toBe('DUPLICATE_REQUEST')

  // Draft save replay: the same key returns the first ack and does not add a revision.
  const draftKey = uuid()
  const body = { base_revision: firstBody.revision, document: { schema_version: 1, doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '한 번' }] }] }, asset_ids: [] }, idempotency_key: draftKey }
  const a = await api.put(`/posts/${firstBody.id}/draft`, body)
  expect(a.status()).toBe(200)
  const b = await api.put(`/posts/${firstBody.id}/draft`, body)
  expect(b.status()).toBe(200)
  expect(await b.json()).toEqual(await a.json())
  const rev = (await (await api.get(`/posts/${firstBody.id}`)).json()).revision
  expect(rev).toBe((await a.json()).revision)
  await api.dispose()
})

test('비활성화된 계정의 다음 요청은 401', async ({ page, browser }, info) => {
  const victim = who(info, 'VICTIM')
  await uiLogin(page, victim)
  await expect(page.getByRole('heading', { name: '대시보드' })).toBeVisible()
  expect((await page.request.get('/api/v1/auth/me')).status()).toBe(200)

  const adminCtx = await browser.newContext({ baseURL: BASE, viewport: page.viewportSize() ?? undefined })
  const admin = await adminCtx.newPage()
  await uiLogin(admin, 'ADMIN')
  await admin.goto('/admin/users')
  await expect(admin.getByRole('list', { name: '사용자 목록' })).toBeVisible()
  const row = admin.getByRole('button', { name: `${cred(victim).email} 비활성화` })
  for (let i = 0; i < 20 && (await row.count()) === 0; i++) {
    const more = admin.getByRole('button', { name: '더 보기' })
    if ((await more.count()) === 0) break
    await more.click()
    await admin.waitForTimeout(500)
  }
  await row.click()
  await admin.getByRole('dialog').getByRole('button', { name: '비활성화' }).click()
  await expect(admin.getByText('변경했습니다.')).toBeVisible()
  await adminCtx.close()

  // The victim's very next request is rejected, and the UI sends them to the login screen.
  const next = await page.request.get('/api/v1/auth/me')
  expect(next.status()).toBe(401)
  expect((await page.request.get('/api/v1/posts')).status()).toBe(401)
  await page.goto('/posts')
  await expect(page).toHaveURL(/\/login/)
  // And cannot log back in.
  await page.getByRole('textbox', { name: '이메일' }).fill(cred(victim).email)
  await page.getByLabel('비밀번호', { exact: true }).fill(cred(victim).password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page).toHaveURL(/\/login/)
  await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/negative-deactivated-login.png`, fullPage: true })
})

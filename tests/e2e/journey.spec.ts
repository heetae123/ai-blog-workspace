import { expect, test, type Page } from '@playwright/test'
import { Api } from './support/api'
import { cred, who } from './support/env'
import { seedFakeRepo } from './global-setup'
import { makePng } from './support/png'
import { connectProvider, uiLogin } from './support/ui'

/** Contract 21.8: the core journey through real state transitions, UI first, API only to read or fetch ids. */
test('핵심 여정: 로그인부터 철회까지', async ({ page }, info) => {
  test.setTimeout(14 * 60_000)
  const me = who(info, 'J')
  const stamp = Date.now().toString(36)
  const titleA = `여정 글 ${stamp}`
  const titleB = `관계 글 ${stamp}`
  let postId = ''
  let otherId = ''

  await test.step('1 로그인', async () => {
    await uiLogin(page, me)
    await expect(page.getByRole('heading', { name: '홈', level: 1 })).toBeVisible()
  })

  await test.step('2 새 글과 자동 저장', async () => {
    await page.goto('/posts/new')
    await page.getByRole('textbox', { name: '제목' }).fill(titleA)
    // The post is created on the first input; wait for the editor URL before typing the body (typing during the
    // redirect/remount may drop text: suspected race, seen once as a missing autosave, not reproduced).
    await expect(page).toHaveURL(/\/posts\/[0-9a-f-]{36}\/edit/)
    await page.getByRole('textbox', { name: '본문' }).click()
    await page.keyboard.type('여정의 첫 문단입니다.')
    postId = /posts\/([0-9a-f-]{36})\/edit/.exec(page.url())![1]
    await expect(page.getByRole('status').filter({ hasText: '저장' })).toBeVisible()
    // The draft really reached the server: reload shows the text.
    await expect.poll(async () => {
      const api = await Api.login(me)
      const r = await (await api.get(`/posts/${postId}`)).json()
      await api.dispose()
      return r.revision
    }, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
    await page.reload()
    await expect(page.getByRole('textbox', { name: '본문' })).toContainText('여정의 첫 문단입니다.')
  })

  await test.step('3 이미지 올리기', async () => {
    await page.getByTestId('a02-image-input').setInputFiles({ name: 'e2e-blue.png', mimeType: 'image/png', buffer: makePng() })
    await expect(page.getByRole('textbox', { name: '본문' }).locator('img')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: '지금 저장' }).click()
    await expect(page.getByRole('status').filter({ hasText: '저장' })).toBeVisible()
    await page.goto('/assets')
    await expect(page.getByRole('link', { name: 'e2e-blue' }).first()).toBeVisible()
  })

  await test.step('4 Drive 연결(fake)과 동기화 완료 표시', async () => {
    await connectProvider(page, 'Google Drive')
    await page.goto('/storage/sync')
    // The sync scheduler picks the post up ~60 s after the last edit; the worker then stores it.
    try {
      await expect(async () => {
        await page.reload()
        await expect(page.getByText('저장 완료').locator('xpath=following-sibling::dd[1]')).toHaveText('1', { timeout: 3_000 })
      }).toPass({ timeout: 180_000, intervals: [5_000] })
    } catch (err) {
      const api = await Api.login(me)
      const jobs = await (await api.get('/jobs?limit=20')).json()
      const post = await (await api.get(`/posts/${postId}`)).json()
      await test.info().attach('drive-sync-debug', { body: JSON.stringify({ jobs: jobs.items?.map((j: any) => ({ kind: j.kind, state: j.state, err: j.error_code ?? j.error })), post }, null, 2), contentType: 'application/json' })
      console.log('DEBUG', JSON.stringify({ jobs: jobs.items?.map((j: any) => [j.kind, j.state, j.error_code]), synced: post.synced_revision, rev: post.revision }))
      await api.dispose()
      throw err
    }
    await page.goto('/posts')
    await expect(page.getByText('Drive에 저장됨').first()).toBeVisible()
  })

  await test.step('5 GitHub 연결(fake)과 발행 설정', async () => {
    await connectProvider(page, 'GitHub')
    const api = await Api.login(me)
    const acct = await (await api.get('/auth/me')).json()
    await api.dispose()
    seedFakeRepo(acct.id, 'tester', 'blog')
    await page.goto('/publish/github')
    await page.getByRole('textbox', { name: '소유자(계정 또는 조직)' }).fill('tester')
    await page.getByRole('textbox', { name: '저장소 이름' }).fill('blog')
    await page.getByRole('button', { name: '발행 대상 저장' }).click()
    await expect(page.getByText('발행 대상: tester/blog@main').or(page.getByText(/tester\/blog/)).first()).toBeVisible()
  })

  await test.step('6 발행 미리보기 승인과 발행 완료', async () => {
    await page.goto(`/publish/github?post_id=${postId}`)
    await page.getByRole('button', { name: '발행 미리보기 만들기' }).click()
    await expect(page.getByRole('heading', { name: '올라갈 Markdown 내용' })).toBeVisible()
    await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/journey-publish-preview.png`, fullPage: true })
    const approve = page.getByRole('checkbox').first()
    if (await approve.count()) await approve.check()
    await page.getByRole('button', { name: '발행하기', exact: true }).click()
    await expect(page.getByText('발행 요청을 접수했습니다')).toBeVisible()
    await expect(async () => {
      await page.reload()
      await expect(page.locator('main').getByText('발행됨', { exact: true }).first()).toBeVisible({ timeout: 3_000 })
    }).toPass({ timeout: 120_000, intervals: [4_000] })
  })

  await test.step('7 다른 글과 관계 추가', async () => {
    const api = await Api.login(me)
    const r = await api.post('/posts', { idempotency_key: crypto.randomUUID(), title: titleB })
    otherId = (await r.json()).id
    await api.dispose()
    await page.goto(`/graph?view=list&scope=center&post_id=${postId}`)
    await page.getByRole('button', { name: new RegExp(titleA) }).first().click()
    const picker = page.getByRole('search').filter({ has: page.getByRole('searchbox', { name: '연결할 글 검색' }) })
    await picker.getByRole('searchbox').fill(stamp)
    await picker.getByRole('button', { name: '검색' }).click()
    await page.getByRole('button', { name: `선택 ${titleB}` }).click()
    await page.getByRole('button', { name: '관계 추가', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: '추가하기' }).click()
    await expect(page.getByRole('list', { name: '이 글의 관계 목록' }).getByText(titleB)).toBeVisible()
  })

  await test.step('8 휴지통', async () => {
    await page.goto(`/posts/${postId}`)
    // Secondary actions live under "더 보기" (UX phase 1); the primary ones are 편집·발행.
    await page.getByText('더 보기', { exact: true }).click()
    await page.getByRole('button', { name: '휴지통으로 이동' }).click()
    await page.getByRole('dialog').getByRole('button', { name: '휴지통으로 이동' }).click()
    await page.goto('/posts/trash')
    await expect(page.getByText(titleA).first()).toBeVisible()
  })

  await test.step('9 영구 삭제(입력 확인)와 발행 기록 유지', async () => {
    await page.goto(`/posts/${postId}/delete`)
    const submit = page.getByRole('button', { name: '영구 삭제', exact: true })
    await expect(submit).toBeDisabled()
    await page.getByLabel(/계속하려면/).fill('영구 삭')
    await expect(submit).toBeDisabled()
    await page.getByLabel(/계속하려면/).fill('영구 삭제')
    await submit.click()
    await expect(page).toHaveURL(/\/jobs\//)
    await expect(page.getByText('완료', { exact: true }).first()).toBeVisible({ timeout: 120_000 })
    // The post is gone ...
    const api = await Api.login(me)
    expect((await api.get(`/posts/${postId}`)).status()).toBe(404)
    await api.dispose()
    // ... but the publication record stays.
    await page.goto('/publish/history')
    await expect(page.getByRole('list', { name: '발행 이력' }).getByText(/posts\//).first()).toBeVisible()
  })

  await test.step('10 발행 철회(GITHUB_UNPUBLISH)', async () => {
    // UI path: the history entry links to the publish screen of the (deleted) post.
    await page.goto(`/publish/github?post_id=${postId}`)
    const withdraw = page.getByRole('button', { name: '발행 철회' })
    await expect(withdraw).toBeVisible({ timeout: 10_000 }) // E2E-D1 (fixed): the kept publication of a deleted post is withdrawable
    await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/journey-withdraw-after-delete.png`, fullPage: true })
    await withdraw.click()
    // Wait for the server to accept the job before leaving the page: navigating right after the click
    // aborted the POST on the slower mobile run, so no GITHUB_UNPUBLISH job was ever created.
    const accepted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/jobs') && r.status() === 202,
    )
    await page.getByRole('dialog').getByRole('button', { name: '철회하기' }).click()
    await accepted
    // The history list does not poll: reload until the worker has finished the withdrawal.
    await expect(async () => {
      await page.goto('/publish/history')
      await expect(page.getByRole('list', { name: '발행 이력' }).getByText('철회').first()).toBeVisible({ timeout: 3_000 })
    }).toPass({ timeout: 120_000, intervals: [2_000] })
    await page.screenshot({ path: `../../Test Report/screenshots/e2e/${info.project.name}/journey-history-after-withdraw.png`, fullPage: true })
  })

  void otherId
  void cred
})

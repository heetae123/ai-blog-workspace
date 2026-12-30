import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { Api, apiConnect, apiPost } from './support/api'
import { who } from './support/env'
import { layoutReport } from './support/checks'
import { uiLogin } from './support/ui'

const SHOT_ROOT = path.resolve(__dirname, '..', '..', 'Test Report', 'screenshots', 'e2e')

type Screen = { name: string; path: (ctx: { postId: string }) => string; admin?: boolean }
const SCREENS: Screen[] = [
  { name: 'home', path: () => '/' },
  { name: 'posts', path: () => '/posts' },
  { name: 'ask', path: () => '/ask' },
  { name: 'ask-answer', path: () => `/ask?q=${encodeURIComponent('긴 제목을 가진 글의 본문은 무엇이야?')}` },
  { name: 'lab', path: () => '/lab' },
  { name: 'lab-make-cut', path: () => '/lab/make/1' },
  { name: 'lab-make-weigh', path: () => '/lab/make/2' },
  { name: 'lab-make-pick', path: () => '/lab/make/3' },
  { name: 'lab-compare', path: () => '/lab/compare' },
  { name: 'lab-save', path: () => '/lab/save' },
  { name: 'lab-on', path: () => '/lab/on' },
  { name: 'lab-rag', path: () => '/lab/rags/basic' },
  { name: 'lab-how', path: () => '/lab/how' },
  { name: 'lab-tune', path: () => '/lab/tune' },
  { name: 'lab-tune-choose', path: () => '/lab/tune/cut/2' },
  { name: 'lab-tune-exam', path: () => '/lab/tune/cut/3' },
  { name: 'lab-learn', path: () => '/lab/learn' },
  { name: 'editor', path: ({ postId }) => `/posts/${postId}/edit` },
  { name: 'assets', path: () => '/assets' },
  { name: 'references', path: () => '/references' },
  { name: 'graph', path: () => '/graph' },
  { name: 'graph-map', path: () => '/graph?view=graph' },
  { name: 'graph-post', path: ({ postId }) => `/graph?scope=center&post_id=${postId}` },
  { name: 'drive', path: () => '/storage/drive' },
  { name: 'sync', path: () => '/storage/sync' },
  { name: 'publish', path: () => '/publish/github' },
  { name: 'history', path: () => '/publish/history' },
  { name: 'jobs', path: () => '/jobs' },
  { name: 'notifications', path: () => '/notifications' },
  { name: 'admin-health', path: () => '/admin/health', admin: true },
  { name: 'admin-logs', path: () => '/admin/logs', admin: true },
  { name: 'admin-users', path: () => '/admin/users', admin: true },
  { name: 'admin-backups', path: () => '/admin/backups', admin: true },
  { name: 'settings', path: () => '/settings' },
  { name: 'account', path: () => '/settings/account' },
  { name: 'connections', path: () => '/settings/connections' },
]

const LONG_TITLE = '아주 긴 제목의 글: 한국어 줄바꿈과 가로 넘침을 확인하기 위해 일부러 길게 쓴 제목입니다 supercalifragilisticexpialidocious_unbreakable_token_1234567890'

let postId = ''

test.beforeAll(async ({}, info) => {
  const api = await Api.login(who(info, 'USER'))
  await apiConnect(api, 'google_drive')
  await apiConnect(api, 'github')
  await apiPost(api, '짧은 글', '본문 한 줄')
  postId = (await apiPost(api, LONG_TITLE, '긴 제목을 가진 글의 본문입니다.', '두 번째 문단입니다.')).id
  await apiPost(api, '')
  await api.dispose()
})

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await expect(page.locator('main')).toBeVisible()
  await expect(page.getByText(/불러오는 중/)).toHaveCount(0, { timeout: 10_000 }).catch(() => undefined)
  await page.waitForTimeout(300)
}

for (const screen of SCREENS) {
  test(`화면 점검: ${screen.name}`, async ({ page }, info) => {
    await uiLogin(page, screen.admin ? 'ADMIN' : who(info, 'USER'))
    await page.goto(screen.path({ postId }))
    await settle(page)
    if (screen.name === 'ask-answer') {
      await expect(page.getByRole('link', { name: '어떻게 찾았는지 보기' })).toBeVisible({ timeout: 90_000 })
    }
    if (screen.name.startsWith('lab')) {
      // Everything on it is calculated: wait for the numbers.
      await expect(page.locator('.lab h1')).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.lab [role=status]:not(.sr-only), .lab [aria-busy=true]')).toHaveCount(0, { timeout: 30_000 })
    }
    if (screen.name === 'editor') {
      // The chat-style composer stays at the bottom, inside the viewport width.
      await expect(page.getByRole('combobox', { name: '블록 입력' })).toBeVisible()
      await expect(page.getByTestId('a02-block-number').first()).toBeVisible()
    }
    const dir = path.join(SHOT_ROOT, info.project.name)
    fs.mkdirSync(dir, { recursive: true })
    const shot = path.join(dir, `${screen.name}.png`)
    await page.screenshot({ path: shot, fullPage: true })
    const report = await layoutReport(page, { checkTargets: info.project.name === 'mobile' })
    await info.attach('layout-report', { body: JSON.stringify(report, null, 2), contentType: 'application/json' })
    expect.soft(report.overflow, `가로 넘침 (${shot})`).toBeNull()
    expect.soft(report.syllableSplit, `한글 음절 단위 줄바꿈 (${shot})`).toEqual([])
    expect.soft(report.narrowText, `두 글자보다 좁은 한글 요소 (${shot})`).toEqual([])
    expect.soft(report.smallTargets, `터치 대상 44px 미만 (${shot})`).toEqual([])
    expect.soft(report.rawEnums, `코드값 노출 (${shot})`).toEqual([])
  })
}

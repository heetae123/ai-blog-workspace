import { expect, type Page } from '@playwright/test'
import { cred, type Who } from './env'

export async function uiLogin(page: Page, who: Who): Promise<void> {
  const { email, password } = cred(who)
  await page.goto('/login')
  await page.getByRole('textbox', { name: '이메일' }).fill(email)
  await page.getByLabel('비밀번호', { exact: true }).fill(password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

export async function connectProvider(page: Page, provider: 'Google Drive' | 'GitHub'): Promise<void> {
  await page.goto('/settings/connections')
  await page.getByRole('button', { name: `${provider} 연결`, exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: `${provider} 연결이 완료되었습니다.` })).toBeVisible()
}

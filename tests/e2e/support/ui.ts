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

/** The chat-style composer at the bottom of the editor: the post is written by sending messages (blocks). */
export function composer(page: Page) {
  return page.getByRole('combobox', { name: '블록 입력' })
}

/** Types `text` into the composer and presses Enter; the text becomes one or more blocks (commands such as "/py code" work too). */
export async function sendBlock(page: Page, text: string): Promise<void> {
  const box = composer(page)
  await box.click()
  await box.fill(text)
  await box.press('Enter')
  await expect(box).toHaveValue('')
}

/** Attaches a file through the composer's file button (phones: 넣기 → 이미지·파일) and sends it as a block. Waits until the upload has finished. */
export async function sendFile(page: Page, file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  const chooser = page.waitForEvent('filechooser')
  const insert = page.getByRole('button', { name: '넣기', exact: true })
  if (await insert.isVisible()) {
    await insert.click()
    await page.getByRole('button', { name: '이미지·파일', exact: true }).click()
  } else {
    await page.getByRole('button', { name: '파일 첨부' }).click()
  }
  await (await chooser).setFiles(file)
  await expect(page.getByText(file.name, { exact: true })).toBeVisible()
  await expect(page.getByText('올리는 중…')).toHaveCount(0, { timeout: 30_000 })
  await page.getByRole('button', { name: '블록 추가' }).click()
}

/** The block stream (read-only rendering of the post). */
export function stream(page: Page) {
  return page.getByRole('document', { name: '본문 블록 목록' })
}

/** Presses one item of the editor's "⋯" (더 보기) menu, e.g. "지금 저장" or "Markdown 원문". */
export async function clickMoreMenuItem(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '더 보기', exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

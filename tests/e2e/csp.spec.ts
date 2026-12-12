import { expect, test } from '@playwright/test'
import { Api, apiPost } from './support/api'
import { who } from './support/env'
import { uiLogin } from './support/ui'

/** Contract 16 note (unverified until now): Mermaid and KaTeX in the editor preview under nginx's CSP. */
test('편집기 미리보기: Mermaid와 KaTeX가 CSP 아래에서 그려진다', async ({ page }, info) => {
  const me = who(info, 'USER')
  const api = await Api.login(me)
  const post = await apiPost(api, `수식 도식 ${Date.now().toString(36)}`, '시작')
  await api.dispose()

  const violations: string[] = []
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text())
  })
  await page.addInitScript(() => {
    ;(window as unknown as { __csp: string[] }).__csp = []
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
    )
  })

  await uiLogin(page, me)
  await page.goto(`/posts/${post.id}/edit`)
  // DEFECT E2E-D6 (mobile 390px): the right panel "글 정보" opens over the editor and covers the mode buttons.
  const closePanel = page.getByRole('button', { name: '닫기', exact: true })
  if (info.project.name === 'mobile' && (await closePanel.first().waitFor({ timeout: 8_000 }).then(() => true, () => false))) await closePanel.first().click()
  await page.getByRole('button', { name: 'Markdown', exact: true }).click()
  const md = ['인라인 수식 $E=mc^2$ 입니다.', '', '$$', '\\int_0^1 x^2 dx = \\frac{1}{3}', '$$', '', '```mermaid', 'graph TD', '  A[시작] --> B[끝]', '```', ''].join('\n')
  await page.getByRole('textbox', { name: 'Markdown 원문' }).fill(md)
  await page.getByRole('button', { name: '미리보기', exact: true }).click()
  const preview = page.locator('main')
  const katex = preview.locator('.katex').first()
  const mermaid = preview.locator('img[src^="blob:"]').first()
  const katexOk = await katex.waitFor({ timeout: 20_000 }).then(() => true, () => false)
  const mermaidOk = await mermaid.waitFor({ timeout: 20_000 }).then(() => true, () => false)
  const fontsOk = await page.evaluate(async () => {
    await document.fonts.ready
    return Array.from(document.fonts).filter((f) => f.family.startsWith('KaTeX') && f.status === 'loaded').length
  })
  const mermaidBox = mermaidOk ? await mermaid.boundingBox() : null
  const dir = `../../Test Report/screenshots/e2e/${info.project.name}`
  await page.screenshot({ path: `${dir}/editor-preview-katex-mermaid.png`, fullPage: true })
  const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)
  await info.attach('csp-result', {
    body: JSON.stringify({ katexOk, mermaidOk, katexFontsLoaded: fontsOk, mermaidBox, cspViolations: csp, consoleViolations: violations }, null, 2),
    contentType: 'application/json',
  })
  expect.soft(katexOk, 'KaTeX 수식이 그려져야 한다').toBe(true)
  expect.soft(mermaidOk, 'Mermaid 도식(blob: SVG 이미지)이 그려져야 한다').toBe(true)
  expect.soft(mermaidBox?.width ?? 0, 'Mermaid 도식 폭').toBeGreaterThan(20)
  expect.soft([...csp, ...violations], 'CSP 위반 없음').toEqual([])
})

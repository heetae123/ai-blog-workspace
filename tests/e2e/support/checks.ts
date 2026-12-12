import type { Page } from '@playwright/test'

export type LayoutReport = {
  overflow: { scrollWidth: number; clientWidth: number } | null
  narrowText: string[]
  syllableSplit: string[]
  smallTargets: string[]
  rawEnums: string[]
}

const RAW_ENUMS = ['NOT_CONNECTED', 'PENDING', 'FAILED', 'REVIEW_REQUIRED', 'PR_OPEN']

/** Runs in the page. All checks look only at rendered, visible elements. */
export async function layoutReport(page: Page, opts: { checkTargets: boolean }): Promise<LayoutReport> {
  return page.evaluate(
    ({ checkTargets, rawEnums }) => {
      const doc = document.documentElement
      const overflow = doc.scrollWidth > doc.clientWidth + 0 ? { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth } : null
      const hangul = /[\uAC00-\uD7A3]/
      const visible = (el: Element): boolean => {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) return false
        const cs = getComputedStyle(el)
        // Screen-reader-only text (1px box clipped to nothing) is hidden on purpose, not squeezed.
        const srOnly = r.width <= 1 && r.height <= 1 && cs.overflow === 'hidden'
        return !srOnly && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) !== 0
      }
      const label = (el: Element): string => {
        const t = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30)
        return `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}"${t}"`
      }
      const narrowText: string[] = []
      const syllableSplit: string[] = []
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = (n.textContent ?? '').trim()
        const parent = n.parentElement
        if (!parent || !hangul.test(text) || !visible(parent)) continue
        if (['SCRIPT', 'STYLE', 'OPTION'].includes(parent.tagName)) continue
        const compact = text.replace(/\s+/g, '')
        if (compact.length < 3) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0)
        if (rects.length === 0) continue
        const fs = parseFloat(getComputedStyle(parent).fontSize)
        const lines = new Set(rects.map((r) => Math.round(r.top / 4))).size
        const widest = Math.max(...rects.map((r) => r.width))
        // text is wrapped into lines of fewer than ~2 syllables: per-syllable splitting
        if (lines >= Math.min(compact.length, 4) && widest < fs * 2.2 && compact.length >= 3) syllableSplit.push(label(parent))
        const box = parent.getBoundingClientRect()
        if (box.width < fs * 2 && compact.length >= 2 && getComputedStyle(parent).display !== 'inline') narrowText.push(label(parent))
      }
      const smallTargets: string[] = []
      if (checkTargets) {
        const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=checkbox], [role=radio]'
        for (const el of Array.from(document.querySelectorAll(sel))) {
          if (!visible(el)) continue
          const cs = getComputedStyle(el)
          // hit area of a checkbox/radio includes its <label>
          let r = el.getBoundingClientRect()
          if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio') && el.labels && el.labels.length > 0) {
            const lr = el.labels[0].getBoundingClientRect()
            if (lr.height > r.height) r = lr
          }
          if (r.width <= 2 && r.height <= 2) continue // visually hidden (sr-only) control
          if (el.tagName === 'A' && cs.display === 'inline' && el.closest('p, li, dd, span')) continue // inline text link
          if (el.className && typeof el.className === 'string' && el.className.includes('skip')) continue
          if (el instanceof HTMLAnchorElement && el.textContent?.includes('본문으로 건너뛰기')) continue
          if (Math.round(r.height) < 44 || Math.round(r.width) < 44) smallTargets.push(`${label(el)} ${Math.round(r.width)}x${Math.round(r.height)}`)
        }
      }
      const shown = document.body.innerText
      const found = rawEnums.filter((e) => new RegExp(`(^|[^A-Za-z_])${e}($|[^A-Za-z_])`).test(shown))
      return { overflow, narrowText: [...new Set(narrowText)], syllableSplit: [...new Set(syllableSplit)], smallTargets: [...new Set(smallTargets)], rawEnums: found }
    },
    { checkTargets: opts.checkTargets, rawEnums: RAW_ENUMS },
  )
}

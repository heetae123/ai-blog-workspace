import { describe, expect, it } from 'vitest'

// Vite resolves every source file of the modules as raw text; no file system access is needed.
const sources = import.meta.glob('./**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

describe('A01-R08 module boundaries', () => {
  it('A01-R08 no module imports another module (only src/app and src/shared)', () => {
    const offenders: string[] = []
    for (const [file, text] of Object.entries(sources)) {
      const own = file.split('/')[1]
      for (const m of text.matchAll(/from\s+['"]\.\.\/(a\d+)\//g)) {
        if (m[1] !== own) offenders.push(`${file} -> ${m[1]}`)
      }
      for (const m of text.matchAll(/from\s+['"]\.\.\/\.\.\/modules\/(a\d+)\//g)) {
        if (m[1] !== own) offenders.push(`${file} -> ${m[1]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

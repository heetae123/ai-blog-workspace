import { describe, expect, it } from 'vitest'
import { extractDriveFileId, formatBytes, precheckFile, validateUrl } from './util'

const f = (name: string, size = 1000, type = '') => ({ name, size, type })

describe('A06-R04 upload pre-check', () => {
  it('accepts allowlisted extensions', () => {
    for (const n of ['a.png', 'a.JPG', 'a.jpeg', 'a.gif', 'a.webp', 'a.pdf', 'a.zip', 'a.docx', 'a.xlsx', 'a.pptx', 'a.txt', 'a.md', 'a.csv', 'a.json']) {
      expect(precheckFile(f(n))).toBeNull()
    }
  })
  it('rejects svg, html, executables and unknown extensions with Korean text', () => {
    expect(precheckFile(f('x.svg'))).toMatch(/SVG/)
    expect(precheckFile(f('x.png', 10, 'image/svg+xml'))).toMatch(/SVG/)
    expect(precheckFile(f('x.html'))).toMatch(/HTML/)
    expect(precheckFile(f('x.exe'))).toMatch(/올릴 수 없는 형식/)
    expect(precheckFile(f('noext'))).toMatch(/올릴 수 없는 형식/)
  })
  it('rejects empty, oversized files and oversized images', () => {
    expect(precheckFile(f('a.pdf', 0))).toMatch(/빈 파일/)
    expect(precheckFile(f('a.pdf', 50 * 1024 * 1024 + 1))).toMatch(/50MB/)
    expect(precheckFile(f('a.png', 20 * 1024 * 1024 + 1))).toMatch(/20MB/)
    expect(precheckFile(f('a.pdf', 30 * 1024 * 1024))).toBeNull()
    expect(precheckFile(f('a.png', 20 * 1024 * 1024))).toBeNull()
  })
  it('formats sizes', () => {
    expect(formatBytes(500)).toBe('500B')
    expect(formatBytes(50 * 1024 * 1024)).toBe('50MB')
  })
})

describe('A06-R01 reference URL validation', () => {
  it('accepts http and https', () => {
    expect(validateUrl('https://react.dev/learn?x=1#a')).toBeNull()
    expect(validateUrl('  http://example.com  ')).toBeNull()
  })
  it('rejects empty, other schemes, credentials, spaces, missing host and too long', () => {
    expect(validateUrl('')).toBeTruthy()
    expect(validateUrl('javascript:alert(1)')).toMatch(/http/)
    expect(validateUrl('ftp://example.com/a')).toMatch(/http/)
    expect(validateUrl('https://user:pw@example.com')).toMatch(/아이디/)
    expect(validateUrl('https://exa mple.com')).toMatch(/공백/)
    expect(validateUrl('example.com')).toBeTruthy()
    expect(validateUrl('https://')).toBeTruthy()
    expect(validateUrl(`https://example.com/${'a'.repeat(2000)}`)).toMatch(/2,000자/)
  })
})

describe('A06-R01 Drive id extraction', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUv'
  it('reads share links, open?id and bare ids', () => {
    expect(extractDriveFileId(`https://drive.google.com/file/d/${id}/view?usp=sharing`)).toBe(id)
    expect(extractDriveFileId(`https://docs.google.com/document/d/${id}/edit`)).toBe(id)
    expect(extractDriveFileId(`https://docs.google.com/spreadsheets/d/${id}/edit`)).toBe(id)
    expect(extractDriveFileId(`https://drive.google.com/open?id=${id}`)).toBe(id)
    expect(extractDriveFileId(id)).toBe(id)
  })
  it('returns null for junk', () => {
    expect(extractDriveFileId('')).toBeNull()
    expect(extractDriveFileId('https://example.com/')).toBeNull()
    expect(extractDriveFileId('짧음')).toBeNull()
  })
})

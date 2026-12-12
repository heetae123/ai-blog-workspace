import { convert, CONVERTER_VERSION } from '@aibw/converter'
import { describe, expect, it } from 'vitest'

// The browser uses the same converter build as the server CLI (AUD-02, A04-R06).
describe('shared converter wiring', () => {
  it('converts Markdown to a Tiptap document in the browser bundle', () => {
    const result = convert({ source: 'MARKDOWN', target: 'JSON', markdown: '# 제목\n\n본문' })
    expect(result.converter_version).toBe(CONVERTER_VERSION)
    expect(result.document?.doc.content?.[0]?.type).toBe('heading')
    expect(result.blocked).toBe(false)
  })
})

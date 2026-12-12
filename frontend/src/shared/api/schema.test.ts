import { describe, expect, it } from 'vitest'
import openapi from '../../../../docs/contracts/openapi.yaml?raw'
import schema from './schema.d.ts?raw'

const schemaFiles = import.meta.glob('../../../../docs/contracts/schemas/*.json', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>

// Same recipe as tools/gen-api/generate.mjs (contractsHash).
async function contractsHash(): Promise<string> {
  const parts = Object.entries(schemaFiles)
    .map(([path, text]) => [`schemas/${path.split('/').pop()}`, text] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
  const all = [['openapi.yaml', openapi] as const, ...parts]
  const enc = new TextEncoder()
  const chunks = all.flatMap(([name, text]) => [enc.encode(name), enc.encode(text.replace(/\r\n/g, '\n'))])
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let off = 0
  for (const c of chunks) {
    buf.set(c, off)
    off += c.length
  }
  const digest = await crypto.subtle.digest('SHA-256', buf)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

describe('generated API types', () => {
  it('A01-R11 schema.d.ts matches the current docs/contracts (run `npm run gen:api` if this fails)', async () => {
    const match = /contracts-sha256: ([0-9a-f]{64})/.exec(schema)
    expect(match, 'schema.d.ts has no contracts-sha256 header').not.toBeNull()
    expect(match?.[1]).toBe(await contractsHash())
  })
})

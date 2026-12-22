import type { ReactNode } from 'react'
import { Glyph, type GlyphName } from './Glyph'

export type StatusKind = 'ok' | 'warn' | 'error' | 'now' | 'run' | 'muted'

const ICON: Record<StatusKind, GlyphName> = { ok: 'check', warn: 'warn', error: 'warn', now: 'edit', run: 'sync', muted: 'ring' }

/** One state as icon + words. The icon's shape differs per kind, so the state never depends on color alone. */
export function Status({ kind, children, title }: { kind: StatusKind; children: ReactNode; title?: string }) {
  return (
    <span className={`st st-${kind}`} title={title}>
      <Glyph name={ICON[kind]} size={16} />
      <span>{children}</span>
    </span>
  )
}

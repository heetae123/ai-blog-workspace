import type { ReactNode } from 'react'
import { Glyph } from '../../shared/ui/Glyph'
import { useMediaQuery } from '../../shared/ui/useMediaQuery'

interface Props {
  title: string
  /** Short value beside the title. */
  value: string
  children: ReactNode
}

/** A section that is open on wide screens and folds to one line (title and value) on phones. */
export function Fold({ title, value, children }: Props) {
  const phone = useMediaQuery('(max-width: 768px)')
  if (!phone) {
    return (
      <section className="a07-part">
        <h3 className="a07-h3">
          {title} <span className="hint">{value}</span>
        </h3>
        {children}
      </section>
    )
  }
  return (
    <details className="a07-fold">
      <summary>
        <h3 className="a07-fold-name">{title}</h3>
        <span className="a07-fold-value">{value}</span>
        <Glyph name="chevron-down" />
      </summary>
      {children}
    </details>
  )
}

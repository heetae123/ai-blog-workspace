import type { ReactNode } from 'react'

/** One group of settings: what it is on the left, the controls on the right (stacked on a phone). */
export function SettingsSection({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section className="a10-set" aria-labelledby={id}>
      <div>
        <h2 id={id}>{title}</h2>
        {lead && <p className="hint">{lead}</p>}
      </div>
      <div>{children}</div>
    </section>
  )
}

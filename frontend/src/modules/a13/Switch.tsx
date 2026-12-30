import './switch.css'

/** On or off. The words beside it are its name; whether it is on is told by its shape and place, too. */
export function Switch({ on, labelledBy, busy, onChange }: { on: boolean; labelledBy: string; busy?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" className="a13-switch" aria-checked={on} aria-labelledby={labelledBy} aria-disabled={busy || undefined} onClick={() => !busy && onChange(!on)}>
      <span aria-hidden="true" />
    </button>
  )
}

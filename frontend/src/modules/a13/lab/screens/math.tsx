// The pieces a formula is written with, and the numbers of one problem that the formula screens put into them.
import { createContext, useContext, type ReactNode } from 'react'
import { Choice } from '../controls'
import type { Lab } from '../start'
import { asked, type Picks } from '../helpers'

/** Which of the tinted parts a screen is about; the others stand back. */
const Now = createContext<readonly number[] | undefined>(undefined)

/** A symbol, tinted as in the formula it belongs to. */
export function M({ c, children }: { c?: number; children: ReactNode }) {
  const now = useContext(Now)
  const part = c === undefined || !now ? '' : now.includes(c) ? ' lab-math--now' : ' lab-math--back'
  return <span className={c === undefined ? 'lab-math' : `lab-math lab-t${c}${part}`}>{children}</span>
}
export const Frac = ({ top, under }: { top: ReactNode; under: ReactNode }) => (
  <span className="lab-frac">
    <span>{top}</span>
    <span className="sr-only"> 나누기 </span>
    <span>{under}</span>
  </span>
)

export function Rule({ children, read, now }: { children: ReactNode; read?: string; now?: readonly number[] }) {
  return (
    <Now value={now}>
      <div className="lab-rule lab-rule--math">{children}</div>
      {read && (
        <p className="lab-read">
          <b>말로 읽으면</b> {read}
        </p>
      )}
    </Now>
  )
}

export function Symbols({ rows }: { rows: readonly (readonly [string, number | undefined, ReactNode, string?])[] }) {
  return (
    <dl className="lab-symbols">
      {rows.map(([symbol, tone, meaning, value]) => (
        <div key={symbol}>
          <dt>
            <M c={tone}>{symbol}</M>
          </dt>
          <dd>{meaning}</dd>
          <dd className="lab-symbol-value">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export const Chooser = ({ lab, picks, onPick, cell }: { lab: Lab; picks: Picks; onPick: (picks: Picks) => void; cell?: boolean }) => (
  <>
    <Choice label="문제 고르기" value={picks.problem} options={lab.problems.map((p, i) => [i, asked(p)] as const)} onChange={(problem) => onPick({ ...picks, problem })} />
    {cell && <Choice label="가운데 칸 고르기" value={picks.cell} options={Array.from({ length: lab.start.cells }, (_, c) => [c, `${c + 1}번 칸`] as const)} onChange={(c) => onPick({ ...picks, cell: c })} />}
    <p className="lab-hint">다른 것을 골라도 같은 방법으로 풀어 드려요.</p>
  </>
)

export const Step = ({ no, what, calc, result }: { no: number; what: string; calc: string; result: string }) => (
  <li className="lab-step">
    <span className="lab-no">{no}</span>
    <span>{what}</span>
    <span className="lab-nums">{calc}</span>
    <b>{result}</b>
  </li>
)

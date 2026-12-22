import { useState, type PointerEvent } from 'react'
import { Link } from 'react-router'
import { formatTime, segments, type Point } from './healthScale'
import { NOT_MEASURED } from './util'

interface LineChartProps {
  label: string
  points: Point[]
  /** Top of the axis; the axis always starts at 0. */
  max: number
  format: (v: number) => string
  axisFormat?: (v: number) => string
  /** Draws the top of the axis as a named limit. */
  limitLabel?: string
}

/** Single-series line. Text is HTML around a stretched SVG, so it never scales with the card. */
export function LineChart({ label, points, max, format, axisFormat = format, limitLabel }: LineChartProps) {
  const [hover, setHover] = useState<number | null>(null)
  const measured = points.filter((p): p is { t: number; v: number } => p.v !== null)
  const last = measured[measured.length - 1]
  const first = points[0]
  const end = points[points.length - 1]
  if (!last || !first || !end) return null

  const span = end.t - first.t
  const x = (t: number) => (span === 0 ? 100 : ((t - first.t) / span) * 100)
  const y = (v: number) => 100 - (Math.min(v, max) / max) * 100
  const runs = segments(points).map((run) => run.map((p) => `${x(p.t).toFixed(2)} ${y(p.v).toFixed(2)}`))
  const values = measured.map((p) => p.v)
  const active = measured.find((p) => p.t === hover)

  function onMove(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    if (box.width === 0) return
    const at = ((e.clientX - box.left) / box.width) * 100
    setHover(measured.reduce((best, p) => (Math.abs(x(p.t) - at) < Math.abs(x(best.t) - at) ? p : best)).t)
  }

  return (
    <div className="a11h-line">
      <div className="a11h-yaxis" aria-hidden="true">
        {[max, max / 2, 0].map((v) => (
          <span key={v}>{axisFormat(v)}</span>
        ))}
      </div>
      <div
        className="a11h-plot"
        role="img"
        aria-label={`${label} 선 그래프. ${formatTime(first.t)}부터 ${formatTime(end.t)}까지, 최근 측정 ${format(last.v)}, 최저 ${format(Math.min(...values))}, 최고 ${format(Math.max(...values))}`}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="a11h-grid" d={limitLabel ? 'M0 50H100M0 100H100' : 'M0 0H100M0 50H100M0 100H100'} />
          {limitLabel && <path className="a11h-limit" d="M0 0H100" />}
          {runs.map((run) => (
            <g key={run[0]}>
              <path className="a11h-area" d={`M${run[0].split(' ')[0]} 100L${run.join('L')}L${run[run.length - 1].split(' ')[0]} 100Z`} />
              <path className="a11h-stroke" d={`M${run.join('L')}`} />
            </g>
          ))}
        </svg>
        {limitLabel && <span className="a11h-limit-label">{limitLabel}</span>}
        <i className="a11h-dot" style={{ left: `${x(last.t)}%`, top: `${y(last.v)}%` }} />
        {active && (
          <>
            <i className="a11h-cross" style={{ left: `${x(active.t)}%` }} />
            <i className="a11h-dot" style={{ left: `${x(active.t)}%`, top: `${y(active.v)}%` }} />
            <span className={`a11h-tip${x(active.t) > 50 ? ' a11h-tip-left' : ''}`} style={{ left: `${x(active.t)}%` }}>
              <b>{format(active.v)}</b> {formatTime(active.t)}
            </span>
          </>
        )}
      </div>
      <div className="a11h-xaxis" aria-hidden="true">
        <span>{span > 0 && formatTime(first.t)}</span>
        <span>{formatTime(end.t)}</span>
      </div>
    </div>
  )
}

export interface BarRow {
  label: string
  value: number
  /** The list behind the number. */
  to: string
  alert?: boolean
}

export function BarList({ rows }: { rows: BarRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  return (
    <ul className="a11h-bars">
      {rows.map((r) => (
        <li key={r.label}>
          <Link to={r.to}>
            <span className="a11h-bar-name">{r.label}</span>
            <span className="a11h-bar">
              {r.value > 0 && <i className={r.alert ? 'a11h-fill-warn' : 'a11h-fill'} style={{ width: `${(r.value / max) * 70}%` }} />}
              <b>{r.value.toLocaleString()}건</b>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

export interface ColumnItem {
  id: string
  label: string
  /** null draws no column; `note` says why. */
  value: number | null
  note?: string
  title: string
}

export function Columns({ items, max, format, label }: { items: ColumnItem[]; max: number; format: (v: number) => string; label: string }) {
  return (
    <div className="a11h-columns">
      <div className="a11h-yaxis" aria-hidden="true">
        {[max, max / 2, 0].map((v) => (
          <span key={v}>{format(v)}</span>
        ))}
      </div>
      <ol className="a11h-cols" aria-label={label}>
        {items.map((it) => (
          <li key={it.id} title={it.title}>
            <span className="sr-only">{it.title}</span>
            <span className="a11h-col" aria-hidden="true">
              {it.value === null ? <b className="a11h-col-note">{it.note ?? NOT_MEASURED}</b> : <i className="a11h-fill" style={{ height: `${(it.value / max) * 100}%` }} />}
            </span>
            <span className="a11h-col-label" aria-hidden="true">
              {it.label}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

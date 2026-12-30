// A small line chart: lines over the rounds (or any x), their names at their ends.
import { useWidth } from '../hooks'

export interface Line {
  xs?: readonly number[] // the positions; 0, 1, 2, ... if absent
  ys: readonly number[]
  tone: string // a class that sets the colour
  name?: string
  dash?: string
  thick?: boolean
  arrow?: boolean // an arrow head at its end
}
export interface Spot {
  x: number
  y: number
  tone: string
  text?: string
  anchor?: 'start' | 'middle' | 'end'
  dx?: number
  dy?: number
}

export function Chart(props: {
  label: string
  lines: readonly Line[]
  x: readonly [number, number]
  y: readonly [number, number]
  xTicks: readonly (readonly [number, string])[]
  yTicks: readonly (readonly [number, string])[]
  xName?: string
  height: number
  spots?: readonly Spot[]
  mark?: number // an upright line at this x
  names?: number // room at the right for the names of the lines
}) {
  const [ref, width] = useWidth()
  const { lines, height } = props
  const ends = lines.filter((l) => l.name)
  // On narrow screens the names go under the picture.
  const beside = ends.length > 0 && width >= 420
  const left = 46
  const right = width - (beside ? (props.names ?? 120) : 16)
  const bottom = height - (props.xName ? 42 : 26)
  const x = (v: number) => left + ((v - props.x[0]) / (props.x[1] - props.x[0])) * (right - left)
  const y = (v: number) => bottom - ((v - props.y[0]) / (props.y[1] - props.y[0])) * (bottom - 16)
  const inside = (v: number) => Math.min(props.y[1], Math.max(props.y[0], v))
  const path = (l: Line) => l.ys.map((v, i) => `${i ? 'L' : 'M'}${x(l.xs?.[i] ?? i).toFixed(1)} ${y(inside(v)).toFixed(1)}`).join('')
  // The names at the ends of the lines, pushed apart where two lines end at the same height.
  const names = ends.map((l) => ({ line: l, at: y(inside(l.ys[l.ys.length - 1])) })).sort((a, b) => a.at - b.at)
  for (let i = 1; i < names.length; i++) names[i].at = Math.max(names[i].at, names[i - 1].at + 20)
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={height} role="img" aria-label={props.label}>
        {props.yTicks.map(([v, text]) => (
          <g key={v}>
            <line className={v === 0 ? 'lab-axis' : 'lab-grid'} x1={left} x2={right} y1={y(v)} y2={y(v)} />
            <text className="lab-tick" x={left - 8} y={y(v) + 5} textAnchor="end">
              {text}
            </text>
          </g>
        ))}
        {props.xTicks.map(([v, text]) => (
          <text key={v} className="lab-tick" x={x(v)} y={bottom + 20} textAnchor="middle">
            {text}
          </text>
        ))}
        {props.xName && (
          <text className="lab-tick" x={right} y={height - 4} textAnchor="end">
            {props.xName}
          </text>
        )}
        {props.mark !== undefined && <line className="lab-mark-line" x1={x(props.mark)} x2={x(props.mark)} y1={12} y2={bottom} />}
        {lines.map((l, i) => (
          <path key={i} className={`lab-line ${l.tone}${l.thick ? ' lab-line--thick' : ''}`} d={path(l)} strokeDasharray={l.dash} markerEnd={l.arrow ? `url(#lab-end-${l.tone})` : undefined} />
        ))}
        {lines
          .filter((l) => l.arrow)
          .map((l) => (
            <marker key={l.tone} id={`lab-end-${l.tone}`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto">
              <path className={`lab-arrow-head ${l.tone}`} d="M0 0L10 5L0 10z" />
            </marker>
          ))}
        {beside &&
          names.map(({ line, at }) => (
            <text key={line.name} className={`lab-line-name ${line.tone}`} x={right + 10} y={at + 5}>
              {line.name}
            </text>
          ))}
        {props.spots?.map((s, i) => (
          <g key={i}>
            <circle className={`lab-spot ${s.tone}`} cx={x(s.x)} cy={y(inside(s.y))} r="7" />
            {s.text && (
              <text className="lab-spot-name" x={x(s.x) + (s.dx ?? 0)} y={y(inside(s.y)) + (s.dy ?? -14)} textAnchor={s.anchor ?? 'middle'}>
                {s.text}
              </text>
            )}
          </g>
        ))}
      </svg>
      {!beside && ends.length > 0 && (
        <ul className="lab-legend">
          {ends.map((l) => (
            <li key={l.name}>
              <svg width="28" height="10" aria-hidden="true">
                <path className={`lab-line lab-line--thick ${l.tone}`} d="M1 5H27" strokeDasharray={l.dash} />
              </svg>
              {l.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}


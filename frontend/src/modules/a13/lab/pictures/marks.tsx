// A shape and a colour for every kind of word: the kinds are told apart without colour too.
import { GROUPS } from '../words'

const SHAPES = [
  '', // circle
  'M-.85-.85H.85V.85H-.85Z',
  'M0-1.15L1.1.8H-1.1Z',
  'M0-1.2L1.2 0L0 1.2L-1.2 0Z',
  'M0 1.15L1.1-.8H-1.1Z',
  'M-.4-1.1H.4V-.4H1.1V.4H.4V1.1H-.4V.4H-1.1V-.4H-.4Z',
  'M0-1.15L1.1-.35L.68.95H-.68L-1.1-.35Z',
]

export function Mark({ group, x, y, r, outline }: { group: number; x: number; y: number; r: number; outline?: boolean }) {
  const className = `lab-mark lab-g${group}${outline ? ' lab-mark--on' : ''}`
  return SHAPES[group] ? <path className={className} d={SHAPES[group]} transform={`translate(${x} ${y}) scale(${r})`} vectorEffect="non-scaling-stroke" /> : <circle className={className} cx={x} cy={y} r={r} />
}

export const Kinds = () => (
  <ul className="lab-legend">
    {GROUPS.map(([name], g) => (
      <li key={name}>
        <svg width="14" height="14" aria-hidden="true">
          <Mark group={g} x={7} y={7} r={5.5} />
        </svg>
        {name}
      </li>
    ))}
  </ul>
)

// Words as points: where the network has put them, seen as two numbers.
import { useWidth } from '../hooks'
import type { Point } from '../projection'
import { GROUP_OF, WORDS } from '../words'
import { placeLabels } from './labels'
import { Mark } from './marks'

export function WordMap(props: {
  label: string // what the picture shows, in words
  places: readonly Point[]
  scale: number // this distance from the middle reaches the edge
  ratio: number // height by width
  maxHeight?: number
  names?: readonly number[] // which words get their name; all if absent
  font?: number
  strong?: readonly number[] // the others are pale
  trails?: readonly { word: number; points: readonly Point[]; tone?: string }[]
  starts?: boolean // a small dot where each trail began
  lines?: readonly (readonly [number, number])[]
  toneOf?: (word: number) => string | undefined // a colour of its own instead of the kind
  onPick?: (word: number) => void
  selected?: number
}) {
  const { places, scale, ratio, maxHeight = 640, strong, trails = [], onPick, selected, toneOf, font = 14 } = props
  const [ref, width] = useWidth()
  const height = Math.round(Math.min(maxHeight, Math.max(220, width * ratio)))
  const size = width < 420 ? Math.min(font, 12) : font
  const at = ([x, y]: Point): [number, number] => [width / 2 + (x / scale) * width * 0.43, height / 2 - (y / scale) * height * 0.43]
  const points = places.map(at)
  const labels = placeLabels(points, WORDS, width, height, size, props.names)
  return (
    <div ref={ref} className="lab-picture">
      <svg width={width} height={height} role="img" aria-label={props.label}>
        {trails.map((trail) => (
          <path key={trail.word} className={`lab-trail ${trail.tone ?? `lab-g${GROUP_OF[trail.word]}`}`} d={trail.points.map((p, i) => `${i ? 'L' : 'M'}${at(p)[0].toFixed(1)} ${at(p)[1].toFixed(1)}`).join('')} />
        ))}
        {props.starts && trails.map((t) => <circle key={t.word} className={`lab-start ${t.tone ?? ''}`} cx={at(t.points[0])[0]} cy={at(t.points[0])[1]} r="3.5" />)}
        {props.lines?.map(([i, j]) => (
          <line key={`${i}-${j}`} className="lab-link" x1={points[i][0]} y1={points[i][1]} x2={points[j][0]} y2={points[j][1]} />
        ))}
        {labels.map((l) => l.lead && <line key={l.i} className="lab-lead" x1={l.lead[0]} y1={l.lead[1]} x2={l.lead[2]} y2={l.lead[3]} />)}
        {points.map(([x, y], i) => {
          const tone = toneOf?.(i)
          const pale = strong && !strong.includes(i) && i !== selected
          return (
            <g key={i} opacity={pale ? 0.4 : 1} onClick={onPick && (() => onPick(i))} className={onPick ? 'lab-pick' : undefined}>
              {onPick && <circle cx={x} cy={y} r="16" fill="transparent" />}
              {tone ? <circle className={`lab-dot ${tone}`} cx={x} cy={y} r={tone === 'lab-tone-other' ? 4.5 : 8} /> : <Mark group={GROUP_OF[i]} x={x} y={y} r={i === selected ? 10 : 6} outline={i === selected} />}
            </g>
          )
        })}
        {labels.map((l) => (
          <text key={l.i} className="lab-name" x={l.x} y={l.y} fontSize={size}>
            {WORDS[l.i]}
          </text>
        ))}
      </svg>
    </div>
  )
}


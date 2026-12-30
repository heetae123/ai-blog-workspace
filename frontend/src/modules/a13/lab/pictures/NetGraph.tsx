// The whole network: 25 words, 12 (or more) middle cells, 25 words, and the wires between them.
import { forward, best, type Net } from '../engine'
import { useTall, useWidth } from '../hooks'
import { num, percent } from '../format'
import { josa, V, WORDS } from '../words'
import { type Wire, wireName, wireValue } from '../helpers'


export function NetGraph({ net, shown, wire, onPick }: { net: Net; shown: readonly [number, number]; wire?: Wire; onPick?: (wire: Wire) => void }) {
  const [ref, width] = useWidth(832)
  const cells = net.cells
  const narrow = width < 560
  const tall = useTall(490, 860)
  const height = narrow ? 620 : Math.min(tall, Math.round(Math.max(640, width * 0.72)))
  const { h, p } = forward(net, shown[0], shown[1])
  const top = best(p)
  const xi = narrow ? 58 : 110
  const xh = narrow ? width * 0.43 : width * 0.42
  const xo = narrow ? width - 122 : width - Math.min(260, width * 0.3)
  const bar = Math.max(30, Math.min(narrow ? 34 : 170, width - xo - 130))
  const yi = (i: number) => 22 + (i * (height - 40)) / (V - 1)
  const yh = (c: number) => (cells === 1 ? height / 2 : 40 + (c * (height - 80)) / (cells - 1))
  const radius = Math.min(15, (height - 80) / cells / 2.4)
  const active: { wire: Wire; value: number; strength: number }[] = []
  for (const word of shown) for (let cell = 0; cell < cells; cell++) active.push({ wire: { side: 'in', word, cell }, value: net.a[word * cells + cell], strength: Math.abs(net.a[word * cells + cell]) * 2.6 })
  for (let cell = 0; cell < cells; cell++) {
    const value = net.out[top * cells + cell] * h[cell]
    active.push({ wire: { side: 'out', word: top, cell }, value, strength: Math.abs(value) * 2.4 })
  }
  const isChosen = (w: Wire) => wire !== undefined && w.side === wire.side && w.word === wire.word && w.cell === wire.cell
  if (wire && !active.some((l) => isChosen(l.wire))) active.push({ wire, value: wireValue(net, wire), strength: 1 })
  const ends = ({ side, word, cell }: Wire) => (side === 'in' ? { x1: xi, y1: yi(word), x2: xh, y2: yh(cell) } : { x1: xh, y1: yh(cell), x2: xo, y2: yi(word) })
  const faint: string[] = []
  for (let i = 0; i < V; i++)
    for (let c = 0; c < cells; c++) {
      if (!shown.includes(i)) faint.push(`M${xi} ${yi(i)}L${xh} ${yh(c)}`)
      if (i !== top) faint.push(`M${xh} ${yh(c)}L${xo} ${yi(i)}`)
    }
  const label = `작은 신경망 그림. 보여 준 낱말은 ${josa(WORDS[shown[0]], '과')} ${WORDS[shown[1]]}, 가운데 칸은 ${cells}개. 가장 그럴듯한 낱말은 ‘${WORDS[top]}’ ${percent(p[top], 0)}.${wire ? ` 고른 전선 ${wireName(wire)}의 값은 ${num(wireValue(net, wire), 2)}.` : ''}`
  const size = (on: boolean) => (narrow ? (on ? 14 : 11.5) : on ? 17 : 13.5)
  return (
    <div ref={ref} className="lab-picture lab-net">
      <div className="lab-net-heads" aria-hidden="true">
        <span style={{ left: Math.max(0, xi - 70) }}>보여 준 낱말</span>
        <span style={{ left: xh, transform: 'translateX(-50%)' }}>가운데 칸</span>
        <span style={{ right: 0 }}>{narrow ? '빈칸의 낱말' : '빈칸에 들어갈 낱말'}</span>
      </div>
      <svg width={width} height={height} role="img" aria-label={label}>
        <path className="lab-faint" d={faint.join('')} />
        {active.map(({ wire: w, value, strength }) => {
          const chosen = isChosen(w)
          return (
            <line
              key={`${w.side}-${w.word}-${w.cell}`}
              className={`lab-wire ${value >= 0 ? 'lab-wire--on' : 'lab-wire--off'}`}
              {...ends(w)}
              strokeWidth={chosen ? 9 : Math.max(0.7, strength)}
              strokeDasharray={value >= 0 ? undefined : chosen ? '16 5' : '9 3'}
              opacity={wire && !chosen ? 0.28 : 0.85}
            />
          )
        })}
        {onPick && active.map(({ wire: w }) => <line key={`${w.side}-${w.word}-${w.cell}`} className="lab-hit" {...ends(w)} onClick={() => onPick(w)} />)}
        {WORDS.map((text, i) => {
          const on = shown.includes(i)
          const first = i === top
          return (
            <g key={text}>
              <circle className={on ? 'lab-node lab-node--on' : 'lab-node'} cx={xi} cy={yi(i)} r={on ? 10 : 7} />
              <text className={on ? 'lab-word lab-word--on' : 'lab-word'} x={xi - 14} y={yi(i) + 5} textAnchor="end" fontSize={size(on)}>
                {text}
              </text>
              <circle className={first ? 'lab-node lab-node--on' : 'lab-node'} cx={xo} cy={yi(i)} r={first ? 10 : 7} />
              <text className={first ? 'lab-word lab-word--on' : 'lab-word'} x={xo + 14} y={yi(i) + 5} fontSize={size(first)}>
                {text}
              </text>
              <rect className={first ? 'lab-bar lab-bar--top' : 'lab-bar'} x={xo + (narrow ? 58 : 74)} y={yi(i) - 6} width={Math.max(1.5, p[i] * bar)} height={12} rx={3} />
              {p[i] >= 0.03 && (
                <text className="lab-share" x={xo + (narrow ? 62 : 80) + p[i] * bar} y={yi(i) + 5} fontSize={narrow ? 11.5 : 13.5}>
                  {percent(p[i], 0)}
                </text>
              )}
            </g>
          )
        })}
        {Array.from(h, (v, c) => (
          <g key={c}>
            <circle className={v >= 0 ? 'lab-cell lab-cell--on' : 'lab-cell lab-cell--off'} cx={xh} cy={yh(c)} r={radius} style={{ fillOpacity: 0.12 + Math.abs(v) * 0.8 }} strokeDasharray={v >= 0 ? undefined : '3 2'} />
            {radius >= 9 && (
              <text className={Math.abs(v) > 0.55 ? 'lab-cell-no lab-cell-no--strong' : 'lab-cell-no'} x={xh} y={yh(c) + 4.5} textAnchor="middle">
                {c + 1}
              </text>
            )}
          </g>
        ))}
      </svg>
      <ul className="lab-legend">
        <li>
          <svg width="28" height="8" aria-hidden="true">
            <line className="lab-wire lab-wire--on" x1="0" y1="4" x2="28" y2="4" strokeWidth="5" />
          </svg>
          다음 칸을 켜는 전선(실선)
        </li>
        <li>
          <svg width="28" height="8" aria-hidden="true">
            <line className="lab-wire lab-wire--off" x1="0" y1="4" x2="28" y2="4" strokeWidth="5" strokeDasharray="9 3" />
          </svg>
          다음 칸을 끄는 전선(끊긴 선)
        </li>
        <li>굵을수록 힘이 셉니다</li>
      </ul>
    </div>
  )
}

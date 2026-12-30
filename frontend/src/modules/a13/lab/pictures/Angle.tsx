// Two arrows and the angle between them: how much alike two things are.
import { Box } from '../controls'
import { num } from '../format'
import { josa } from '../words'

export function Angle({ one, two, value, tone }: { one: string; two: string; value: number; tone: string }) {
  const degrees = (Math.acos(Math.max(-1, Math.min(1, value))) * 180) / Math.PI
  const origin = degrees > 90 ? [140, 190] : [70, 190]
  const reach = 140
  const r = (degrees * Math.PI) / 180
  const tip = [origin[0] + reach * Math.cos(r), origin[1] - reach * Math.sin(r)]
  const arc = 44
  const marker = `lab-angle-${tone}`
  return (
    <Box title={`${josa(one, '과')} ${two}`} aside={<b className={tone}>{num(value, 2)}</b>}>
      <svg className="lab-angle" viewBox="0 0 340 214" role="img" aria-label={`${one} 화살표와 ${two} 화살표 사이의 각도는 ${degrees.toFixed(0)}도, 비슷함은 ${num(value, 2)}입니다.`}>
        <defs>
          {[`${marker}-a`, `${marker}-b`].map((id, i) => (
            <marker key={id} id={id} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto">
              <path className={`lab-arrow-head ${i ? tone : 'lab-tone-ink'}`} d="M0 0L10 5L0 10z" />
            </marker>
          ))}
        </defs>
        <path className="lab-arc" d={`M${origin[0] + arc} ${origin[1]}A${arc} ${arc} 0 0 0 ${origin[0] + arc * Math.cos(r)} ${origin[1] - arc * Math.sin(r)}`} />
        <line className="lab-arrow lab-tone-ink" x1={origin[0]} y1={origin[1]} x2={origin[0] + reach} y2={origin[1]} markerEnd={`url(#${marker}-a)`} />
        <line className={`lab-arrow ${tone}`} x1={origin[0]} y1={origin[1]} x2={tip[0]} y2={tip[1]} markerEnd={`url(#${marker}-b)`} />
        <text className="lab-name" x={origin[0] + reach + 10} y={origin[1] + 6} fontSize="17">
          {one}
        </text>
        <text className={`lab-line-name ${tone}`} x={tip[0] + (degrees > 90 ? -10 : 10)} y={Math.max(18, tip[1] - 4)} textAnchor={degrees > 90 ? 'end' : 'start'} fontSize="17">
          {two}
        </text>
        <text className="lab-name" x={origin[0] + arc * 1.35 * Math.cos(r / 2) + 4} y={origin[1] - arc * 1.35 * Math.sin(r / 2)} fontSize="16">
          {degrees.toFixed(0)}도
        </text>
      </svg>
    </Box>
  )
}

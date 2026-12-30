// The controls and boxes of the learning screens. Everything that can be moved is a native control.
import { useId, type CSSProperties, type ReactNode } from 'react'

export function Slider(props: {
  label: string
  en?: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
  text: string // the value as it is read
  was?: string // the value before the change
  first?: number // where the first value is marked on the line
  hint?: ReactNode
}) {
  const { label, en, value, min, max, step = 1, onChange, text, was, first, hint } = props
  const id = useId()
  return (
    <div className="lab-knob">
      <div className="lab-knob-head">
        <span>
          <label htmlFor={id}>{label}</label>
          {en && (
            <span className="lab-en" lang="en">
              {en}
            </span>
          )}
        </span>
        <span className="lab-knob-value">
          {was !== undefined && (
            <s>
              <span className="sr-only">바꾸기 전 </span>
              {was}
            </s>
          )}
          <b className={was !== undefined ? 'lab-blue' : undefined}>{text}</b>
        </span>
      </div>
      <div className="lab-range">
        {first !== undefined && <i aria-hidden="true" style={{ '--at': (first - min) / (max - min) } as CSSProperties} />}
        <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => onChange(Number(e.target.value))} />
      </div>
      {hint && (
        <p className="lab-hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  )
}

export function Choice<T extends string | number>(props: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  const id = useId()
  const { value, options, onChange } = props
  return (
    <div className="lab-choice">
      <label htmlFor={id}>{props.label}</label>
      <select id={id} value={value} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </div>
  )
}

/** One of a few, as cards: radio buttons underneath. */
export function Cards<T extends string>(props: { legend: string; value: T; options: readonly { value: T; title: string; text: ReactNode }[]; onChange: (value: T) => void; hideLegend?: boolean }) {
  const name = useId()
  return (
    <fieldset className="lab-cards">
      <legend className={props.hideLegend ? 'sr-only' : undefined}>{props.legend}</legend>
      {props.options.map((o) => (
        <label key={o.value} className={o.value === props.value ? 'lab-card lab-card--on' : 'lab-card'}>
          <input type="radio" name={name} checked={o.value === props.value} onChange={() => props.onChange(o.value)} />
          <span>
            <b>{o.title}</b>
            <small>{o.text}</small>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

export const Say = ({ children, warn }: { children: ReactNode; warn?: boolean }) => <div className={warn ? 'lab-say lab-say--warn' : 'lab-say'}>{children}</div>

export const Box = ({ title, no, aside, children, className }: { title?: ReactNode; no?: number; aside?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={className ? `lab-box ${className}` : 'lab-box'}>
    {title && (
      <div className="lab-box-head">
        <h2>
          {no !== undefined && <span className="lab-no">{no}</span>}
          {title}
        </h2>
        {aside && <span className="lab-aside">{aside}</span>}
      </div>
    )}
    {children}
  </section>
)

/** The note that every figure belongs to a practice network. */
export const PracticeNote = () => (
  <Say warn>
    원리를 보는 <b>연습용</b>이에요. 여기서 바꿔도 내 글에 대한 답은 달라지지 않아요.
  </Say>
)

export const Rounding = () => <p className="lab-small">숫자는 셋째 자리까지만 적어서, 계산기로 하면 끝자리가 1쯤 다를 수 있어요.</p>


// The pieces that the screens of the settings share.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { MAX_QUESTION } from '../../../../shared/ask'
import { ErrorState, LoadingState } from '../../../../shared/ui/StateViews'
import { Slider } from '../controls'
import { useQuestion, type LabTry } from './data'
import { OPTIONS } from './options'
import { changesOf, knobOf, START, textOf, useRecipe, valueOf, type KnobName, type Part } from './recipe'
import { sidePath } from './views'
import './tune.css'

// ---- controls ----

/** The three cards of a part. The basic one has a tag; a value that was set by its number is a card as well. `isPlain`:
 *  without the way to the numbers. */
export function Options({ part, isPlain }: { part: Part; isPlain?: boolean }) {
  const { recipe, change } = useRecipe()
  const { knob: name, options } = OPTIONS[part]
  const knob = knobOf(name)
  const group = useId()
  const value = valueOf(recipe, knob)
  const others = changesOf(recipe).filter((k) => k.part === part && k.name !== name)
  const isOwn = !options.some((o) => o.value === value)
  const cards = isOwn ? [...options, { value: Number(value), title: '직접 정한 값', text: textOf(recipe, knob) }] : options
  return (
    <>
      <fieldset className="lab-options">
        <legend className="sr-only">{knob.label}</legend>
        {cards.map((o) => (
          <label key={o.value} className={o.value === value ? 'lab-option lab-option--on' : 'lab-option'}>
            <input type="radio" name={group} checked={o.value === value} onChange={() => change(name, o.value)} />
            <span>
              <b>{o.title}</b>
              {o.value === valueOf(START, knob) && <span className="lab-tag">기본 값</span>}
              <small>{o.text}</small>
            </span>
            <i aria-hidden="true">{o.value === value ? '✓' : ''}</i>
          </label>
        ))}
      </fieldset>
      {!isPlain && (
        <Link className="lab-more" to={sidePath(part, 'knobs')}>
          숫자로 직접 정하기{others.length > 0 && ` (${others.length}개 바꿈)`} ›
        </Link>
      )}
    </>
  )
}

/** One setting by its number. A range is a slider, one of a few are buttons side by side. */
export function KnobControl({ name, hint }: { name: KnobName; hint?: ReactNode }) {
  const { recipe, change, undo } = useRecipe()
  const knob = knobOf(name)
  const value = valueOf(recipe, knob)
  const first = valueOf(START, knob)
  return (
    <>
      {knob.options ? (
        <Segments label={knob.label} en={knob.en} value={value} options={knob.options} onChange={(v) => change(name, v)} hint={hint} />
      ) : (
        <Slider
          label={knob.label}
          en={knob.en}
          value={Number(value)}
          min={knob.min!}
          max={knob.max!}
          step={knob.step}
          // Tenths do not add up exactly.
          onChange={(v) => change(name, Number(v.toFixed(2)))}
          text={textOf(recipe, knob)}
          was={value !== first ? textOf(START, knob) : undefined}
          first={Number(first)}
          hint={hint}
        />
      )}
      <button type="button" className="lab-small-button" disabled={value === first} onClick={() => undo(name)}>
        기본 값({textOf(START, knob)})으로 되돌리기
      </button>
    </>
  )
}

/** One of a few, side by side: radio buttons underneath. */
export function Segments<T extends string | number>(props: { label: string; en?: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; hint?: ReactNode }) {
  const name = useId()
  return (
    <fieldset className="lab-segments">
      <legend>
        <b>{props.label}</b>
        {props.en && (
          <span className="lab-en" lang="en">
            {props.en}
          </span>
        )}
      </legend>
      <div className="lab-segments-row">
        {props.options.map(([value, text]) => (
          <label key={value} className={value === props.value ? 'lab-segment lab-segment--on' : 'lab-segment'}>
            <input type="radio" name={name} checked={value === props.value} onChange={() => props.onChange(value)} />
            {text}
          </label>
        ))}
      </div>
      {props.hint && <p className="lab-hint">{props.hint}</p>}
    </fieldset>
  )
}

// ---- the question, and whose texts these are ----

const whoseOf = (data: LabTry) => `${data.source === 'example' ? '예제 글' : '내 글'} ${data.n_texts}편에서`

/** Whose texts the numbers are about. */
export function Source({ data }: { data: LabTry }) {
  if (data.source === 'example') return <p className="lab-small">아직 쓴 글이 없어서 예제 글 {data.n_texts}편으로 보여 드려요. 글을 쓰면 내 글로 바뀝니다.</p>
  return (
    <p className="lab-small">
      내 글 {data.n_texts}편으로 계산한 진짜 숫자예요.
      {data.left_out > 0 && ` 오래된 글 ${data.left_out}편은 빼고, 최근 것만 썼어요.`}
    </p>
  )
}

/** The question that a picture is about. Another one can be typed in its place. */
export function Asked({ data }: { data: LabTry }) {
  const { ask } = useQuestion()
  const [typed, setTyped] = useState<string>()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  const isOpen = typed !== undefined
  useEffect(() => {
    if (isOpen) input.current?.focus()
    else if (wasOpen.current) opener.current?.focus()
    wasOpen.current = isOpen
  }, [isOpen])
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (typed?.trim()) ask(typed)
    setTyped(undefined)
  }
  if (!isOpen) {
    return (
      <div className="lab-asked">
        <p>
          질문 <b>“{data.question}”</b> <span className="lab-muted">{whoseOf(data)} 찾았어요</span>
        </p>
        <button type="button" ref={opener} onClick={() => setTyped('')}>
          다른 질문으로
        </button>
      </div>
    )
  }
  return (
    <form className="lab-asked" onSubmit={send}>
      <label htmlFor={id}>다른 질문</label>
      <input ref={input} id={id} type="text" maxLength={MAX_QUESTION} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      <button type="submit" className="lab-asked-go" disabled={!typed.trim()}>
        이 질문으로
      </button>
      <button type="button" onClick={() => setTyped(undefined)}>
        취소
      </button>
    </form>
  )
}

/** The pictures once the numbers are there. They stay, a little paler, while others are on their way. */
export function Numbers<T>({ of, children }: { of: { data: T | undefined; isLate?: boolean; isError: boolean; retry: () => void }; children: (data: T) => ReactNode }) {
  if (of.isError) return <ErrorState message="지금은 실험할 수 없어요. 글쓰기와 저장, 발행은 그대로 됩니다." onRetry={of.retry} />
  if (!of.data) return <LoadingState label="계산하는 중…" />
  return (
    <div className={of.isLate ? 'lab-numbers lab-numbers--late' : 'lab-numbers'} aria-busy={of.isLate || undefined}>
      {children(of.data)}
    </div>
  )
}

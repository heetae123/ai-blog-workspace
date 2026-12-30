import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { MAX_QUESTION, readyQuery, tidyQuestion } from '../../shared/ask'
import { Glyph } from '../../shared/ui/Glyph'
import { useMediaQuery } from '../../shared/ui/useMediaQuery'
import { ASK } from './text'

interface Props {
  /** Answers come from the posts. */
  withPosts: boolean
  /** A conversation goes on. */
  on: boolean
  /** The last question is still being sent: what is typed stays until it can be sent, too. */
  busy: boolean
  onSend: (question: string) => void
  /** The box is ready to be typed in whenever this changes. */
  place: string
}

/** The box for a question. It looks and works like the one a post is written with (a02/Composer). */
export function Composer({ withPosts, on, busy, onSend, place }: Props) {
  const client = useQueryClient()
  const area = useRef<HTMLTextAreaElement>(null)
  const noteId = useId()
  const narrow = useMediaQuery('(max-width: 768px)')
  const [text, setText] = useState('')
  const [empty, setEmpty] = useState(false)
  const full = text.length >= MAX_QUESTION // what was pasted has been cut without a word

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  // Not on a phone, where the keyboard would cover half of the page.
  useEffect(() => {
    if (window.matchMedia?.('(pointer: fine)').matches) area.current?.focus({ preventScroll: true })
  }, [place])

  const send = () => {
    const question = tidyQuestion(text)
    area.current?.focus({ preventScroll: true })
    if (!question) return setEmpty(true)
    if (busy) return
    setText('')
    onSend(question)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    send()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    // The Enter that ends a Korean syllable is not one that sends (229 in browsers that end it before the key).
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
    e.preventDefault()
    if (!e.repeat) send()
  }

  return (
    <div className="a13-composer-wrap">
      <form className="a13-composer" aria-label={ASK.title} onSubmit={submit}>
        <textarea
          ref={area}
          rows={1}
          aria-label={withPosts ? ASK.box : ASK.boxOff}
          aria-invalid={empty || undefined}
          aria-describedby={empty || full ? noteId : undefined}
          autoComplete="off"
          maxLength={MAX_QUESTION}
          placeholder={!on ? (withPosts ? ASK.placeholder : ASK.placeholderOff) : narrow ? ASK.placeholderOnShort : ASK.placeholderOn}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setEmpty(false)
          }}
          onKeyDown={onKeyDown}
          onFocus={() => void client.query(readyQuery).catch(() => undefined)}
        />
        <button type="submit" className="btn a13-send" aria-disabled={busy || undefined}>
          <Glyph name="up" size={20} />
          {ASK.send}
        </button>
      </form>
      <div className="a13-composer-note">
        {empty ? (
          <p id={noteId} className="field-error" role="alert">
            {ASK.empty}
          </p>
        ) : full ? (
          <p id={noteId} role="status">
            {ASK.full(MAX_QUESTION)}
          </p>
        ) : (
          <p>{ASK.care}</p>
        )}
        <p className="a13-keys" aria-hidden="true">
          <b>Enter</b> {ASK.keys.enter} · <b>Shift Enter</b> {ASK.keys.shiftEnter}
        </p>
      </div>
    </div>
  )
}

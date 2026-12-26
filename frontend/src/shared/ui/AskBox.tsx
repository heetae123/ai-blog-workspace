import { useId, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { askKeys, askPath, MAX_QUESTION, readyQuery, tidyQuestion } from '../ask'
import { Glyph } from './Glyph'
import { useMediaQuery } from './useMediaQuery'

interface Props {
  /** The question that is being answered on this page. */
  question?: string
  /** What to say when nothing was typed. Without it an empty box leads to the page that explains it. */
  emptyText?: string
}

/** The box for a question about one's own posts. It always leads to /ask, where the answer appears. */
export function AskBox({ question = '', emptyText }: Props) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const narrow = useMediaQuery('(max-width: 768px)')
  const input = useRef<HTMLInputElement>(null)
  const problemId = useId()
  const [text, setText] = useState(question)
  const [seen, setSeen] = useState(question)
  const [empty, setEmpty] = useState(false)
  // Another question came with the address (back, forward, an example that was pressed).
  if (question !== seen) {
    setSeen(question)
    setText(question)
    setEmpty(false)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const asked = tidyQuestion(text)
    if (!asked && emptyText) {
      setEmpty(true)
      input.current?.focus()
      return
    }
    setEmpty(false)
    // Asked by hand is asked anew, also when the same question has been answered before: the posts may have changed.
    if (asked) void client.resetQueries({ queryKey: askKeys.asked(asked) })
    void navigate(askPath(asked), { replace: asked !== '' && asked === question })
  }

  return (
    <form className="ask-box" aria-label="내 글에 물어보기" onSubmit={submit}>
      <Glyph name="ask" size={24} />
      <input
        ref={input}
        type="text"
        aria-label="내 글에 물어볼 질문"
        aria-invalid={empty || undefined}
        aria-describedby={empty ? problemId : undefined}
        autoComplete="off"
        maxLength={MAX_QUESTION}
        placeholder={narrow ? '내 글에 물어보세요' : '내 글에서 궁금한 것을 물어보세요'}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setEmpty(false)
        }}
        onFocus={() => void client.query(readyQuery).catch(() => undefined)}
      />
      <button type="submit">물어보기</button>
      {empty && (
        <p id={problemId} className="field-error" role="alert">
          {emptyText}
        </p>
      )}
    </form>
  )
}

import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { askPath, MAX_QUESTION, readyQuery, tidyQuestion, useAskAnew } from '../ask'
import { Glyph } from './Glyph'
import { useMediaQuery } from './useMediaQuery'

/** The box for a question about one's own posts, for other pages. It leads to /ask, where a conversation begins; an empty one leads to the page that explains it. */
export function AskBox() {
  const navigate = useNavigate()
  const client = useQueryClient()
  const askAnew = useAskAnew()
  const narrow = useMediaQuery('(max-width: 768px)')
  const [text, setText] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const asked = tidyQuestion(text)
    askAnew(asked)
    void navigate(askPath(asked))
  }

  return (
    <form className="ask-box" aria-label="내 글에 물어보기" onSubmit={submit}>
      <Glyph name="ask" size={24} />
      <input
        type="text"
        aria-label="내 글에 물어볼 질문"
        aria-describedby={text.length >= MAX_QUESTION ? 'ask-box-full' : undefined}
        autoComplete="off"
        maxLength={MAX_QUESTION}
        placeholder={narrow ? '내 글에 물어보세요' : '내 글에서 궁금한 것을 물어보세요'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={() => void client.query(readyQuery).catch(() => undefined)}
      />
      <button type="submit">물어보기</button>
      {text.length >= MAX_QUESTION && (
        <p id="ask-box-full" className="hint" role="status">
          질문은 {MAX_QUESTION}자까지 쓸 수 있습니다.
        </p>
      )}
    </form>
  )
}

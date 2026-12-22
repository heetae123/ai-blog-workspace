import { useLayoutEffect, useRef } from 'react'

interface Props {
  value: string
  readOnly: boolean
  onChange: (title: string) => void
  /** Enter: on to the composer. */
  onEnter: () => void
}

/** The post title at the top of the document. A growing textarea, so a long title wraps and stays readable; it never holds a line break. */
export function TitleField({ value, readOnly, onChange, onEnter }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const fit = () => {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return undefined
    let width = el.clientWidth
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      fit()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [value])

  return (
    <textarea
      ref={ref}
      className="a02-title"
      rows={1}
      placeholder="제목 없음"
      aria-label="제목"
      maxLength={250}
      value={value}
      readOnly={readOnly}
      onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, ' '))}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
        e.preventDefault()
        onEnter()
      }}
    />
  )
}

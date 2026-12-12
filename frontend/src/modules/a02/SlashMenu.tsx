import type { SlashState } from './slash'

/** Popup list of the slash menu. Keyboard handling is in the suggestion plugin (arrows, Enter, Esc). */
export function SlashMenu({ state }: { state: SlashState }) {
  const rect = state.rect?.() ?? null
  const style = rect ? { top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - 280)) } : undefined
  return (
    <div className="a02-slash" role="listbox" aria-label="블록 넣기" style={style}>
      {state.items.length === 0 ? (
        <p className="text hint a02-slash-empty">맞는 항목이 없습니다.</p>
      ) : (
        state.items.map((item, i) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={i === state.index}
            className={`a02-slash-item${i === state.index ? ' is-active' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => state.select(item)}
          >
            <span className="a02-slash-label">{item.label}</span>
            <span className="a02-slash-hint">{item.hint}</span>
          </button>
        ))
      )}
    </div>
  )
}

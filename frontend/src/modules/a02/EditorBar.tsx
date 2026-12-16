// Slim sticky top bar of the editor: inline title, save status, 미리보기 / 발행 and the "⋯" menu that holds everything else.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Mode } from './session'

export interface MenuActions {
  /** Where the old back link went: the post detail, or the post list for a new post. */
  backTo: string
  backLabel: string
  locked: boolean
  canMarkVersion: boolean
  /** "글 정보" (the shell's right panel) is offered only when the route registered it. */
  onOpenInfo: (() => void) | null
  metaOpen: boolean
  onToggleMeta: () => void
  onMarkdown: () => void
  /** Back to block editing from the Markdown view. */
  onBlocks: () => void
  onMarkVersion: () => void
  onExport: () => void
  onSave: () => void
}

interface Props {
  title: string
  titleReadOnly: boolean
  onTitle: (title: string) => void
  onTitleEnter: () => void
  status: ReactNode
  statusNote: string | null
  tone: string
  view: Mode
  onPreview: () => void
  onBackToEdit: () => void
  /** Why publishing is not possible now, or null. The button stays focusable and says the reason when pressed. */
  publishReason: string | null
  onPublish: () => void
  onPublishBlocked: (reason: string) => void
  menu: MenuActions
}

export function EditorBar({ title, titleReadOnly, onTitle, onTitleEnter, status, statusNote, tone, view, onPreview, onBackToEdit, publishReason, onPublish, onPublishBlocked, menu }: Props) {
  const [open, setOpen] = useState(false)
  const uid = useId()
  const menuId = `${uid}-menu`
  const button = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)

  // aria-disabled items stay in the arrow-key order so a screen reader announces them as unavailable.
  const items = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) button.current?.focus()
  }

  // Outside pointer press and Esc close the menu; Esc hands focus back to the button.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        button.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // Focus the first usable item once the menu is shown.
  useEffect(() => {
    if (open) items()[0]?.focus()
  }, [open])

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const go = (i: number) => {
      e.preventDefault()
      all[(i + all.length) % all.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Tab') {
      // Focus goes back to the ⋯ button (the next Tab continues from there).
      e.preventDefault()
      close(true)
    }
  }

  const pick = (fn: () => void) => () => {
    close(true)
    fn()
  }
  /** Props of a button item: unavailable items stay focusable (aria-disabled) and ignore activation. */
  const item = (fn: () => void, unavailable = false) => ({
    role: 'menuitem' as const,
    className: 'a02-menu-item',
    'aria-disabled': unavailable || undefined,
    onClick: unavailable ? undefined : pick(fn),
  })

  const reasonId = `${uid}-publish-reason`
  return (
    <div className="a02-topbar">
      <input
        className="a02-title"
        type="text"
        placeholder="제목 없음"
        aria-label="제목"
        maxLength={250}
        value={title}
        readOnly={titleReadOnly}
        title={title || undefined}
        onChange={(e) => onTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onTitleEnter()
          }
        }}
      />
      <p className={`a02-status a02-status-${tone}`} role="status" aria-live="polite" data-testid="a02-save-status">
        <span>{status}</span>
        {statusNote && (
          <span className="a02-status-note" data-testid="a02-drive-status">
            {statusNote}
          </span>
        )}
      </p>
      <div className="a02-barend">
        {view === 'PREVIEW' ? (
          <button type="button" className="btn btn-quiet a02-pill" onClick={onBackToEdit}>
            편집으로
          </button>
        ) : (
          <button type="button" className="btn btn-quiet a02-pill" onClick={onPreview}>
            미리보기
          </button>
        )}
        <button
          type="button"
          className="btn a02-publish a02-pill"
          aria-disabled={publishReason !== null}
          aria-describedby={publishReason ? reasonId : undefined}
          onClick={() => {
            if (publishReason !== null) onPublishBlocked(publishReason)
            else onPublish()
          }}
        >
          발행
        </button>
        {publishReason && (
          <span id={reasonId} className="a02-sr-only">
            {publishReason}
          </span>
        )}
        <div className="a02-more" ref={box}>
          <button
            ref={button}
            type="button"
            className="btn btn-quiet btn-icon a02-more-btn"
            aria-label="더 보기"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={open ? menuId : undefined}
            onClick={() => setOpen((v) => !v)}
          >
            <span aria-hidden="true">⋯</span>
          </button>
          {open && (
            <div id={menuId} ref={list} className="a02-menu" role="menu" aria-label="더 보기" onKeyDown={onMenuKey}>
              {view === 'MARKDOWN' ? (
                <button type="button" {...item(menu.onBlocks)}>
                  블록 편집으로
                </button>
              ) : (
                <button type="button" {...item(menu.onMarkdown)}>
                  Markdown 원문
                </button>
              )}
              <button type="button" {...item(menu.onToggleMeta)}>
                {menu.metaOpen ? '분류·태그 닫기' : '분류·태그'}
              </button>
              {menu.onOpenInfo && (
                <button type="button" {...item(menu.onOpenInfo)}>
                  글 정보
                </button>
              )}
              <hr className="a02-menu-sep" />
              <button type="button" {...item(menu.onMarkVersion, menu.locked || !menu.canMarkVersion)}>
                중요 버전으로 지정
              </button>
              <button type="button" {...item(menu.onExport)}>
                Markdown 내보내기
              </button>
              <button type="button" {...item(menu.onSave, menu.locked)}>
                지금 저장
              </button>
              <hr className="a02-menu-sep" />
              <Link
                role="menuitem"
                className="a02-menu-item"
                to={menu.backTo}
                onClick={() => setOpen(false)}
                onKeyDown={(e) => {
                  // Links activate with Enter only; menu items also take Space.
                  if (e.key === ' ') {
                    e.preventDefault()
                    e.currentTarget.click()
                  }
                }}
              >
                {menu.backLabel}
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

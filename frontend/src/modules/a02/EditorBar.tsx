// Slim sticky top bar of the editor: save status, 글 정보 / 미리보기 / 발행 and the "⋯" menu that holds everything else.
// On phones it also carries the button that opens the main menu (the route has `ownBar`, so the shell draws no header).
import { useId } from 'react'
import { Link } from 'react-router'
import { useWorkspace } from '../../app/shell/contexts'
import { MenuIcon } from '../../app/shell/icons'
import { Glyph } from '../../shared/ui/Glyph'
import { MenuButton } from '../../shared/ui/MenuButton'
import type { Mode } from './session'

export interface MenuActions {
  /** Where the old back link went: the post detail, or the post list for a new post. */
  backTo: string
  backLabel: string
  locked: boolean
  canMarkVersion: boolean
  onMarkdown: () => void
  /** Back to block editing from the Markdown view. */
  onBlocks: () => void
  onMarkVersion: () => void
  onExport: () => void
  onSave: () => void
}

type Tone = 'ok' | 'warn' | 'error' | 'muted'

interface Props {
  compact: boolean
  status: string
  /** One or two words for the narrow bar; null = the full sentence has to be read (it then gets its own line). */
  statusShort: string | null
  tone: Tone
  statusNote: string | null
  noteTone: 'ok' | 'warn' | 'muted'
  view: Mode
  /** "글 정보" (the shell's right panel); null when the route has none. */
  info: { open: boolean; toggle: () => void } | null
  onPreview: () => void
  onBackToEdit: () => void
  /** Why publishing is not possible now, or null. The button stays focusable and says the reason when pressed. */
  publishReason: string | null
  onPublish: () => void
  onPublishBlocked: (reason: string) => void
  menu: MenuActions
}

/** Opens the main menu; shown on phones only (a02.css). */
export function PhoneMenuButton() {
  const { openMenu } = useWorkspace()
  return (
    <button type="button" className="a02-phone-menu" data-menu-opener aria-label="메뉴 열기" onClick={openMenu}>
      <MenuIcon />
    </button>
  )
}

export function EditorBar(props: Props) {
  const { compact, status, statusShort, tone, statusNote, noteTone, view, info, onPreview, onBackToEdit, publishReason, onPublish, onPublishBlocked, menu } = props
  const reasonId = useId()
  // Narrow bar: a short word while all is well. Problems keep their whole sentence, on a line of their own under the bar.
  const strip = compact && (statusShort === null || noteTone === 'warn' || menu.locked)
  const short = compact && !strip
  return (
    <div className="a02-topbar">
      <PhoneMenuButton />
      <p className={`a02-status a02-status-${tone}${strip ? ' is-strip' : ''}`} role="status" aria-live="polite" data-testid="a02-save-status">
        <span className="a02-status-main">
          {tone === 'ok' && <Glyph name="check" size={17} weight={2.4} />}
          <span className="a02-status-text">{short ? statusShort : status}</span>
        </span>
        {statusNote && (
          <span className={`a02-status-note is-${noteTone}${short ? ' a02-sr-only' : ''}`} data-testid="a02-drive-status">
            {!short && noteTone === 'ok' && <Glyph name="check" size={17} weight={2.4} />}
            {short ? statusNote : <span className="a02-status-text">{statusNote}</span>}
          </span>
        )}
      </p>
      <div className="a02-barend">
        {info && !compact && (
          <button type="button" className="btn btn-quiet a02-info-btn" data-panel-opener aria-expanded={info.open} onClick={info.toggle}>
            글 정보
          </button>
        )}
        {view === 'PREVIEW' ? (
          <button type="button" className="btn btn-quiet a02-view-btn" onClick={onBackToEdit}>
            편집으로
          </button>
        ) : (
          <button type="button" className="btn btn-quiet a02-view-btn" onClick={onPreview}>
            미리보기
          </button>
        )}
        <button
          type="button"
          className="btn a02-publish"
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
        <MenuButton label="더 보기" className="a02-more-btn" panelOpener={compact}>
          {({ item, close }) => (
            <>
              {info && compact && <button {...item(info.toggle)}>글 정보</button>}
              {view === 'MARKDOWN' ? <button {...item(menu.onBlocks)}>블록 편집으로</button> : <button {...item(menu.onMarkdown)}>Markdown 원문</button>}
              <hr className="menu-sep" />
              <button {...item(menu.onMarkVersion, menu.locked || !menu.canMarkVersion)}>중요 버전으로 지정</button>
              <button {...item(menu.onExport)}>Markdown 내보내기</button>
              <button {...item(menu.onSave, menu.locked)}>지금 저장</button>
              <hr className="menu-sep" />
              <Link
                role="menuitem"
                className="menu-item"
                to={menu.backTo}
                onClick={close}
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
            </>
          )}
        </MenuButton>
      </div>
    </div>
  )
}

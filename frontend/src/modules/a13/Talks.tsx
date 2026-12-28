import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { errorMessage } from '../../shared/api/messages'
import { formatShortDate } from '../../shared/format'
import { askPath } from '../../shared/ask'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { Glyph } from '../../shared/ui/Glyph'
import type { AskConversation } from './api'
import { talksQuery, useDeleteTalk } from './answers'
import { talkPath } from './scenes'
import { ASK } from './text'

/** Everything that was asked, to go on with or to delete. On wide pages it stands beside the conversation, on narrow ones below the box for a new question. */
export function Talks({ current }: { current: string | undefined }) {
  const navigate = useNavigate()
  const list = useInfiniteQuery(talksQuery)
  const remove = useDeleteTalk()
  const [leaving, setLeaving] = useState<AskConversation | null>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const talks = list.data?.pages.flatMap((page) => page.items) ?? []

  const close = () => {
    setLeaving(null)
    remove.reset()
  }
  const confirm = (talk: AskConversation) =>
    remove.mutate(talk.id, {
      onSuccess: () => {
        close()
        title.current?.focus() // the button that was pressed is gone
        if (talk.id === current) void navigate(askPath(''), { replace: true })
      },
    })

  return (
    <>
      <aside className="a13-talks" id="talks" aria-labelledby="a13-talks-title">
        <div className="a13-talks-head">
          <h2 ref={title} tabIndex={-1} id="a13-talks-title" className="section-title">
            {ASK.talks}
          </h2>
          {current && (
            <Link className="btn btn-quiet" to={askPath('')}>
              <Glyph name="plus" />
              {ASK.newTalk}
            </Link>
          )}
        </div>
        {list.isError && !list.data ? (
          <div role="alert">
            <p className="text">{errorMessage(list.error)}</p>
            <button type="button" className="btn btn-quiet" onClick={() => void list.refetch()}>
              다시 시도
            </button>
          </div>
        ) : (
          list.data && talks.length === 0 && <p className="hint">{ASK.noTalks}</p>
        )}
        {talks.length > 0 && (
          <ul>
            {talks.map((talk) => (
              <li key={talk.id} className={talk.id === current ? 'is-current' : undefined}>
                <Link to={talkPath(talk.id)} aria-current={talk.id === current ? 'page' : undefined}>
                  <span className="a13-talk-title">{talk.title}</span>
                  <span className="hint">{formatShortDate(talk.updated_at)}</span>
                </Link>
                <button type="button" aria-label={ASK.deleteTalk(talk.title)} title={ASK.deleteYes} onClick={() => setLeaving(talk)}>
                  <Glyph name="trash" size={20} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {list.hasNextPage && (
          <button type="button" className="btn btn-quiet" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {ASK.moreTalks}
          </button>
        )}
      </aside>
      {/* Beside the list, not in it: the list is a layer of its own, and the box for questions would lie over the dialog. */}
      {leaving && (
        <ConfirmDialog
          title={ASK.deleteTitle}
          onCancel={close}
          actions={[
            { label: ASK.deleteNo, onClick: close, kind: 'quiet' },
            { label: ASK.deleteYes, onClick: () => confirm(leaving), kind: 'danger', disabled: remove.isPending },
          ]}
        >
          <p className="text">{ASK.deleteText(leaving.title)}</p>
          {remove.isError && (
            <p className="text field-error" role="alert">
              {errorMessage(remove.error)}
            </p>
          )}
        </ConfirmDialog>
      )}
    </>
  )
}

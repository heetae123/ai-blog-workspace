// Above the questions: whether they are answered from one's own posts, and by which RAG (B02 10.5). The switch moves at
// once; when it could not be kept it goes back and says why.
import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../shared/api/messages'
import { Glyph } from '../../shared/ui/Glyph'
import { RagPicker } from './RagPicker'
import { chosenOf, ragsQuery, useSetting } from './rags'
import { Switch } from './Switch'
import { ASK } from './text'

export function RagBar() {
  const rags = useQuery(ragsQuery)
  const setting = useSetting()
  const [isPicking, setPicking] = useState(false)
  const id = useId()
  if (!rags.data) {
    return (
      <div className="a13-ragbar">
        {rags.isError && (
          <p role="alert">
            {ASK.ragsFailed}{' '}
            <button type="button" className="btn btn-link" onClick={() => void rags.refetch()}>
              다시 시도
            </button>
          </p>
        )}
      </div>
    )
  }
  const { with_posts, chosen } = rags.data
  const { name } = chosenOf(rags.data)
  return (
    <>
      <div className="a13-ragbar">
        <span id={id} className="a13-ragbar-label">
          {ASK.withPosts}
        </span>
        <Switch on={with_posts} labelledBy={id} busy={setting.isPending} onChange={(on) => setting.mutate({ with_posts: on, chosen })} />
        {with_posts ? (
          <button type="button" className="a13-ragname" aria-haspopup="dialog" aria-label={ASK.changeRag(name)} onClick={() => setPicking(true)}>
            <span>{name}</span>
            <Glyph name="chevron-down" />
          </button>
        ) : (
          <span className="a13-ragbar-off">{ASK.onlyAi}</span>
        )}
      </div>
      {setting.error && !isPicking && (
        <p className="a13-ragbar-error" role="alert">
          {ASK.settingFailed(errorMessage(setting.error))}
        </p>
      )}
      {isPicking && <RagPicker rags={rags.data} setting={setting} onClose={() => setPicking(false)} />}
    </>
  )
}

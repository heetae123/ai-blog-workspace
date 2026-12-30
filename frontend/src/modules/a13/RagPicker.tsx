// "어떤 RAG로 답할까요?": the basic RAG and those that were approved. The others are in the lab only.
import { useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { errorMessage } from '../../shared/api/messages'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { useMarks } from './lab/tune/data'
import { allOf, chosenOf, lineOf, type AskRags, type useSetting } from './rags'
import { ASK } from './text'

interface Props {
  rags: AskRags
  setting: ReturnType<typeof useSetting>
  onClose: () => void
}

export function RagPicker({ rags, setting, onClose }: Props) {
  const group = useId()
  const used = chosenOf(rags).id
  const [picked, setPicked] = useState(used)
  const offered = allOf(rags).filter((r) => r.isApproved)
  const left = rags.items.length + 1 - offered.length
  const { exam, scores } = useMarks(offered.map((r) => r.recipe))
  const close = () => {
    setting.reset()
    onClose()
  }
  const confirm = () => {
    if (picked === used) return close()
    setting.mutate({ with_posts: true, chosen: picked }, { onSuccess: onClose })
  }
  // On <body>: the bar that opens it lies in a layer of its own, below other parts of the page.
  return createPortal(
    <ConfirmDialog
      title={ASK.pickTitle}
      onCancel={close}
      actions={[
        { label: ASK.pickNo, kind: 'quiet', onClick: close },
        { label: ASK.pickYes, onClick: confirm, disabled: setting.isPending },
      ]}
    >
      <p className="text hint">{ASK.pickText}</p>
      <fieldset className="a13-picks">
        <legend className="sr-only">{ASK.pickTitle}</legend>
        {offered.map((rag, i) => {
          const mark = scores[i]
          return (
            <label key={rag.id ?? 'basic'} className={rag.id === picked ? 'a13-pick is-picked' : 'a13-pick'}>
              <input type="radio" name={group} checked={rag.id === picked} onChange={() => setPicked(rag.id)} />
              <span>
                <b>{rag.name}</b>
                <small>{lineOf(rag.recipe)}</small>
                {exam && mark && <small>{ASK.marks(exam.n_questions, mark.right)}</small>}
              </span>
            </label>
          )
        })}
      </fieldset>
      {setting.error && (
        <p className="field-error" role="alert">
          {ASK.settingFailed(errorMessage(setting.error))}
        </p>
      )}
      {rags.items.length < rags.most && (
        <Link className="btn btn-link" to="/lab/make">
          + {ASK.newRag}
        </Link>
      )}
      {left > 0 && (
        <Link className="btn btn-link" to="/lab">
          {ASK.notApproved(left)}
        </Link>
      )}
    </ConfirmDialog>,
    document.body,
  )
}

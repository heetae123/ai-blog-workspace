// One RAG: what it does, its marks, and what can be done with it (B02 10.5).
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../../shared/api/messages'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { ErrorState, LoadingState } from '../../../shared/ui/StateViews'
import { allOf, BASIC, chosenOf, lineOf, MAX_NAME, nameProblem, ragsQuery, useDeleteRag, useEditRag, useSetting, type AskRags, type Shown } from '../rags'
import { useTitle } from './hooks'
import { MarkRow, Values } from './make/Values'
import { LAB, makePath, useIsBegun, useMakeAnew } from './make/way'
import './lab.css'
import './flow.css'
import './tune/tune.css'
import './make/make.css'

export default function RagPage() {
  const { id } = useParams()
  const rags = useQuery(ragsQuery)
  const rag = rags.data && allOf(rags.data).find((r) => (r.id ?? BASIC) === id)
  const title = useTitle(`rag ${rag?.id}`)
  return (
    <div className="page lab lab-alone">
      <div className="lab-home">
        <Link className="lab-up" to={LAB.to}>
          ‹ {LAB.label}
        </Link>
        {rags.data && rag ? (
          <>
            <h1 ref={title} tabIndex={-1}>
              {rag.name}
            </h1>
            <Rag key={rag.id} rag={rag} rags={rags.data} />
          </>
        ) : rags.data ? (
          <>
            <h1 ref={title} tabIndex={-1}>
              이 RAG는 이제 없어요
            </h1>
            <p className="lab-sub">지웠거나 주소가 잘못되었어요.</p>
          </>
        ) : rags.isError ? (
          <ErrorState error={rags.error} onRetry={() => void rags.refetch()} />
        ) : (
          <LoadingState />
        )}
      </div>
    </div>
  )
}

function Rag({ rag, rags }: { rag: Shown; rags: AskRags }) {
  const navigate = useNavigate()
  const setting = useSetting()
  const edit = useEditRag()
  const remove = useDeleteRag()
  const makeAnew = useMakeAnew()
  const isBegun = useIsBegun()
  const [isRenaming, setRenaming] = useState(false)
  const [isLeaving, setLeaving] = useState(false)
  const [isAsking, setAsking] = useState(false)
  const rename = useRef<HTMLButtonElement>(null)
  const { id } = rag
  const isChosen = chosenOf(rags).id === id
  const isBusy = setting.isPending || edit.isPending
  // Not before the server has it: the button would be another one under the pointer.
  const isUsed = rags.with_posts && isChosen && !setting.isPending
  const onSuccess = () => void navigate('/lab/on')
  const beginHere = () => {
    makeAnew(rag.recipe)
    void navigate(makePath(1))
  }
  const turnOn = () => {
    if (isBusy) return
    if (rag.isApproved) setting.mutate({ with_posts: true, chosen: id }, { onSuccess })
    else edit.mutate({ id: id!, turn_on: true }, { onSuccess })
  }
  const failed = setting.error ?? (isRenaming ? null : edit.error)
  return (
    <>
      <p className="lab-sub">
        {isUsed && <span className="lab-tag lab-tag--new">사용 중</span>}
        {!rag.isApproved && <span className="lab-tag">승인 전</span>} {lineOf(rag.recipe)}
      </p>
      <div className="lab-show">
        <table className="lab-table lab-values lab-values--two">
          <tbody>
            <Values recipe={rag.recipe} all />
            <MarkRow recipe={rag.recipe} />
          </tbody>
        </table>
      </div>
      {failed && (
        <p className="lab-say lab-say--warn" role="alert">
          켜지 못했어요. {errorMessage(failed)}
        </p>
      )}
      <div className="lab-rag-buttons">
        <button
          type="button"
          className="lab-button lab-button--grey"
          onClick={() => (isBegun ? setAsking(true) : beginHere())}
        >
          이 값에서 새로 만들기
        </button>
        {isUsed ? (
          <Link className="lab-button" data-lab-next to="/ask">
            물어보러 가기
          </Link>
        ) : (
          <button type="button" className="lab-button" data-lab-next aria-disabled={isBusy || undefined} onClick={turnOn}>
            {isBusy ? '켜는 중…' : rag.isApproved ? '이 RAG로 답하기' : '승인하고 켜기'}
          </button>
        )}
      </div>
      {id !== null &&
        (isRenaming ? (
          <Rename
            rag={rag}
            edit={edit}
            onEnd={() => {
              setRenaming(false)
              edit.reset()
              setTimeout(() => rename.current?.focus())
            }}
          />
        ) : (
          <p className="lab-start-more">
            <button ref={rename} type="button" className="lab-link-button" 
              onClick={() => {
                edit.reset() // what went wrong with another button has nothing to do with the name
                setRenaming(true)
              }}
            >
              이름 바꾸기
            </button>
            <button type="button" className="lab-link-button" onClick={() => setLeaving(true)}>
              지우기
            </button>
          </p>
        ))}
      {isAsking && (
        <ConfirmDialog
          title="만들던 RAG가 있어요"
          onCancel={() => setAsking(false)}
          actions={[
            { label: '만들던 것 이어서 하기', kind: 'quiet', onClick: () => void navigate(makePath()) },
            { label: '이 값에서 새로 만들기', onClick: beginHere },
          ]}
        >
          <p className="text">‘{rag.name}’의 값에서 새로 만들면, 만들던 것은 사라져요. 저장해 둔 RAG는 그대로예요.</p>
        </ConfirmDialog>
      )}
      {isLeaving && id !== null && (
        <ConfirmDialog
          title="이 RAG를 지울까요?"
          onCancel={() => setLeaving(false)}
          actions={[
            { label: '그대로 두기', kind: 'quiet', onClick: () => setLeaving(false) },
            { label: remove.isPending ? '지우는 중…' : '지우기', kind: 'danger', disabled: remove.isPending, onClick: () => remove.mutate(id, { onSuccess: () => void navigate(LAB.to, { replace: true }) }) },
          ]}
        >
          <p className="text">
            ‘{rag.name}’의 값이 모두 지워지며, 되돌릴 수 없어요. {isUsed && '지금 이 RAG로 답하고 있어서, 지우면 기본 RAG로 답합니다. '}내 글과 지난 답은 그대로 남아요.
          </p>
          {remove.error && (
            <p className="field-error" role="alert">
              {errorMessage(remove.error)}
            </p>
          )}
        </ConfirmDialog>
      )}
    </>
  )
}

function Rename({ rag, edit, onEnd }: { rag: Shown; edit: ReturnType<typeof useEditRag>; onEnd: () => void }) {
  const [name, setName] = useState(rag.name)
  const field = useId()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.select(), [])
  const problem = edit.error && (nameProblem(edit.error) ?? errorMessage(edit.error))
  const send = (e: FormEvent) => {
    e.preventDefault()
    const tidy = name.trim()
    if (!tidy || edit.isPending) return
    if (tidy === rag.name) return onEnd()
    edit.mutate({ id: rag.id!, name: tidy }, { onSuccess: onEnd })
  }
  return (
    <form className="lab-asked lab-rename" onSubmit={send}>
      <label htmlFor={field}>새 이름</label>
      <input
        ref={input}
        id={field}
        type="text"
        maxLength={MAX_NAME}
        autoComplete="off"
        value={name}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${field}-problem` : undefined}
        onChange={(e) => {
          setName(e.target.value)
          if (edit.isError) edit.reset()
        }}
      />
      <button type="submit" className="lab-asked-go" disabled={!name.trim()}>
        이 이름으로
      </button>
      <button type="button" onClick={onEnd}>
        취소
      </button>
      {problem && (
        <p id={`${field}-problem`} className="lab-bad" role="alert">
          {problem}
        </p>
      )}
    </form>
  )
}

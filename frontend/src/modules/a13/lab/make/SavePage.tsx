// "이름 짓고 켜기": what was chosen in one table, a name, and whether it answers from now on (B02 10.5).
import { useId, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../../../shared/api/messages'
import { ErrorState, LoadingState } from '../../../../shared/ui/StateViews'
import { MAX_NAME, nameFor, nameProblem, ragsQuery, useMakeRag, type AskRags } from '../../rags'
import { Looks, type Look } from '../Looks'
import { useRecipe } from '../tune/recipe'
import { MarkRow, Values } from './Values'
import { LAB, ragPath, twinOf, useMakeAnew, useWay } from './way'
import '../tune/tune.css'
import './make.css'

export default function SavePage() {
  const rags = useQuery(ragsQuery)
  if (rags.data) return <Save rags={rags.data} />
  return <Frame look={{ title: '이 RAG를 승인하고 켤까요?', body: rags.isError ? <ErrorState error={rags.error} onRetry={() => void rags.refetch()} /> : <LoadingState /> }} />
}

function Frame({ look }: { look: Omit<Look, 'name' | 'isMiddle'> }) {
  const { stops } = useWay()
  return (
    <Looks
      looks={[{ ...look, name: '이름 짓고 켜기', isMiddle: true }]}
      place={{ flow: 'make', id: 'save', head: '새 RAG 만들기', name: '새 RAG 만들기', up: LAB, stops, at: stops.length - 1, n: '1', path: () => '/lab/save', before: '/lab/compare', after: LAB }}
    />
  )
}

function Save({ rags }: { rags: AskRags }) {
  const { recipe } = useRecipe()
  const { again } = useWay()
  const make = useMakeRag()
  const makeAnew = useMakeAnew()
  const navigate = useNavigate()
  const names = rags.items.map((r) => r.name)
  const [name, setName] = useState(() => nameFor(recipe, names))
  const id = useId()
  // Once it is kept there is one that does the same: this one.
  const twin = make.isPending || make.isSuccess ? undefined : twinOf(rags, recipe)
  if (twin) {
    return (
      <Frame
        look={{
          title: `이미 있는 ‘${twin.name}’ 그대로예요`,
          sub: '똑같은 것을 하나 더 만들 필요는 없어요. 값을 하나라도 바꾸면 새 RAG가 됩니다.',
          body: null,
          next: { label: '값 바꿔 보기', to: again },
          second: { label: '그 RAG 보기', to: ragPath(twin.id) },
        }}
      />
    )
  }
  if (rags.items.length >= rags.most && !make.isSuccess && !make.isPending) {
    return (
      <Frame
        look={{
          title: `RAG는 ${rags.most}개까지 만들 수 있어요`,
          sub: '쓰지 않는 것을 지우고 돌아오면, 지금 만든 값 그대로 저장할 수 있어요.',
          body: null,
          next: { label: '지울 것 고르기', to: LAB.to },
          second: { label: '이전', to: '/lab/compare' },
        }}
      />
    )
  }
  const wrongName = make.error && nameProblem(make.error)
  const problem: ReactNode = !name.trim() ? '이름을 적어 주세요.' : wrongName
  const save = (turn_on: boolean) => {
    if (make.isPending || !name.trim()) return document.getElementById(id)?.focus()
    make.mutate(
      { name: name.trim(), recipe, turn_on },
      {
        onSuccess: () => {
          void navigate(turn_on ? '/lab/on' : LAB.to, { replace: true })
          makeAnew()
        },
        onError: (error) => nameProblem(error) && document.getElementById(id)?.focus(),
      },
    )
  }
  return (
    <Frame
      look={{
        title: '이 RAG를 승인하고 켤까요?',
        sub: '켜면 ‘물어보기’가 이 방법으로 답해요. 언제든 끄거나 기본 RAG로 돌아갈 수 있어요.',
        body: (
          <>
            <table className="lab-table lab-values lab-values--two">
              <tbody>
                <tr>
                  <th scope="row">
                    <label htmlFor={id}>이름</label>
                  </th>
                  <td>
                    <input
                      id={id}
                      className="lab-name"
                      type="text"
                      maxLength={MAX_NAME}
                      autoComplete="off"
                      value={name}
                      aria-invalid={problem ? true : undefined}
                      aria-describedby={problem ? `${id}-problem` : undefined}
                      onChange={(e) => {
                        setName(e.target.value)
                        if (make.isError) make.reset()
                      }}
                    />
                    {problem && (
                      <p id={`${id}-problem`} className="lab-bad" role="alert">
                        {problem}
                      </p>
                    )}
                  </td>
                </tr>
                <Values recipe={recipe} />
                <MarkRow recipe={recipe} />
              </tbody>
            </table>
            {make.error && !wrongName && (
              <p className="lab-say lab-say--warn" role="alert">
                저장하지 못했어요. {errorMessage(make.error)}
              </p>
            )}
          </>
        ),
        next: { label: make.isPending ? '저장하는 중…' : '승인하고 켜기', act: () => save(true), busy: make.isPending },
        second: { label: '저장만 하기', act: () => save(false), busy: make.isPending },
      }}
    />
  )
}

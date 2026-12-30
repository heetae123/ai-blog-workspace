// The first page of the RAG lab: whether answers come from one's own posts, the RAGs that there are, and a new one
// (B02 10.5).
import { useId } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../../shared/api/messages'
import { Glyph } from '../../../shared/ui/Glyph'
import { ErrorState, LoadingState } from '../../../shared/ui/StateViews'
import { allOf, chosenOf, lineOf, ragsQuery, useSetting, type AskRags } from '../rags'
import { Switch } from '../Switch'
import { useTitle } from './hooks'
import { makePath, ragPath } from './make/way'
import { useMarks, useTry } from './tune/data'
import { START } from './tune/recipe'
import './lab.css'
import './flow.css'
import './tune/tune.css'
import './make/make.css'

export default function LabPage() {
  const rags = useQuery(ragsQuery)
  const title = useTitle('lab')
  return (
    <div className="page lab lab-alone">
      <div className="lab-home">
        <p className="lab-kicker">RAG 실험실</p>
        <h1 ref={title} tabIndex={-1}>
          AI가 내 글을 찾는 방법, <br className="lab-wide-only" />
          직접 만들고 골라 쓰세요
        </h1>
        {rags.data ? <Home rags={rags.data} /> : rags.isError ? <ErrorState error={rags.error} onRetry={() => void rags.refetch()} /> : <LoadingState />}
        <p className="lab-start-more">
          <Link className="lab-more" to="/lab/how/1">
            RAG가 일하는 과정 보기 ›
          </Link>
          <Link className="lab-more" to="/lab/learn">
            신경망은 어떻게 배우나요? ›
          </Link>
        </p>
      </div>
    </div>
  )
}

function Home({ rags }: { rags: AskRags }) {
  const id = useId()
  const setting = useSetting()
  const all = allOf(rags)
  const used = chosenOf(rags)
  const on = rags.with_posts
  const { exam, scores, isError } = useMarks(all.map((r) => r.recipe))
  const { data } = useTry(START) // how many posts there are; the pictures of the first question are ready with it
  const posts = data?.source === 'mine' ? `내 글 ${data.n_texts + data.left_out}개` : '내 글'
  const isFull = rags.items.length >= rags.most
  return (
    <>
      <section className={on ? 'lab-power lab-power--on' : 'lab-power'}>
        <div>
          <h2>
            <span id={id}>내 글로 답하기</span> <span className={on ? 'lab-tag lab-tag--new' : 'lab-tag'}>{on ? '켜짐' : '꺼짐'}</span>
          </h2>
          <p>
            {on ? (
              <>
                지금 <b>{used.name}</b> 방법으로 {posts}에서 찾아 답해요.
              </>
            ) : (
              <>
                지금은 내 글을 보지 않고, AI가 원래 아는 것으로만 답해요. <br />이 실험실에서는 꺼 두어도 내 글로 해 볼 수 있어요.
              </>
            )}
          </p>
          <Link className="lab-more" to="/ask">
            물어보러 가기 ›
          </Link>
        </div>
        <Switch on={on} labelledBy={id} busy={setting.isPending} onChange={(with_posts) => setting.mutate({ with_posts, chosen: rags.chosen })} />
      </section>
      {setting.error && (
        <p className="lab-say lab-say--warn" role="alert">
          바꾸지 못해서 원래대로 두었어요. {errorMessage(setting.error)}
        </p>
      )}
      <h2 className="lab-home-head">내 RAG</h2>
      <ul className="lab-rags">
        {all.map((rag, i) => {
          const mark = scores[i]
          const isUsed = on && rag.id === used.id
          return (
            <li key={rag.id ?? 'basic'}>
              <Link className={isUsed ? 'lab-ragcard lab-ragcard--on' : 'lab-ragcard'} to={ragPath(rag.id)}>
                <span>
                  <b>{rag.name}</b>
                  {isUsed && <span className="lab-tag lab-tag--new">사용 중</span>}
                  {!rag.isApproved && <span className="lab-tag">승인 전</span>}
                  <small>{lineOf(rag.recipe)}</small>
                </span>
                <span className="lab-ragcard-mark">
                  {exam && mark ? (
                    <>
                      <small>시험 {exam.n_questions}문제 중</small> <b>{mark.right}개 맞힘</b>
                    </>
                  ) : (
                    !isError && <small>채점하는 중…</small>
                  )}
                </span>
                <Glyph name="chevron-right" size={22} />
              </Link>
            </li>
          )
        })}
      </ul>
      {isFull ? (
        <p className="lab-new lab-new--full">
          RAG는 {rags.most}개까지 만들 수 있어요. <br />
          쓰지 않는 것을 지우면 새로 만들 수 있어요.
        </p>
      ) : (
        <Link className="lab-new" data-lab-next to={makePath()}>
          <b>+ 새 RAG 만들기</b>
          <small>질문 3개에 답하면 끝나요</small>
        </Link>
      )}
    </>
  )
}

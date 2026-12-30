// "켰어요": the RAG that answers from now on, and the way to try it.
import { Link, Navigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ErrorState, LoadingState } from '../../../../shared/ui/StateViews'
import { chosenOf, ragsQuery } from '../../rags'
import { useTitle } from '../hooks'
import { LAB } from './way'
import '../lab.css'
import '../flow.css'
import '../tune/tune.css'
import './make.css'

export default function OnPage() {
  const rags = useQuery(ragsQuery)
  const title = useTitle(`on ${rags.isSuccess}`)
  if (!rags.data) return rags.isError ? <ErrorState error={rags.error} onRetry={() => void rags.refetch()} /> : <LoadingState />
  if (!rags.data.with_posts) return <Navigate to={LAB.to} replace />
  return (
    <div className="page lab lab-alone">
      <div className="lab-start-page">
        <span className="lab-done" aria-hidden="true">
          <svg viewBox="0 0 20 20" width="44" height="44">
            <path d="M4 10.5l4 4 8-9" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <h1 ref={title} tabIndex={-1}>
          켰어요
        </h1>
        <p className="lab-sub">
          이제 ‘물어보기’가 <b>{chosenOf(rags.data).name}</b> 방법으로 답해요. <br className="lab-wide-only" />
          언제든 끄거나 기본 RAG로 돌아갈 수 있어요.
        </p>
        <Link className="lab-button" data-lab-next to="/ask">
          물어보러 가기
        </Link>
        <p className="lab-start-more">
          <Link className="lab-more" to={LAB.to}>
            실험실로 가기 ›
          </Link>
        </p>
      </div>
    </div>
  )
}

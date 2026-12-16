import { useLayoutEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../app/shell/contexts'
import { formatDateTime } from '../../shared/format'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { listJobs, type Job, type JobFilters, type JobKind, type JobState } from './api'
import { a09Keys, usePostLink } from './hooks'
import { isActive, KIND_LABEL, KIND_ORDER, pollInterval, shortId, STATE_BADGE, STATE_LABEL, STATE_ORDER, stepLabel } from './util'
import { Icon } from '../../app/shell/icons'
import { JobCharts } from './JobCharts'
import './a09.css'
import './jobboard.css'

function parseFilters(sp: URLSearchParams, isAdmin: boolean): JobFilters {
  const state = sp.get('state')
  const kind = sp.get('kind')
  return {
    state: state && (STATE_ORDER as readonly string[]).includes(state) ? (state as JobState) : undefined,
    kind: kind && (KIND_ORDER as readonly string[]).includes(kind) ? (kind as JobKind) : undefined,
    post_id: sp.get('post_id') || undefined,
    scope: isAdmin && sp.get('scope') === 'all' ? 'all' : 'mine',
  }
}

export function TargetCell({ job }: { job: Job }) {
  const postLink = usePostLink()
  const {account}=useAuth()
  if (job.post_id) {
    // A finished permanent delete points at a post that no longer exists: show the id only.
    if (job.kind === 'POST_DELETE' && job.state === 'SUCCESS') return <span className="a09-target">삭제된 글 ({shortId(job.post_id)})</span>
    if(job.owner_id!==account.id) return <span className="a09-target">글 {shortId(job.post_id)}</span>
    return (
      <Link className="a09-target" to={postLink(job.post_id)}>
        글 {shortId(job.post_id)}
      </Link>
    )
  }
  if (job.asset_id) return <span className="a09-target">자료 {shortId(job.asset_id)}</span>
  return <span className="a09-target">{shortId(job.id)}</span>
}

export default function JobsPage() {
  const { account } = useAuth()
  const isAdmin = account.role === 'ADMIN'
  const [sp, setSp] = useSearchParams()
  const queryClient = useQueryClient()
  const filters = parseFilters(sp, isAdmin)
  const results = useRef<HTMLElement>(null)
  const origin = {jobFilters:sp.toString()}
  const showResults = useRef(false)

  const list = useInfiniteQuery({
    queryKey: [...a09Keys.list, filters],
    queryFn: ({ pageParam, signal }) => listJobs(filters, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
    placeholderData:(previous,oldQuery)=>{
      const prior=oldQuery?.queryKey.at(-1) as JobFilters|undefined
      return prior && prior.scope===filters.scope && prior.post_id===filters.post_id ? previous : undefined
    },
    refetchInterval: (q) => {
      if (q.state.status === 'error') return false
      const items = q.state.data?.pages.flatMap((p) => p.items) ?? []
      return items.some(isActive) || q.state.data?.pages[0]?.breakdown?.some(r=>isActive(r)) ? pollInterval() : 30000
    },
  })
  const items = list.isPlaceholderData ? [] : list.data?.pages.flatMap((p) => p.items) ?? []
  const counts = list.data?.pages[0]?.breakdown
  const matched = counts?.reduce((sum,row)=>sum+((!filters.kind||row.kind===filters.kind) && (!filters.state||row.state===filters.state)?row.count:0),0)
  const heading = [filters.kind && KIND_LABEL[filters.kind],filters.state && STATE_LABEL[filters.state]].filter(Boolean).join(' · ') || '전체 작업'
  const filtering = Boolean(filters.state || filters.kind || filters.post_id)

  useLayoutEffect(()=>{
    if(!showResults.current || list.isPlaceholderData || list.isPending) return
    showResults.current=false
    const section=results.current
    if(!section) return
    section.focus({preventScroll:true})
    const top=section.getBoundingClientRect().top
    if(top<72 || top>window.innerHeight-240) section.scrollIntoView?.({block:'start'})
  },[sp,list.isPlaceholderData,list.isPending])

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(sp)
    if (value) next.set(key, value)
    else next.delete(key)
    setSp(next, { replace: true })
  }
  const reset = () => {
    const next = new URLSearchParams()
    if (isAdmin && filters.scope === 'all') next.set('scope', 'all')
    setSp(next, { replace: true })
  }

  return (
    <div className="page job-board">
      <header className="job-top">
        <div>
          <h1 className="page-title">작업 현황</h1>
          <p className="hint">상태나 막대를 선택하면 해당 작업이 아래에 표시됩니다.</p>
        </div>
        <div className="actions">
          {isAdmin && <Link className="btn btn-quiet" to="/admin/health#h-proc"><Icon name="health"/>처리기 상태</Link>}
          <button type="button" className="btn btn-quiet" disabled={list.isFetching}
            onClick={()=>void queryClient.invalidateQueries({queryKey:a09Keys.list})}><Icon name="sync"/>새로고침</button>
        </div>
      </header>
      <div className="a09-filters">
        <div className="field">
          <label htmlFor="a09-f-state">상태</label>
          <select id="a09-f-state" value={filters.state ?? ''} onChange={(e) => setParam('state', e.target.value)}>
            <option value="">전체</option>
            {STATE_ORDER.map((s) => (
              <option key={s} value={s}>
                {STATE_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="a09-f-kind">종류</label>
          <select id="a09-f-kind" value={filters.kind ?? ''} onChange={(e) => setParam('kind', e.target.value)}>
            <option value="">모든 종류</option>
            {KIND_ORDER.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
        {isAdmin && (
          <div className="field field-check">
            <input id="a09-f-scope" type="checkbox" checked={filters.scope === 'all'} onChange={(e) => setParam('scope', e.target.checked ? 'all' : '')} />
            <label htmlFor="a09-f-scope">전체 사용자의 작업 보기</label>
          </div>
        )}
      </div>
      {filters.post_id && (
        <p className="text hint">
          글 {shortId(filters.post_id)}의 작업만 보고 있습니다.{' '}
          <button type="button" className="btn btn-quiet" onClick={() => setParam('post_id', '')}>
            글 필터 끄기
          </button>
        </p>
      )}

      {counts && <JobCharts admin={isAdmin} counts={counts} filters={filters} select={(field,value)=>{
        showResults.current=field!=='scope'
        setParam(field,value)
      }}/>}
      <section ref={results} id="job-results" aria-labelledby="result-title" tabIndex={-1}>
        <div className="job-heading">
          <h2 id="result-title" aria-live="polite">{heading} {matched!==undefined && <span>{matched}건</span>}</h2>
          {(filters.kind || filters.state) && <button type="button" className="btn btn-quiet" onClick={()=>{
            const next = new URLSearchParams(sp)
            next.delete('kind')
            next.delete('state')
            setSp(next,{replace:true})
          }}>선택 해제</button>}
          <span className="hint">{filters.scope==='all'?'전체 사용자':'내 작업'} · 최신순</span>
        </div>
      {(list.isPending || list.isPlaceholderData) && <LoadingState label="작업 목록을 불러오는 중…" />}
      {list.isError && (
        <ErrorState
          error={list.error}
          onRetry={() => void list.refetch()}
          action={
            <Link className="btn btn-quiet" to="/">
              홈으로 이동
            </Link>
          }
        />
      )}
      {list.data && !list.isPlaceholderData && items.length === 0 && (
        <EmptyState
          title={filtering ? '조건에 맞는 작업이 없습니다.' : '진행한 작업이 없습니다.'}
          action={
            filtering ? (
              <button type="button" className="btn" onClick={reset}>
                필터 초기화
              </button>
            ) : (
              <Link className="btn" to="/posts">
                게시글 목록으로
              </Link>
            )
          }
        >
          {filtering ? '상태나 종류를 바꿔 보세요.' : '글을 저장하거나 발행하면 여기에 작업이 나타납니다.'}
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a09-list" aria-label="작업 목록">
          {items.map((job) => (
            <li key={job.id} className="a09-item">
              <div className="job-name">
                <div className="a09-item-head">
                  <span className={'badge '+STATE_BADGE[job.state]}>{STATE_LABEL[job.state]}</span>
                  <h3 className="a09-item-title"><Link state={origin} to={'/jobs/'+job.id}>{KIND_LABEL[job.kind]}</Link></h3>
                  {job.cancel_requested && <span className="badge badge-warn">취소 요청됨</span>}
                </div>
                <span className="hint"><TargetCell job={job} />{filters.scope==='all' && ' · 사용자 '+shortId(job.owner_id)}</span>
              </div>
              <div className="job-step">
                <strong>{job.step ? stepLabel(job.step) : job.state==='FAILED' ? '실패 단계 미기록' : '단계 기록 없음'}</strong>
                <span className="hint">시도 <span>{job.attempt}/{job.max_attempts}</span></span>
                <span className="job-track" aria-hidden="true"><i style={{width:Math.min(100,job.attempt/Math.max(1,job.max_attempts)*100)+'%'}}/></span>
              </div>
              <div className="job-time">
                <span>접수 {formatDateTime(job.created_at)}</span>
                <span>갱신 {formatDateTime(job.updated_at)}</span>
              </div>
              <div className="actions">
                <Link state={origin} className={job.allowed_actions.length > 0 ? 'btn' : 'btn btn-quiet'} to={`/jobs/${job.id}`} aria-label={KIND_LABEL[job.kind]+' 작업 '+(job.state==='REVIEW_REQUIRED'?'확인하기':job.state==='FAILED'?'원인 보기':'자세히 보기')+' · '+shortId(job.id)}>
                  {job.state === 'REVIEW_REQUIRED' ? '확인하기' : job.state === 'FAILED' ? '원인 보기' : '자세히 보기'}
                </Link>
              </div>
              {(job.error?.message || job.review?.message) && <p className="job-reason">{job.review?.message || (job.error?.code==='PERMISSION_DENIED' && job.owner_id!==account.id ? '작업 실행 권한이 거부됐습니다. 원인 보기에서 계정 관련 로그를 확인하세요.' : job.error?.message)}</p>}
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <div className="actions a09-more">
          <button type="button" className="btn btn-quiet" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
      {list.isFetchNextPageError && <ErrorState error={list.error} onRetry={() => void list.fetchNextPage()} />}
      </section>
    </div>
  )
}

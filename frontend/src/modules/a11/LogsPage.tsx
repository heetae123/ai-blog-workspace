import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/client'
import { formatDateTime } from '../../shared/format'
import { EmptyState, LoadingState } from '../../shared/ui/StateViews'
import { getLogs, type LogFilters, type LogItem } from './api'
import { AdminError } from './Common'
import { isRoutineRequest, labelledDetailRows, logHeadline, KIND_LABEL, LEVEL_BADGE, LEVEL_LABEL, PROCESS_LABEL } from './util'
import './a11.css'
import { Distribution, MonitorTitle } from './Monitor'
import { Icon } from '../../app/shell/icons'

const FILTER_KEYS = ['kind', 'level', 'process', 'module', 'from', 'to', 'trace_id', 'job_id', 'error_code'] as const
const DETAIL_KEYS = ['from', 'to', 'trace_id', 'job_id', 'error_code'] as const
const LONG_MESSAGE = 160
/** URL flag: `requests=show` turns off the default hiding of routine HTTP request records. */
const SHOW_REQUESTS = 'requests'

/** The date inputs hold KST wall time; the API takes an offset time. */
function kstToIso(local: string): string {
  return local.length === 16 ? `${local}:00+09:00` : `${local}+09:00`
}

function filtersFromParams(params: URLSearchParams): LogFilters {
  const f: Record<string, string> = {}
  for (const k of FILTER_KEYS) {
    const v = params.get(k)?.trim()
    if (v) f[k] = k === 'from' || k === 'to' ? kstToIso(v) : v
  }
  return f as LogFilters
}

function FilterForm({ params, onApply, onReset }: { params: URLSearchParams; onApply: (next: URLSearchParams) => void; onReset: () => void }) {
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])))
  const [hideRequests, setHideRequests] = useState(params.get(SHOW_REQUESTS) !== 'show')
  const set = (k: string, v: string) => setDraft((d) => ({ ...d, [k]: v }))
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const next = new URLSearchParams()
    for (const k of FILTER_KEYS) if (draft[k].trim()) next.set(k, draft[k].trim())
    if (!hideRequests) next.set(SHOW_REQUESTS, 'show')
    onApply(next)
  }
  return (
    <form className="card a11-section a11-filter-form" onSubmit={submit} aria-label="로그 조건">
      <div className="a11-filters a11-filters-main">
        <div className="field">
          <label htmlFor="lf-kind">종류</label>
          <select id="lf-kind" value={draft.kind} onChange={(e) => set('kind', e.target.value)}>
            <option value="">전체</option>
            <option value="EVENT">이벤트</option>
            <option value="AUDIT">감사</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="lf-level">수준 (이 이상)</label>
          <select id="lf-level" value={draft.level} onChange={(e) => set('level', e.target.value)}>
            <option value="">전체</option>
            <option value="INFO">정보 이상</option>
            <option value="WARNING">경고 이상</option>
            <option value="ERROR">오류 이상</option>
            <option value="CRITICAL">치명만</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="lf-process">처리기</label>
          <select id="lf-process" value={draft.process} onChange={e=>set('process',e.target.value)}>
            <option value="">전체</option>
            {Object.entries(PROCESS_LABEL).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="lf-module">모듈</label>
          <input id="lf-module" placeholder="예) a11" type="text" value={draft.module} onChange={(e) => set('module', e.target.value)} />
        </div>
      </div>
      <details className="a11-more-filters" open={DETAIL_KEYS.some((k) => params.get(k))}>
        <summary>상세 조건 (기간 · ID · 오류 코드)</summary>
        <div className="a11-filters">
          <div className="field">
            <label htmlFor="lf-from">시작 시각 (한국 시간)</label>
            <input id="lf-from" type="datetime-local" value={draft.from} onChange={(e) => set('from', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="lf-to">끝 시각 (한국 시간)</label>
            <input id="lf-to" type="datetime-local" value={draft.to} onChange={(e) => set('to', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="lf-trace">추적 ID</label>
            <input id="lf-trace" type="text" value={draft.trace_id} onChange={(e) => set('trace_id', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="lf-job">작업 ID</label>
            <input id="lf-job" type="text" value={draft.job_id} onChange={(e) => set('job_id', e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="lf-err">오류 코드</label>
            <input id="lf-err" type="text" value={draft.error_code} onChange={(e) => set('error_code', e.target.value)} />
          </div>
        </div>
      </details>
      <div className="a11-filter-actions">
        <div className="field-check">
          <input id="lf-hide-requests" type="checkbox" checked={hideRequests} onChange={(e) => setHideRequests(e.target.checked)} />
          <label htmlFor="lf-hide-requests">요청 기록 숨기기</label>
        </div>
        <button type="submit" className="btn">
          조회
        </button>
        <button type="button" className="btn btn-quiet" onClick={onReset}>
          조건 지우기
        </button>
      </div>
    </form>
  )
}

function LogRow({ item, onTrace }: { item: LogItem; onTrace: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const long = item.message.length > LONG_MESSAGE
  const details = labelledDetailRows(item.details)
  const headline = logHeadline(item)
  return (
    <li className={`a11-log a11-log-${item.level.toLowerCase()}`}>
      <div className="mon-stamp">
        <span className={`badge ${LEVEL_BADGE[item.level]}`}>{LEVEL_LABEL[item.level]}</span>
        <time dateTime={item.timestamp}>{formatDateTime(item.timestamp)}</time>
      </div>
      <div className="mon-message" id={`log-title-${item.id}`}>
        <p className={`a11-message${long && !open ? ' a11-message-clamped' : ''}`}>{headline.text || '(내용 없음)'}</p>
        <div className="hint">{KIND_LABEL[item.kind]} · {item.module} · {PROCESS_LABEL[item.process] ?? item.process}</div>
        {headline.raw && <p className="a11-wrap a11-raw">{headline.raw}</p>}
      </div>
      <button type="button" className="btn btn-quiet a11-log-toggle" aria-describedby={`log-title-${item.id}`} aria-expanded={open} onClick={() => setOpen(v=>!v)}>
        {open ? '접기' : '자세히 보기'}
      </button>
      {open && (
        <dl className="rows a11-details">
          <div className="row">
            <dt>동작</dt>
            <dd>{item.action || '없음'}</dd>
          </div>
          {item.error_code && (
            <div className="row">
              <dt>오류 코드</dt>
              <dd>{item.error_code}</dd>
            </div>
          )}
          {item.status !== null && (
            <div className="row">
              <dt>응답 상태</dt>
              <dd>{item.status}</dd>
            </div>
          )}
          {item.duration_ms !== null && (
            <div className="row">
              <dt>걸린 시간</dt>
              <dd>{item.duration_ms}ms</dd>
            </div>
          )}
          {item.retry_count !== null && (
            <div className="row">
              <dt>재시도 횟수</dt>
              <dd>{item.retry_count}</dd>
            </div>
          )}
          {item.trace_id && (
            <div className="row">
              <dt>추적 ID</dt>
              <dd>
                <button type="button" className="btn btn-quiet" onClick={() => onTrace(item.trace_id as string)}>
                  {item.trace_id}
                </button>
              </dd>
            </div>
          )}
          {item.job_id && (
            <div className="row">
              <dt>작업</dt>
              <dd>
                <Link className="a11-link" to={`/jobs/${item.job_id}`}>
                  작업 열기
                </Link>
              </dd>
            </div>
          )}
          {details.map(([k, v]) => (
            <div className="row" key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  )
}

const colors = {DEBUG:'var(--control-border)',INFO:'var(--blue)',WARNING:'var(--amber)',ERROR:'var(--red)',CRITICAL:'var(--violet)'}

function LogBreakdown({items,hidden,show}: {items:LogItem[]; hidden:number; show:()=>void}) {
  const segments = (Object.keys(colors) as LogItem['level'][]).map(level=>({
    label:LEVEL_LABEL[level],color:colors[level],count:items.filter(it=>it.level===level).length
  }))
  return <section className="card mon-breakdown" aria-labelledby="log-stats">
    <div className="mon-row">
      <h2 id="log-stats"><Icon name="logs"/>불러온 로그 {items.length}건</h2>
      {hidden>0 && <button type="button" className="mon-reveal" onClick={show}>요청 기록 {hidden}건을 숨겼습니다. <strong>보기</strong></button>}
    </div>
    {items.length>0 && <>
      <Distribution segments={segments}/>
      <div className="mon-legend">{segments.map(s=><span key={s.label}><i style={{background:s.color}}/>{s.label+' '+s.count+'건'}</span>)}</div>
    </>}
  </section>
}

export default function LogsPage() {
  const [params, setParams] = useSearchParams()
  const active = FILTER_KEYS.filter(k=>params.get(k)).length
  const [editing, setEditing] = useState(active>0)
  const filters = filtersFromParams(params)
  const q = useInfiniteQuery({
    queryKey: ['a11', 'logs', filters],
    queryFn: ({ pageParam, signal }) => getLogs(filters, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 0,
  })
  const all = q.data?.pages.flatMap((p) => p.items) ?? []
  const hideRequests = params.get(SHOW_REQUESTS) !== 'show'
  const items = hideRequests ? all.filter((it) => !isRoutineRequest(it)) : all
  const hidden = all.length - items.length
  const unprocessable = q.isError && q.error instanceof ApiError && q.error.status === 422
  const restart = () => void q.refetch()

  return (
    <div className="page a11-page monitor">
      <MonitorTitle title="시스템 로그" note="최신 기록부터 표시합니다. 비밀번호·토큰·글 내용은 저장되지 않습니다." refresh={restart} busy={q.isFetching}>
        <Link className="btn btn-quiet" to="/admin/health"><Icon name="health" />시스템 상태</Link>
      </MonitorTitle>
      <button type="button" className="btn btn-quiet mon-filter-toggle" aria-expanded={editing} aria-controls="log-controls"
        onClick={()=>setEditing(!editing)}><Icon name="settings"/>조회 조건{active ? ' '+active+'개' : ''} {editing?'접기':'보기'}</button>
      <div id="log-controls" className={editing?'':'mon-fold'}>
      <FilterForm
        key={params.toString()}
        params={params}
        onApply={(next) => {
          const toggle = document.querySelector<HTMLButtonElement>('.mon-filter-toggle')
          if (toggle?.offsetWidth) toggle.focus()
          setParams(next)
          setEditing(false)
        }}
        onReset={() => setParams(new URLSearchParams())}
      />
      </div>
      {q.isPending && <LoadingState />}
      {q.isError && !unprocessable && <AdminError error={q.error} onRetry={restart} />}
      {unprocessable && (
        <div className="state state-error" role="alert">
          <p className="text">조회 조건이나 이어 보기 위치가 올바르지 않습니다. 조건을 확인하고 처음부터 다시 조회해 주세요.</p>
          <div className="actions">
            <button type="button" className="btn" onClick={restart}>
              처음부터 다시 조회
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setParams(new URLSearchParams())}>
              조건 지우기
            </button>
          </div>
        </div>
      )}
      {q.data && (items.length > 0 || hidden > 0) && <LogBreakdown items={items} hidden={hidden} show={()=>{
        const next = new URLSearchParams(params)
        next.set(SHOW_REQUESTS,'show')
        setParams(next)
      }}/>}
      {q.data && items.length === 0 && !hidden && (
        <EmptyState title="조건에 맞는 로그가 없습니다.">조건을 넓히거나 기간을 바꿔 보세요.</EmptyState>
      )}
      {items.length > 0 && (
        <ul className="a11-loglist" aria-label="시간순 로그">
          {items.map((it) => (
            <LogRow
              key={it.id}
              item={it}
              onTrace={(id) => {
                const next = new URLSearchParams()
                next.set('trace_id', id)
                setParams(next)
              }}
            />
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <div className="actions">
          <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
      {q.isFetchNextPageError && (
        <p className="text" role="alert">
          다음 로그를 불러오지 못했습니다. 다시 눌러 주세요.
        </p>
      )}
    </div>
  )
}

import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { LoadingState } from '../../shared/ui/StateViews'
import { getHealth, type Health } from './api'
import { AdminError } from './Common'
import { formatBytes, formatDuration, NOT_MEASURED, STATUS_BADGE, STATUS_LABEL } from './util'
import './a11.css'
import { Processes } from './Processes'
import { Icon } from '../../app/shell/icons'
import { Distribution, MonitorTitle, Ring } from './Monitor'

const WORKER_LABEL = { OK: '정상', FAILED: '응답 없음', UNKNOWN: '측정 불가' } as const
const DB_LABEL = { OK: '정상', FAILED: '연결 실패', UNKNOWN: '측정 불가' } as const
const PROVIDER = { GOOGLE_DRIVE: 'Google Drive', GITHUB: 'GitHub' } as const
const SCOPE_LABEL = { APP: '앱 프로세스 기준', CONTAINER: '컨테이너 기준', HOST: '서버 전체 기준' } as const
const BACKUP_STATE = { SUCCESS: '성공', FAILED: '실패', UNKNOWN: '기록 없음' } as const

function pct(v: number | null): string {
  return v === null ? NOT_MEASURED : `${v.toFixed(1)}%`
}

function useHealthQuery() {
  return useQuery({
    queryKey: ['a11', 'health'],
    queryFn: ({ signal }) => getHealth(signal),
    staleTime: 0,
    refetchInterval: (q) => (q.state.status === 'error' ? false : 30_000),
  })
}

function Issues({ h }: { h: Health }) {
  const issues: string[] = []
  if (h.db === 'FAILED') issues.push('데이터베이스에 연결하지 못했습니다.')
  if (h.processes.some(p => p.state === 'STALE' && !h.processes.some(other => other.name===p.name && other.state==='OK'))) issues.push('응답이 끊긴 처리기가 있습니다.')
  if (h.db === 'OK' && h.missing_processes.length > 0) issues.push('아직 신호를 보낸 적 없는 처리기가 있습니다.')
  if (h.backup.state === 'FAILED') issues.push('최근 백업이 실패했습니다.')
  if (h.backup.stale === true) issues.push('최근 백업이 오래되었습니다.')
  if (h.log_sink.dropped > 0) issues.push(`로그 ${h.log_sink.dropped}건이 저장되지 못하고 버려졌습니다.`)
  if (issues.length === 0) return null
  return (
    <ul className="a11-wrap" aria-label="확인이 필요한 항목">
      {issues.map((i) => (
        <li key={i}>{i}</li>
      ))}
    </ul>
  )
}


const stages = [
  ['pending','대기 중','var(--blue)'], ['running','실행 중','var(--teal)'],
  ['retrying','재시도 대기','var(--violet)'], ['review_required','확인 필요','var(--amber)'], ['failed','실패','var(--red)'],
] as const

function Queue({h}: {h:Health}) {
  const q = h.queue
  const sum = stages.reduce((n,[key]) => n + q[key],0)
  return <section className="card mon-chart" aria-labelledby="h-queue">
    <div className="mon-row">
      <h2 id="h-queue"><Icon name="jobs" />작업 대기열</h2>
      <Link to="/jobs?scope=all">전체 작업 보기 <span aria-hidden="true">→</span></Link>
    </div>
    {h.db !== 'OK' ? <p>데이터베이스 연결 후 작업 수를 확인할 수 있습니다.</p> : <>
      <p className="hint mon-scale">표시된 {sum}건 기준 · 막대를 누르면 작업이 열립니다.</p>
      <div className="mon-bars">
        {stages.map(([key,label,color]) =>
          <Link key={key} to={'/jobs?scope=all&state='+key.toUpperCase()}>
            <span>{label}</span>
            <span className="mon-track" aria-hidden="true">
              <span style={{width:(sum ? q[key]/sum*100 : 0)+'%',background:color}} />
            </span>
            <strong>{q[key].toLocaleString()}건</strong>
          </Link>)}
      </div>
      <div className="mon-foot">{q.oldest_pending_seconds === null ? '대기 중인 작업 없음' : '최장 대기 '+formatDuration(q.oldest_pending_seconds)}
        {q.failed + q.review_required > 0 && <b><span className="mon-sr-only">실패했거나 확인이 필요한 작업이 있습니다.</span>확인 필요·실패 {q.failed + q.review_required}건</b>}
      </div>
    </>}
  </section>
}

function Resources({h}: {h:Health}) {
  const {cpu_pct:cpu, memory_bytes:memory, memory_limit_bytes:limit, disk_free_bytes:free, disk_total_bytes:total} = h
  const mem = memory !== null && limit && limit > 0 ? memory/limit*100 : null
  const disk = free !== null && total && total > 0 ? (total-free)/total*100 : null
  const data = [
    {name:'CPU', value:cpu, color:'var(--blue)', detail: cpu !== null && cpu > 100 ? '1코어 초과 · '+Math.ceil(cpu/100)+'코어 눈금' : '1코어 기준'},
    {name:'메모리',value:mem,color:'var(--violet)',detail:formatBytes(memory)+(limit !== null ? ' / '+formatBytes(limit) : ' · 한도 미확인')},
    {name:'디스크',value:disk,color:'var(--teal)',detail:'여유 '+formatBytes(free)+(total !== null ? ' / 전체 '+formatBytes(total) : '')},
  ]
  return <section className="card mon-chart" aria-labelledby="h-res">
    <div className="mon-row"><h2 id="h-res"><Icon name="health"/>자원 사용</h2><span className="hint">{SCOPE_LABEL[h.scope]}</span></div>
    <div className="mon-gauges">
      {data.map(({name,value,color,detail}) => <div key={name}>
        <strong>{name}</strong>
        <Ring value={value !== null && value>100 ? value/Math.ceil(value/100) : value} label={pct(value)} color={color} />
        <span className="hint">{detail}</span>
      </div>)}
    </div>
    <div className="mon-foot">데이터 폴더 크기<strong>{formatBytes(h.data_dir_bytes)}</strong></div>
  </section>
}

function Overview({h}: {h:Health}) {
  // Count per processor name, not per heartbeat row: restarted containers leave old STALE rows behind.
  const names = new Set<string>([...h.processes.map(p=>p.name), ...h.missing_processes])
  const healthy = [...names].filter(name=>h.processes.some(p=>p.name===name && p.state==='OK')).length
  const total = names.size
  return <section className="card mon-overview" aria-labelledby="h-overall">
    <div className="mon-line">
      <div><h2 id="h-overall">전체 상태</h2>
        <span className={'badge '+STATUS_BADGE[h.status]}>{STATUS_LABEL[h.status]}</span>
        <span className="hint">{h.environment === 'PROD' ? '운영' : h.environment === 'STAGING' ? '스테이징' : '테스트'} · {h.version}</span>
      </div>
      <div><h3>데이터베이스</h3><strong>{h.db==='OK'?'연결됨':DB_LABEL[h.db]}</strong>
        <span className="hint">응답 시간 {h.db_latency_ms === null ? NOT_MEASURED : h.db_latency_ms+'ms'}</span>
      </div>
      <div><h3>작업 처리기 상태</h3><strong>{h.worker==='OK'?'응답 중':WORKER_LABEL[h.worker]}</strong>
        <span className="hint">{h.db==='OK'?'실행 중 '+h.queue.running+'건':NOT_MEASURED}</span></div>
      <div className="mon-live">
        <Ring value={h.db==='OK' && total ? healthy/total*100 : null}
          label={h.db==='OK' && total ? healthy+'/'+total : '–'} color="var(--teal)"/>
        <div><h3>정상 처리기 수</h3><a href="#h-proc">상세 및 조치 ↓</a></div>
      </div>
    </div>
    <Issues h={h}/>
  </section>
}

function Connections({h}: {h:Health}) {
  if(!h.connections.length) return null
  return <section className="card" aria-labelledby="h-conn">
    <div className="mon-row"><h2 id="h-conn"><Icon name="drive"/>외부 연결 현황</h2><span className="hint">사용자 수</span></div>
    {h.connections.map(c=>{
      const segments = [
        {label:'연결됨',count:c.connected,color:'var(--teal)'}, {label:'다시 연결 필요',count:c.reauth_required,color:'var(--amber)'},
        {label:'오류',count:c.error,color:'var(--red)'}, {label:'미연결',count:c.not_connected,color:'var(--control-border)'},
      ]
      return <div className="mon-provider" key={c.provider}><strong>{PROVIDER[c.provider]}</strong>
        <Distribution segments={segments}/>
        <div className="mon-legend">{segments.map(s=><span key={s.label}><i style={{background:s.color}}/>{s.label} {s.count}명</span>)}</div>
      </div>
    })}
  </section>
}

export default function HealthPage() {
  const q = useHealthQuery()
  const h = q.data
  return <div className="page a11-page monitor">
    <MonitorTitle title="시스템 상태" note={h ? '마지막 확인 '+formatDateTime(h.checked_at)+(q.isError?' · 자동 갱신 중단':' · 30초마다 갱신') : '서버 상태를 30초마다 확인합니다.'}
        refresh={()=>void q.refetch()} busy={q.isFetching}>
      <Link className="btn btn-quiet" to="/admin/logs?level=ERROR"><Icon name="logs"/>오류 로그 보기</Link>
    </MonitorTitle>
    {q.isPending && <LoadingState />}
    {q.isError && <AdminError error={q.error} onRetry={()=>void q.refetch()}/>}
    {h && <div className="mon-grid">
      <Overview h={h}/>
      <Queue h={h}/><Resources h={h}/>
      <Processes h={h}/>
      <section className="card" aria-labelledby="h-backup">
        <div className="mon-row"><h2 id="h-backup"><Icon name="backup"/>백업과 로그 저장</h2><Link to="/admin/backups">백업 기록 보기 →</Link></div>
        <dl className="rows">
          <div className="row"><dt>최근 백업</dt><dd>{h.db==='OK'?BACKUP_STATE[h.backup.state]:NOT_MEASURED}{h.backup.stale && ' · 오래됨'}</dd></div>
          <div className="row"><dt>마지막 성공</dt><dd>{h.db==='OK'?formatDateTime(h.backup.last_success_at):NOT_MEASURED}</dd></div>
          <div className="row"><dt>로그 저장 방식</dt><dd>{h.log_sink.mode==='thread'?'비동기 저장':h.log_sink.mode==='sync'?'즉시 저장':'저장 안 함'}</dd></div>
          <div className="row"><dt>버려진 로그</dt><dd>{h.log_sink.dropped}건</dd></div>
        </dl>
        <Link className="mon-link" to="/admin/logs">시스템 로그 보기 →</Link>
      </section>
      <Connections h={h}/>
    </div>}
  </div>
}


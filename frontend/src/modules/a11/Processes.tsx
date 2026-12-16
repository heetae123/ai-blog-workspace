import './processes.css'
import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../app/shell/icons'
import { formatDateTime } from '../../shared/format'
import { queryKeys } from '../../shared/api/queries'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { getLogs, runMaintenance, type Health } from './api'
import { adminErrorMessage, formatDuration, LEVEL_BADGE, LEVEL_LABEL, logHeadline } from './util'

type Process = Health['processes'][number]
type Name = Process['name']

const config = {
  worker: {
    label:'작업 처리기', role:'저장·발행·삭제 등 대기열의 작업을 실행합니다.',
    action:'만료 작업 복구', job:'', service:'worker',
    impact:'처리기가 제때 응답하지 않아 실행 시간이 만료된 작업을 최대 100건까지 확인합니다. 취소 요청은 취소로, 재시도 횟수를 소진한 작업은 확인 필요로, 나머지는 재시도 대기로 전환합니다.',
  },
  sync_scheduler: {
    label:'동기화 스케줄러', role:'Drive에 저장할 시간이 된 글을 대기열에 등록합니다.',
    action:'예약 동기화 등록', job:'&kind=DRIVE_SYNC', service:'scheduler',
    impact:'동기화 시각이 지난 글을 한 번 확인합니다. 기존 예약 조건에 맞고 Drive가 연결된 글은 저장 대기열에 등록되어 자동으로 처리됩니다.',
  },
  asset_scheduler: {
    label:'자료 업로드 스케줄러', role:'업로드할 자료를 찾고 재시도 시각이 된 자료를 다시 등록합니다.',
    action:'예약 업로드 등록', job:'&kind=ASSET_UPLOAD', service:'asset-scheduler',
    impact:'업로드 대기 중이거나 재시도 시각이 지난 자료를 한 번 확인합니다. 기존 예약 조건에 맞는 자료는 업로드 대기열에 등록되어 자동으로 처리됩니다.',
  },
}

function Maintenance({name}: {name: Name}) {
  const [confirm, setConfirm] = useState(false)
  const client = useQueryClient()
  const info = config[name]
  const work = useMutation({
    mutationFn:()=>runMaintenance(name),
    retry:false,
    onSuccess:()=>Promise.all([['a11','health'],['a11','logs'],['a09'],queryKeys.jobSummary].map(queryKey=>client.invalidateQueries({queryKey}))),
  })
  return <div className="proc-action">
    <div><strong>{info.action}</strong><p className="hint">{info.impact}</p></div>
    <button className="btn" type="button" disabled={work.isPending} onClick={()=>setConfirm(true)}>{work.isPending?'처리 중…':info.action}</button>
    {work.isSuccess && <p role="status" className="text">{work.data.count ? '처리한 작업 '+work.data.count+'건 · 관련 작업에서 진행 상황을 확인하세요.' : '이번에 처리한 작업이 없습니다.'}</p>}
    {work.isError && <p role="alert" className="text">{adminErrorMessage(work.error)} 다시 실행하기 전에 작업 목록을 확인하세요.</p>}
    {confirm && createPortal(<ConfirmDialog title={info.action+' · 한 번 실행할까요?'} onCancel={()=>setConfirm(false)}
      actions={[{label:'닫기',kind:'quiet',onClick:()=>setConfirm(false)},{label:'한 번 실행',onClick:()=>{setConfirm(false);work.mutate()}}]}>
      <p className="text"><strong>이 설치본의 모든 사용자에게 적용됩니다.</strong></p>
      <p>{info.impact}</p>
      <p className="hint">처리기는 재시작하지 않습니다. 실행 내역은 감사 로그에 저장됩니다.</p>
    </ConfirmDialog>,document.body)}
  </div>
}

function ProcessLogs({name}: {name: Name}) {
  const q = useQuery({
    queryKey:['a11','logs','process',name],
    queryFn:({signal})=>getLogs({process:name},undefined,signal,3),
    refetchOnWindowFocus:false, staleTime:30000,
  })
  return <div className="proc-logs">
    <div className="mon-row"><h3>최근 처리기 로그</h3>
      <Link to={'/admin/logs?process='+name}>전체 로그 →</Link>
      <Link to={'/admin/logs?process='+name+'&level=WARNING'}>경고·오류 →</Link>
    </div>
    {q.isPending && <p className="hint">기록을 확인하고 있습니다.</p>}
    {q.isError && <p className="hint" role="alert">{adminErrorMessage(q.error)}</p>}
    {q.data?.items.length===0 && <p className="hint">이 처리기가 남긴 로그가 없습니다.</p>}
    {q.data?.items.slice(0,3).map(item=><div className="proc-log" key={item.id}>
      <span className={'badge '+LEVEL_BADGE[item.level]}>{LEVEL_LABEL[item.level]}</span>
      <span>{logHeadline(item).text || '내용 없음'}</span>
      <time className="hint" dateTime={item.timestamp}>{formatDateTime(item.timestamp)}</time>
      {item.job_id && <Link to={'/jobs/'+item.job_id}>작업 열기</Link>}
    </div>)}
  </div>
}

function ProcessRow({name,h}: {name:Name;h:Health}) {
  const [open,setOpen] = useState(false)
  const id = useId()
  const info = config[name]
  const rows = h.processes.filter(p=>p.name===name).sort((a,b)=>a.age_seconds-b.age_seconds)
  const latest = rows[0]
  const ok = latest?.state==='OK'
  const label = ok?'정상':latest?'응답 끊김':'신호 없음'
  const refresh = useQueryClient()
  const [busy,setBusy] = useState(false)
  async function recheck() {
    setBusy(true)
    try {
      await Promise.all([['a11','health'],['a11','logs','process',name]].map(queryKey=>refresh.invalidateQueries({queryKey})))
    } finally { setBusy(false) }
  }
  return <div className="proc">
    <button type="button" className="proc-head" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>
      <Icon name={name==='worker'?'jobs':name==='sync_scheduler'?'sync':'asset'}/>
      <strong>{info.label}</strong>
      <span className={'badge '+(ok?'badge-ok':latest?'badge-warn':'badge-error')}>{label}</span>
      <span className="proc-last">{latest?'마지막 신호 '+formatDuration(latest.age_seconds)+' 전':'수신 기록 없음'}</span>
      <span className="proc-go">{open?'접기':'상세 및 조치'}</span>
    </button>
    <div id={id} hidden={!open} className="proc-panel">
      <p className="text">{info.role}</p>
      <p className="hint">15초 간격으로 신호를 보냅니다. 마지막 신호가 45초를 넘으면 응답 끊김으로 표시합니다.</p>
      {rows.map(row=><dl className="proc-facts" key={row.instance}>
        <div className="row"><dt>인스턴스</dt><dd>{row.instance}</dd></div>
        <div className="row"><dt>최초 신호</dt><dd>{formatDateTime(row.started_at)}</dd></div>
        <div className="row"><dt>마지막 신호</dt><dd>{formatDateTime(row.last_beat_at)}</dd></div>
        <div className="row"><dt>신호 경과 시간</dt><dd>{formatDuration(row.age_seconds)} · {row.state==='OK'?'정상':'응답 끊김'}</dd>
          <div className="mon-track" aria-hidden="true"><span style={{background:row.state==='OK'?'var(--teal)':'var(--red)',width:Math.min(100,row.age_seconds/45*100)+'%'}} /></div>
        </div>
      </dl>)}
      {!ok && <p className="proc-warn">실행 환경(Docker)에서 <strong>{info.service}</strong> 서비스의 실행 상태를 확인하세요. 중지됐다면 해당 서비스만 시작한 뒤 신호를 다시 확인하세요. 아래 수동 조치는 중지된 서비스를 시작하지 않습니다.</p>}
      <div className="actions">
        <Link className="btn btn-quiet" to={'/jobs?scope=all'+info.job}>관련 작업 보기</Link>
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={()=>void recheck()}><Icon name="sync"/>{busy?'확인 중…':'신호·로그 다시 확인'}</button>
      </div>
      {open && <ProcessLogs name={name}/>}
      {h.environment==='TEST' && <Maintenance name={name}/>}
    </div>
  </div>
}

export function Processes({h}: {h:Health}) {
  const {hash}=useLocation()
  useEffect(()=>{
    if(hash!=='#h-proc') return
    const frame=requestAnimationFrame(()=>document.getElementById('h-proc')?.scrollIntoView({block:'start'}))
    return ()=>cancelAnimationFrame(frame)
  },[hash])
  const names = (['worker','sync_scheduler','asset_scheduler'] as const).filter(n=>h.processes.some(p=>p.name===n)||h.missing_processes.includes(n))
  return <section className="card proc-card" aria-labelledby="h-proc">
    <div className="mon-row"><h2 id="h-proc" tabIndex={-1}><Icon name="sync"/>백그라운드 처리기</h2>
      <span className="hint">처리기를 선택하면 신호와 로그를 확인하고 조치할 수 있습니다.</span></div>
    {h.db!=='OK'?<p className="hint">데이터베이스에 연결한 후 다시 확인하세요.</p>:names.length===0?<p>기록된 처리기가 없습니다.</p>:
      names.map(name=><ProcessRow key={name} name={name} h={h}/>)}
  </section>
}

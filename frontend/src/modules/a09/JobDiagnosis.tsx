import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { formatDateTime } from '../../shared/format'
import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'
import type { Job } from './api'
import { shortId } from './util'
import './jobdiagnosis.css'

export function JobDiagnosis({job}:{job:Job}) {
  const query=useQuery({
    queryKey:['a11','logs','diagnosis',job.id,job.updated_at],
    queryFn:async({signal})=>{
      const params=new URLSearchParams({job_id:job.id,level:'WARNING',limit:'10'})
      return (await apiFetch<components['schemas']['LogPage']>('/admin/logs?'+params,{signal})).data.items
    },
    staleTime:60000,refetchOnWindowFocus:false,retry:false
  })
  const inactive=query.data?.find(item=>item.action==='job_owner_inactive')
  const permission=job.error?.code==='PERMISSION_DENIED'
  const expired=job.error?.code==='A09_LEASE_EXPIRED'
  return <section className="card a09-section job-diagnosis" aria-labelledby="diagnosis">
    <h2 className="card-title" id="diagnosis">실패 원인 확인</h2>
    {query.isPending ? <p className="hint">관련 경고와 오류를 확인하고 있습니다.</p> : <>
      {inactive && permission ?
        <p className="text"><strong>작업 실행 시 소유자 계정이 비활성 상태였습니다.</strong> 처리기가 작업을 중단했습니다. 사용자 관리에서 계정 상태를 확인하세요. 의도적으로 비활성화한 계정이라면 그대로 두세요.</p>
        : <p className="text">{expired?'실행 시간이 만료됐습니다. 처리기 상태에서 마지막 신호와 오류를 확인하세요.':
          permission?'작업 실행 권한이 거부됐습니다. 소유자 계정과 외부 연결 권한을 확인하세요.':
          '진행 단계와 아래 오류 내용을 확인한 뒤 재시도 여부를 결정하세요.'}</p>}
      {query.isError && <p className="hint">관련 로그를 읽을 수 없습니다. 이 작업의 로그에서 다시 확인하세요.</p>}
      {query.data?.slice(0,3).map(row=><div key={row.id} className="job-event">
        <time dateTime={row.timestamp}>{formatDateTime(row.timestamp)}</time>
        <span className={row.level==='WARNING'?'badge badge-warn':'badge badge-error'}>{row.level==='WARNING'?'경고':row.level==='CRITICAL'?'치명':'오류'}</span>
        <span>{row.action==='job_owner_inactive'?'작업 소유자 비활성':row.message || row.action || '내용 없음'}</span>
      </div>)}
      {permission && <Link className="btn btn-quiet" to={'/admin/users?owner='+job.owner_id}>소유자 {shortId(job.owner_id)} 확인</Link>}
    </>}
  </section>
}

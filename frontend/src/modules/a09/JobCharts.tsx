import type { JobCount, JobFilters, JobState } from './api'
import { KIND_LABEL, KIND_ORDER, STATE_LABEL } from './util'

// Colours come from CSS variables in jobboard.css (light/dark); the legend text carries the same information.
const palette = {
  SUCCESS:'var(--job-success)', FAILED:'var(--job-failed)', REVIEW_REQUIRED:'var(--job-review)', RUNNING:'var(--job-running)',
  PENDING:'var(--job-pending)', RETRYING:'var(--job-retrying)', CANCELLED:'var(--job-cancelled)'
} satisfies Record<JobState,string>
/** Finished first, then what is going on, then what needs a look. */
const states: readonly JobState[] = ['SUCCESS','RUNNING','FAILED','REVIEW_REQUIRED','PENDING','RETRYING','CANCELLED']

interface Props {
  admin:boolean
  counts:JobCount[]
  filters:JobFilters
  select:(field:string,value:string)=>void
}

export function JobCharts({counts,filters,select,admin}:Props) {
  const rows=states.map(state=>({
    state, color:palette[state],
    count:counts.reduce((n,r)=>n+(r.state===state && (!filters.kind||filters.kind===r.kind)?r.count:0),0)
  }))
  const total=rows.reduce((n,r)=>n+r.count,0)
  const kinds=KIND_ORDER.map(kind=>{
    const parts=counts.filter(r=>r.kind===kind && (!filters.state||filters.state===r.state))
    return {kind,parts,count:parts.reduce((n,r)=>n+r.count,0)}
  }).filter(r=>r.count>0 || r.kind===filters.kind).sort((a,b)=>b.count-a.count)
  const peak=Math.max(1,...kinds.map(r=>r.count))
  const stateClick=(state:JobState)=>select('state',filters.state===state?'':state)
  return <div className="job-charts">
    <section className="card" aria-labelledby="job-state-title">
      <div className="job-heading"><h2 id="job-state-title">상태별 작업</h2>
        {filters.kind && <span className="hint">{KIND_LABEL[filters.kind]}</span>}
        <button type="button" className="job-total" onClick={()=>select('state','')} aria-label={'전체 상태 '+total+'건 보기'}>전체 <strong>{total.toLocaleString()}건</strong></button>
      </div>
      <div className="job-bar" aria-hidden="true">
        {rows.filter(r=>r.count>0).map(({state,count,color})=><i key={state} title={`${STATE_LABEL[state]} ${count}건`}
          style={{background:color,flexGrow:count,opacity:!filters.state||filters.state===state?1:.32}} onClick={()=>stateClick(state)}/>)}
      </div>
      <div className="job-keys">
        {rows.map(({state,count,color})=><button type="button" key={state} aria-pressed={filters.state===state}
          onClick={()=>stateClick(state)} aria-controls="job-results">
          {count>0 && <i style={{background:color}}/>}{STATE_LABEL[state]} <strong>{count.toLocaleString()}건</strong>
        </button>)}
      </div>
    </section>
    <section className="card" aria-labelledby="job-kind-title">
      <div className="job-heading"><h2 id="job-kind-title">종류별 작업</h2>
        {filters.state && <span className="hint">{STATE_LABEL[filters.state]}</span>}
      </div>
      <div className="job-bars">
        {kinds.map(({kind,count,parts})=><button type="button" key={kind}
          onClick={()=>select('kind',filters.kind===kind?'':kind)} aria-controls="job-results" aria-pressed={filters.kind===kind}>
          <span>{KIND_LABEL[kind]}</span>
          <span className="job-track" aria-hidden="true">
            {states.map(state=>{
              const value=parts.find(r=>r.state===state)?.count
              return value?<i key={state} style={{background:palette[state],width:value/peak*100+'%'}}/>:null
            })}
          </span>
          <strong>{count.toLocaleString()}건</strong>
          <span className="sr-only">{parts.map(p=>STATE_LABEL[p.state]+' '+p.count+'건').join(', ')}</span>
        </button>)}
        {kinds.length===0 && <div className="job-chart-empty">
          <strong>{filters.state?'이 상태에 해당하는 작업이 없습니다.':filters.scope==='mine'?'내 작업 기록이 없습니다.':'작업 기록이 없습니다.'}</strong>
          {filters.state ? <button type="button" onClick={()=>select('state','')}>전체 상태 보기</button> :
            admin && filters.scope==='mine' ? <>
              <span className="hint">다른 사용자의 저장·발행 작업도 확인할 수 있습니다.</span>
              <button type="button" onClick={()=>select('scope','all')}>전체 사용자 현황 보기</button>
            </> : <span className="hint">글을 저장하거나 발행하면 작업별 수치가 표시됩니다.</span>}
        </div>}
      </div>
    </section>
  </div>
}

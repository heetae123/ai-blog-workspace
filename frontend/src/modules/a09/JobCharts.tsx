import { Icon } from '../../app/shell/icons'
import type { JobCount, JobFilters, JobState } from './api'
import { KIND_LABEL, KIND_ORDER, STATE_LABEL } from './util'

// Colours come from CSS variables in jobboard.css (light/dark); the legend text carries the same information.
const palette = {
  SUCCESS:'var(--job-success)', FAILED:'var(--job-failed)', REVIEW_REQUIRED:'var(--job-review)', RUNNING:'var(--job-running)',
  PENDING:'var(--job-pending)', RETRYING:'var(--job-retrying)', CANCELLED:'var(--job-cancelled)'
} satisfies Record<JobState,string>
const states = Object.keys(palette) as JobState[]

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
      <div className="job-heading"><h2 id="job-state-title"><Icon name="health"/>상태별 작업</h2>
        <span className="hint">{filters.kind?KIND_LABEL[filters.kind]:'모든 종류'}</span>
      </div>
      <div className="job-wheel">
        <div className="job-pie">
          <svg viewBox="0 0 120 120" aria-hidden="true" fill="none" strokeWidth="14">
            <circle cx="60" cy="60" r="50" stroke="var(--job-track)"/>
            {rows.map(({state,count,color},index)=>{
              if(!count) return null
              const offset=rows.slice(0,index).reduce((n,r)=>n+r.count,0)/total*100
              return <circle key={state} cx="60" cy="60" r="50" pathLength="100"
                stroke={color} transform="rotate(-90 60 60)" strokeDashoffset={-offset}
                strokeDasharray={count/total*100+' 100'} pointerEvents="visibleStroke"
                opacity={!filters.state||filters.state===state?1:.32} onClick={()=>stateClick(state)}>
                <title>{STATE_LABEL[state]} {count}건</title>
              </circle>
            })}
          </svg>
          <button type="button" onClick={()=>select('state','')} aria-label={'전체 상태 '+total+'건 보기'}>
            <strong>{total.toLocaleString()}</strong><span>전체 작업</span>
          </button>
        </div>
        <div className="job-keys">
          {rows.map(({state,count,color})=><button type="button" key={state} aria-pressed={filters.state===state}
            onClick={()=>stateClick(state)} aria-controls="job-results">
            <i style={{background:color}}/>{STATE_LABEL[state]}<strong>{count.toLocaleString()}건</strong>
          </button>)}
        </div>
      </div>
    </section>
    <section className="card" aria-labelledby="job-kind-title">
      <div className="job-heading"><h2 id="job-kind-title"><Icon name="jobs"/>종류별 작업</h2>
        <span className="hint">{filters.state?STATE_LABEL[filters.state]:'전체 상태'}</span>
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
          <span className="a09-sr-only">{parts.map(p=>STATE_LABEL[p.state]+' '+p.count+'건').join(', ')}</span>
        </button>)}
        {kinds.length===0 && <div className="job-chart-empty">
          <Icon name="jobs"/>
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

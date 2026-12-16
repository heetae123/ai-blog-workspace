import type { ReactNode } from 'react'
import { Icon } from '../../app/shell/icons'
import './monitor.css'

export function MonitorTitle({title, note, refresh, busy, children}: {
  title: string; note: string; refresh: () => void; busy: boolean; children?: ReactNode
}) {
  return <header className="mon-title">
    <div><h1 className="page-title">{title}</h1><p className="hint">{note}</p></div>
    <div className="actions">
      {children}
      <button type="button" className="btn btn-quiet" disabled={busy} onClick={refresh}>
        <Icon name="sync" />{busy ? '새로 읽는 중…' : '새로고침'}
      </button>
    </div>
  </header>
}

export function Ring({value, label, color}: {value: number | null; label: string; color: string}) {
  const arc = Math.min(100, Math.max(0, value ?? 0))
  return <div className="mon-ring">
    <svg aria-hidden="true" viewBox="0 0 80 80" fill="none" strokeWidth="7">
      <circle cx="40" cy="40" r="35" stroke="var(--track)" />
      {arc > 0 && <circle cx="40" cy="40" r="35" pathLength="100" stroke={color}
        transform="rotate(-90 40 40)" strokeDasharray={arc + ' 100'} />}
    </svg>
    <strong>{label}</strong>
  </div>
}

export function Distribution({segments}: {segments: {count:number; color:string}[]}) {
  return <div className="mon-track" aria-hidden="true">
    {segments.map(({count,color},i) => count>0 && <span key={i} style={{flex:count,background:color}} />)}
  </div>
}

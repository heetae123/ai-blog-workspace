import { HealthPanel } from '../../app/HealthPanel'

export default function HealthPage() {
  return (
    <div className="page">
      <h1 className="page-title">서버 상태</h1>
      <HealthPanel />
    </div>
  )
}

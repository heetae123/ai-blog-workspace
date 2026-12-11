import { ErrorBoundary } from './ErrorBoundary'
import { HealthPanel } from './HealthPanel'

export function App() {
  return (
    <div className="shell">
      <header className="shell-header">
        <h1 className="brand">AI Blog Workspace</h1>
        <p className="subtitle">공통 기반(A00) 확인 화면</p>
      </header>
      <main className="shell-main">
        <ErrorBoundary>
          <HealthPanel />
        </ErrorBoundary>
      </main>
    </div>
  )
}

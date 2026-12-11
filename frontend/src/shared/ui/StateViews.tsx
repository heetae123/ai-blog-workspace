import type { ReactNode } from 'react'
import { ApiError } from '../api/client'
import { errorMessage } from '../api/messages'

export function LoadingState({ label = '불러오는 중…' }: { label?: string }) {
  return (
    <p className="state state-loading" role="status" aria-live="polite">
      {label}
    </p>
  )
}

interface ErrorStateProps {
  error?: unknown
  message?: string
  onRetry?: () => void
  /** Escape other than retry, e.g. a link back home. */
  action?: ReactNode
}

/** Error with an escape: a retry button and/or a custom action. */
export function ErrorState({ error, message, onRetry, action }: ErrorStateProps) {
  const text = message ?? errorMessage(error)
  const traceId = error instanceof ApiError ? error.traceId : null
  return (
    <div className="state state-error" role="alert">
      <p className="text">{text}</p>
      {traceId && <p className="text trace">추적 ID: {traceId}</p>}
      <div className="actions">
        {onRetry && (
          <button type="button" className="btn" onClick={onRetry}>
            다시 시도
          </button>
        )}
        {action}
      </div>
    </div>
  )
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="state state-empty">
      <p className="state-title">{title}</p>
      {children && <p className="text">{children}</p>}
      {action && <div className="actions">{action}</div>}
    </div>
  )
}

type BannerKind = 'success' | 'error' | 'info'

export function Banner({
  kind,
  children,
  onDismiss,
}: {
  kind: BannerKind
  children: ReactNode
  onDismiss?: () => void
}) {
  return (
    <div className={`banner banner-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <p className="text banner-text">{children}</p>
      {onDismiss && (
        <button type="button" className="btn btn-quiet" onClick={onDismiss}>
          닫기
        </button>
      )}
    </div>
  )
}

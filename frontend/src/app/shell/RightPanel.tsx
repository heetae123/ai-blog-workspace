import { lazy, Suspense, useMemo, type CSSProperties, type RefObject } from 'react'
import { LoadingState } from '../../shared/ui/StateViews'
import { ErrorBoundary } from '../ErrorBoundary'
import type { RightPanelRegistration } from '../registry/types'
import { PANEL_MAX, PANEL_MIN, PANEL_STEP } from './uiState'

interface Props {
  routeId: string
  registration: RightPanelRegistration
  payload: unknown
  width: number
  onWidth: (width: number) => void
  onClose: () => void
  /** Lets the shell move focus to the heading when the user opens the panel. */
  headingRef?: RefObject<HTMLHeadingElement | null>
}

export function RightPanel({ routeId, registration, payload, width, onWidth, onClose, headingRef }: Props) {
  const Content = useMemo(() => lazy(registration.load), [registration])
  return (
    <aside className="ws-panel" aria-label={registration.title} data-route={routeId} style={{ '--panel-width': `${width}px` } as CSSProperties}>
      <div className="ws-panel-bar">
        <h2 ref={headingRef} className="ws-panel-title" tabIndex={-1}>{registration.title}</h2>
        <div className="ws-panel-tools">
          <button type="button" className="btn btn-quiet btn-icon" aria-label="패널 좁게" disabled={width <= PANEL_MIN} onClick={() => onWidth(width - PANEL_STEP)}>
            −
          </button>
          <button type="button" className="btn btn-quiet btn-icon" aria-label="패널 넓게" disabled={width >= PANEL_MAX} onClick={() => onWidth(width + PANEL_STEP)}>
            +
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
      <div className="ws-panel-body">
        <ErrorBoundary resetKey={routeId}>
          <Suspense fallback={<LoadingState />}>
            {/* oxlint-disable-next-line react/static-components -- the component is memoized per registration with useMemo, so it is created once, not on every render */}
            <Content payload={payload} close={onClose} />
          </Suspense>
        </ErrorBoundary>
      </div>
    </aside>
  )
}

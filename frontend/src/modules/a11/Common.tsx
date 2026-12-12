import { Link } from 'react-router'
import { ErrorState } from '../../shared/ui/StateViews'
import { adminErrorMessage, isForbidden } from './util'
import './a11.css'

/** Error with a retry; a 403 from the API also offers a way back home. */
export function AdminError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <ErrorState
      error={error}
      message={adminErrorMessage(error)}
      onRetry={isForbidden(error) ? undefined : onRetry}
      action={
        <Link className="btn btn-quiet a11-link" to="/">
          홈으로 이동
        </Link>
      }
    />
  )
}

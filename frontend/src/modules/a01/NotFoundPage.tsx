import { Link, useLocation } from 'react-router'
import { ErrorState } from '../../shared/ui/StateViews'

export default function NotFoundPage() {
  const { pathname } = useLocation()
  return (
    <div className="page">
      <h1 className="page-title">페이지를 찾을 수 없습니다</h1>
      <ErrorState
        message={`주소 ${pathname} 에 해당하는 화면이 없습니다. 주소를 확인하거나 홈으로 이동해 주세요.`}
        action={
          <Link className="btn" to="/">
            홈으로 이동
          </Link>
        }
      />
    </div>
  )
}

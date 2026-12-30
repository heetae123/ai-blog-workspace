// The addresses of the former 3D scenes: kept bookmarks and old links lead to the 2D screens (B02, decision B-17).
import { Navigate, useParams, useSearchParams } from 'react-router'
import { howPath, idFrom } from './paths'

export default function MovedPage() {
  const { scene } = useParams()
  const [params] = useSearchParams()
  if (scene === 'learn') return <Navigate to="/lab/learn" replace />
  if (scene === 'settings') return <Navigate to="/lab/tune" replace />
  return <Navigate to={howPath(params.get('q') ?? '', idFrom(params.get('a')))} replace />
}

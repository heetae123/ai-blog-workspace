import { Navigate } from 'react-router'

/** `/settings` (contract 11.1): display preferences live on the account page. */
export default function SettingsRedirect() {
  return <Navigate to="/settings/account" replace />
}

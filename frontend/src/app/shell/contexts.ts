import { createContext, useContext } from 'react'
import type { Account } from '../../shared/api/models'
import type { AppRegistry } from '../registry/registry'
import type { WorkspaceContext } from '../registry/types'

export const RegistryContext = createContext<AppRegistry | null>(null)

export function useRegistry(): AppRegistry {
  const value = useContext(RegistryContext)
  if (!value) throw new Error('RegistryContext is missing')
  return value
}

export interface AuthState {
  account: Account
  /** True once a request showed the session ended while the page was open. */
  sessionExpired: boolean
}
export const AuthContext = createContext<AuthState | null>(null)

export function useAuth(): AuthState {
  const value = useContext(AuthContext)
  if (!value) throw new Error('AuthContext is missing')
  return value
}

export const WorkspaceCtx = createContext<WorkspaceContext | null>(null)

/** Hook for workspace pages (module-registry.ts: WorkspaceContext). */
export function useWorkspace(): WorkspaceContext {
  const value = useContext(WorkspaceCtx)
  if (!value) throw new Error('useWorkspace must be used inside the workspace layout')
  return value
}

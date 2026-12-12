import type { components } from './schema'

// Types come from the generated schema (docs/contracts/openapi.yaml). Run `npm run gen:api` after a contract change.
type S = components['schemas']

export type Account = S['Account']
export type Role = Account['role']
export type Preferences = S['Preferences']
export type PreferencesPatch = S['PreferencesPatch']
export type Connection = S['Connection']
export type ConnectionPage = S['ConnectionPage']
export type ConnectionStart = S['ConnectionStart']
export type ConnectionProvider = Connection['provider']
export type ConnectionStatus = Connection['status']
export type OAuthStart = S['OAuthStart']
export type CsrfToken = S['CsrfToken']
export type JobSummary = S['JobSummary']
export type NotificationPage = S['NotificationPage']
export type PasswordChange = S['PasswordChange']
export type Login = S['Login']

/** Path value of `{provider}` in /auth/connections/{provider} and /auth/oauth/{provider}. */
export type ProviderPath = 'google_login' | 'google_drive' | 'github'

export const PROVIDER_PATH: Record<ConnectionProvider, ProviderPath> = {
  GOOGLE_LOGIN: 'google_login',
  GOOGLE_DRIVE: 'google_drive',
  GITHUB: 'github',
}

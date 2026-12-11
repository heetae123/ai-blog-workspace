// Hand-written from docs/contracts/schemas (Error.json, ServiceHealth.json).
// A type generator (e.g. openapi-typescript) is not chosen yet.

export interface ApiErrorBody {
  code: string
  message: string
  trace_id: string
  retryable: boolean
  details?: Record<string, unknown>
}

export type HealthStatus = 'OK' | 'DEGRADED'
export type DbStatus = 'OK' | 'FAILED'
export type Environment = 'TEST' | 'STAGING' | 'PROD'

export interface ServiceHealth {
  status: HealthStatus
  db: DbStatus
  environment: Environment
  version: string
  checked_at: string
}

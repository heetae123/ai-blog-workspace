import { apiFetch } from '../../shared/api/client'
import type { components } from '../../shared/api/schema'

type S = components['schemas']

export type Job = S['Job']
export type JobPage = S['JobPage']
export type JobCount = NonNullable<JobPage['breakdown']>[number]
export type JobRequest = S['JobRequest']
export type JobState = Job['state']
export type JobKind = Job['kind']
export type Decision = NonNullable<Job['review']>['options'][number]
export type PostDeletionPlan = S['PostDeletionPlan']

export interface JobFilters {
  state?: JobState
  kind?: JobKind
  post_id?: string
  scope?: 'mine' | 'all'
}

const enc = encodeURIComponent

export async function listJobs(filters: JobFilters, cursor?: string, signal?: AbortSignal): Promise<JobPage> {
  const sp = new URLSearchParams({ limit: '50' })
  if (filters.state) sp.set('state', filters.state)
  if (filters.kind) sp.set('kind', filters.kind)
  if (filters.post_id) sp.set('post_id', filters.post_id)
  if (filters.scope === 'all') sp.set('scope', 'all')
  if (cursor) sp.set('cursor', cursor)
  else sp.set('breakdown','1')
  return (await apiFetch<JobPage>(`/jobs?${sp.toString()}`, { signal })).data
}

export async function getJob(id: string, signal?: AbortSignal): Promise<Job> {
  return (await apiFetch<Job>(`/jobs/${enc(id)}`, { signal })).data
}

export async function retryJob(id: string): Promise<Job> {
  return (await apiFetch<Job>(`/jobs/${enc(id)}/retry`, { method: 'POST' })).data
}

export async function cancelJob(id: string): Promise<Job> {
  return (await apiFetch<Job>(`/jobs/${enc(id)}/cancel`, { method: 'POST' })).data
}

export async function resolveJob(id: string, body: { decision: Decision; review_token: string; idempotency_key: string }): Promise<Job> {
  return (await apiFetch<Job>(`/jobs/${enc(id)}/resolve`, { method: 'POST', body })).data
}

export async function createJob(body: JobRequest): Promise<Job> {
  return (await apiFetch<Job>('/jobs', { method: 'POST', body })).data
}

export async function getDeletionPlan(postId: string, signal?: AbortSignal): Promise<PostDeletionPlan> {
  return (await apiFetch<PostDeletionPlan>(`/posts/${enc(postId)}/deletion-plan`, { method: 'POST', signal })).data
}

import { request, type APIRequestContext, type APIResponse } from '@playwright/test'
import { cred, type Who } from './env'

export const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:18580'

/** Cookie-session API client with CSRF, mirroring the frontend client. */
export class Api {
  token = ''
  constructor(readonly ctx: APIRequestContext) {}

  static async login(who: Who): Promise<Api> {
    const api = new Api(await request.newContext({ baseURL: BASE }))
    await api.refreshCsrf()
    const r = await api.post('/auth/login', cred(who))
    if (!r.ok()) throw new Error(`login ${who} failed ${r.status()}`)
    await api.refreshCsrf()
    return api
  }
  async refreshCsrf(): Promise<void> {
    this.token = (await (await this.ctx.get('/api/v1/auth/csrf')).json()).csrf_token
  }
  get(path: string): Promise<APIResponse> {
    return this.ctx.get(`/api/v1${path}`)
  }
  post(path: string, data?: unknown, headers: Record<string, string> = {}): Promise<APIResponse> {
    return this.ctx.post(`/api/v1${path}`, { data: data ?? {}, headers: { 'X-CSRFToken': this.token, ...headers } })
  }
  patch(path: string, data: unknown, headers: Record<string, string> = {}): Promise<APIResponse> {
    return this.ctx.patch(`/api/v1${path}`, { data, headers: { 'X-CSRFToken': this.token, ...headers } })
  }
  put(path: string, data: unknown, headers: Record<string, string> = {}): Promise<APIResponse> {
    return this.ctx.put(`/api/v1${path}`, { data, headers: { 'X-CSRFToken': this.token, ...headers } })
  }
  delete(path: string, data?: unknown): Promise<APIResponse> {
    return this.ctx.delete(`/api/v1${path}`, { data, headers: { 'X-CSRFToken': this.token } })
  }
  async dispose(): Promise<void> {
    await this.ctx.dispose()
  }
}

export function uuid(): string {
  return crypto.randomUUID()
}

/** Completes the fake OAuth connect flow through the real start -> provider redirect -> callback path. */
export async function apiConnect(api: Api, provider: 'google_drive' | 'github'): Promise<void> {
  const started = await api.post(`/auth/connections/${provider}/start`)
  if (!started.ok()) throw new Error(`connect start ${provider}: ${started.status()}`)
  const { authorization_url } = await started.json()
  const url = new URL(authorization_url, BASE)
  const landing = await api.ctx.get(`${url.pathname}${url.search}`, { maxRedirects: 0 })
  if (landing.status() !== 302 || !(landing.headers()['location'] ?? '').includes('connected=')) {
    throw new Error(`connect callback ${provider}: ${landing.status()} ${landing.headers()['location']}`)
  }
}

export function textDoc(...paragraphs: string[]): unknown {
  return {
    schema_version: 1,
    doc: { type: 'doc', content: paragraphs.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) },
    asset_ids: [],
  }
}

/** Creates a post and saves one draft revision through the API; returns the id. */
export async function apiPost(api: Api, title: string, ...paragraphs: string[]): Promise<{ id: string; revision: number }> {
  const created = await api.post('/posts', { idempotency_key: uuid(), title })
  if (created.status() !== 201) throw new Error(`create post ${created.status()} ${await created.text()}`)
  const post = await created.json()
  if (paragraphs.length === 0) return { id: post.id, revision: post.revision }
  const saved = await api.ctx.put(`/api/v1/posts/${post.id}/draft`, {
    data: { base_revision: post.revision, document: textDoc(...paragraphs), idempotency_key: uuid() },
    headers: { 'X-CSRFToken': api.token },
  })
  if (!saved.ok()) throw new Error(`save draft ${saved.status()} ${await saved.text()}`)
  return { id: post.id, revision: (await saved.json()).revision }
}

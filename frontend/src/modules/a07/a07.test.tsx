import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { modules as realModules } from '../../app/registry/modules'
import { registerModule } from '../../app/registry/registry'
import type { components } from '../../shared/api/schema'

type S = components['schemas']
const assign = vi.hoisted(() => vi.fn())
vi.mock('../../shared/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/navigation')>()),
  assignLocation: assign,
}))
afterEach(() => {
  vi.unstubAllGlobals()
  assign.mockClear()
})
beforeEach(() => window.localStorage.clear())

const PID = '00000000-0000-4000-8000-000000000001'
const DID = '00000000-0000-4000-8000-0000000000d1'
const JOB = '30000000-0000-4000-8000-000000000001'
const ASSET = '50000000-0000-4000-8000-000000000001'
const HASH = 'a'.repeat(64)
const PR_URL = 'https://github.com/me/blog/pull/7'
const FILE_URL = 'https://github.com/me/blog/blob/main/posts/s.md'

const dest = (over: Partial<S['PublishDestination']> = {}): S['PublishDestination'] => ({
  id: DID,
  owner: 'me',
  repo: 'blog',
  branch: 'main',
  posts_dir: 'posts',
  assets_dir: 'posts/assets',
  mode: 'DIRECT',
  profile: 'GITHUB_REPOSITORY_VIEW',
  active: true,
  private: false,
  html_url: 'https://github.com/me/blog',
  verified_at: '2026-12-12T01:00:00Z',
  created_at: '2026-12-01T00:00:00Z',
  ...over,
})

const settings = (over: Partial<S['PublishSettings']> = {}): S['PublishSettings'] => ({ connection_status: 'CONNECTED', active: dest(), past: [], ...over })

const counts = { published_current: 0, published_outdated: 0, pr_open: 0, pr_closed: 0, publishing: 0, failed: 0, review_required: 0, unpublished: 0 }
const summaryFail = { status: 502, body: errorBody('EXTERNAL_SERVICE_ERROR', 'x') }

const post = (over: Record<string, unknown> = {}) => ({
  id: PID,
  title: '발행할 글',
  slug: 's',
  category_id: null,
  tag_ids: [],
  revision: 5,
  content_hash: 'h',
  synced_revision: 5,
  published_revision: null,
  editing_state: 'DRAFT',
  favorite: false,
  archived: false,
  trashed: false,
  trashed_at: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-10T00:00:00Z',
  ...over,
})

const status = (over: Partial<S['PublishStatus']> = {}): S['PublishStatus'] => ({
  post_id: PID,
  title: '발행할 글',
  post_exists: true,
  destination_id: DID,
  state: 'NOT_PUBLISHED',
  operation: null,
  revision: null,
  published_revision: null,
  outdated: false,
  path: null,
  file_url: null,
  commit_sha: null,
  pr_number: null,
  pr_url: null,
  pr_state: null,
  job_id: null,
  remote_state: 'UNKNOWN',
  last_checked_at: new Date().toISOString(),
  version_preserved: null,
  removable_paths: [],
  other_destination_ids: [],
  deployment_state: 'NOT_APPLICABLE',
  updated_at: '2026-12-12T00:00:00Z',
  ...over,
})

const preview = (over: Partial<S['PublishPreview']> = {}): S['PublishPreview'] => ({
  id: '40000000-0000-4000-8000-000000000001',
  post_id: PID,
  revision: 5,
  content_hash: 'h',
  destination: dest(),
  mode: 'DIRECT',
  action: 'CREATE',
  path: 'posts/s.md',
  file_url: FILE_URL,
  markdown: '---\ntitle: "발행할 글"\n---\n\n<script>alert(1)</script>\n\n# 제목\n',
  files: [
    { path: 'posts/assets/1a-x.png', kind: 'ASSET', asset_id: ASSET, size: 2048, sha256: 'b'.repeat(64), blob_sha: 'c'.repeat(40), change: 'ADD' },
    { path: 'posts/s.md', kind: 'POST', asset_id: null, size: 120, sha256: 'd'.repeat(64), blob_sha: 'e'.repeat(40), change: 'ADD' },
  ],
  asset_ids: [ASSET],
  warnings: [],
  issues: [{ code: 'A07_REPO_PUBLIC', severity: 'WARNING', message: 'public' }],
  blocked: false,
  base_commit_sha: 'f'.repeat(40),
  preview_hash: HASH,
  converter_version: '1.0.0+schema.1',
  created_at: '2026-12-12T00:00:00Z',
  expires_at: '2026-12-13T00:00:00Z',
  ...over,
})

const event = (n: number, over: Partial<S['PublishEvent']> = {}): S['PublishEvent'] => ({
  id: `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  post_id: PID,
  title: `기록 ${n}`,
  destination_id: DID,
  destination_label: 'me/blog@main',
  operation: 'PUBLISH',
  mode: 'DIRECT',
  outcome: 'PUBLISHED',
  revision: 5,
  path: 'posts/s.md',
  commit_sha: 'abcdef1234567',
  pr_number: null,
  pr_url: null,
  file_url: FILE_URL,
  job_id: null,
  error_code: null,
  created_at: '2026-12-12T00:00:00Z',
  ...over,
})

const fakeJobs = registerModule({
  id: 'a09',
  routes: [{ id: 'a09.job', path: '/jobs/:jobId', load: () => Promise.resolve({ default: () => null }), layout: 'workspace', access: 'authenticated', roles: ['ADMIN', 'USER'], enabled: true }],
})
const withoutJobs = realModules.filter((m) => m.id !== 'a09')
const withJobs = [...withoutJobs, fakeJobs]

type Extra = Parameters<typeof loggedInApi>[0]

function postApi(extra: Extra = {}) {
  return loggedInApi({
    'GET /publish/settings': { body: settings() },
    [`GET /posts/${PID}`]: { body: post() },
    'GET /publish/status': { body: status() },
    ...extra,
  })
}

const POST_PATH = `/publish/github?post_id=${PID}`
const JOB_BODY = { id: JOB, kind: 'GITHUB_PUBLISH', state: 'PENDING' }
const published = { state: 'PUBLISHED', operation: 'PUBLISH', published_revision: 5, revision: 5, path: 'posts/s.md' } as const

describe('A07 settings', () => {
  it('A07-R01 not connected: link to connections, save disabled, no raw enums', async () => {
    installFakeApi(
      loggedInApi({
        'GET /publish/settings': { body: settings({ connection_status: 'NOT_CONNECTED', active: null }) },
        'GET /publish/summary': { body: { connection_status: 'NOT_CONNECTED', destination: null, counts, recent: [] } },
      }),
    )
    renderApp({ path: '/publish/github' })
    await screen.findByText('GitHub가 연결되어 있지 않습니다.')
    expect(screen.getByRole('button', { name: 'GitHub 연결하러 가기' })).toBeEnabled()
    expect(screen.getByRole('link', { name: '연결 설정에서 하기' })).toHaveAttribute('href', `/settings/connections?return_to=${encodeURIComponent('/publish/github')}`)
    // The repository form waits behind step 1 until GitHub is connected.
    expect(screen.queryByRole('button', { name: '발행 대상 저장' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/\b(NOT_CONNECTED|REAUTH_REQUIRED)\b/)
  })

  it('A07-R01 reauth required explains and links to reconnect', async () => {
    installFakeApi(loggedInApi({ 'GET /publish/settings': { body: settings({ connection_status: 'REAUTH_REQUIRED' }) }, 'GET /publish/summary': summaryFail }))
    renderApp({ path: '/publish/github' })
    await screen.findByText(/GitHub 연결이 만료되었습니다/)
    expect(screen.getByRole('button', { name: '다시 연결하기' })).toBeEnabled()
  })

  it('A07-R01 validation blocks save: assets folder must sit under the posts folder', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /publish/settings': { body: settings() }, 'GET /publish/summary': summaryFail }))
    renderApp({ path: '/publish/github' })
    const assets = await screen.findByLabelText('첨부 파일 폴더')
    await user.clear(assets)
    await user.type(assets, 'images')
    await user.click(screen.getByRole('button', { name: '발행 대상 저장' }))
    expect(await screen.findByText(/글 폴더\(posts\) 안쪽이어야 합니다/)).toBeInTheDocument()
    expect(api.count('PUT /publish/settings')).toBe(0)
    await user.clear(screen.getByLabelText('소유자(계정 또는 조직)'))
    await user.click(screen.getByRole('button', { name: '발행 대상 저장' }))
    expect(await screen.findByText(/소유자\(계정 또는 조직\) 이름을/)).toBeInTheDocument()
    expect(api.count('PUT /publish/settings')).toBe(0)
  })

  it('A07-R01 repo picker fills fields and save sends the destination', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /publish/settings': { body: settings({ active: null }) },
        'GET /publish/summary': summaryFail,
        'GET /publish/repositories': {
          body: {
            items: [
              { owner: 'me', name: 'blog', private: true, default_branch: 'trunk', can_push: true },
              { owner: 'org', name: 'ro', private: false, default_branch: 'main', can_push: false },
            ],
            next_cursor: null,
          },
        },
        'PUT /publish/settings': { body: settings() },
      }),
    )
    renderApp({ path: '/publish/github' })
    await user.click(await screen.findByRole('button', { name: '저장소 목록 불러오기' }))
    const pick = await screen.findByLabelText('내 저장소에서 고르기')
    expect(within(pick).getByRole('option', { name: /org\/ro .*쓰기 권한 없음/ })).toBeInTheDocument()
    await user.selectOptions(pick, 'me/blog')
    expect(screen.getByLabelText('브랜치')).toHaveValue('trunk')
    await user.click(screen.getByLabelText(/검토 후 반영/))
    await user.click(screen.getByRole('button', { name: '발행 대상 저장' }))
    await screen.findByText(/발행 대상을 저장했습니다/)
    expect(api.last('PUT /publish/settings')?.body).toMatchObject({ owner: 'me', repo: 'blog', branch: 'trunk', posts_dir: 'posts', assets_dir: 'posts/assets', mode: 'PR' })
  })

  it('A07-R01 server rejection (no push permission) is explained in Korean', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /publish/settings': { body: settings() },
        'GET /publish/summary': summaryFail,
        'PUT /publish/settings': { status: 422, body: errorBody('A07_REPO_NOT_WRITABLE', 'raw') },
      }),
    )
    renderApp({ path: '/publish/github' })
    await user.click(await screen.findByRole('button', { name: '발행 대상 저장' }))
    const alert = await screen.findByText(/글을 올릴 권한\(쓰기\)이 없습니다/)
    expect(alert.textContent).not.toMatch(/A07_/)
  })
})

describe('A07 preview and publish', () => {
  it('A07-R04 preview shows warnings and files, Markdown as text; confirm is hash-bound; 202 gives a job link', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(postApi({ 'POST /publish/previews': { status: 201, body: preview() }, 'POST /jobs': { status: 202, body: JOB_BODY } }))
    renderApp({ path: POST_PATH, modules: withJobs })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    expect(api.last('POST /publish/previews')?.body).toEqual({ post_id: PID, revision: 5 })
    await screen.findByText(/공개 저장소입니다/)
    expect(screen.getByText('올라갈 파일 2개', { exact: false })).toBeInTheDocument()
    expect(screen.getByLabelText(/Markdown 내용/).textContent).toContain('<script>alert(1)</script>')
    expect(document.querySelector('script')).toBeNull()
    const publish = screen.getByRole('button', { name: '발행하기' })
    expect(publish).toBeDisabled()
    await user.click(screen.getByLabelText(/동의합니다/))
    expect(publish).toBeEnabled()
    await user.click(publish)
    await screen.findByText(/발행 요청을 접수했습니다/)
    expect(api.last('POST /jobs')?.body).toMatchObject({
      kind: 'GITHUB_PUBLISH',
      post_id: PID,
      revision: 5,
      destination_id: DID,
      approved_preview_hash: HASH,
      approved_asset_ids: [ASSET],
    })
    expect(screen.getByRole('link', { name: '작업 진행 보기' })).toHaveAttribute('href', `/jobs/${JOB}`)
  })

  it('A07-R04 no job link when the job screen is not registered', async () => {
    const user = userEvent.setup()
    installFakeApi(postApi({ 'POST /publish/previews': { status: 201, body: preview() }, 'POST /jobs': { status: 202, body: JOB_BODY } }))
    renderApp({ path: POST_PATH, modules: withoutJobs })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await user.click(await screen.findByLabelText(/동의합니다/))
    await user.click(screen.getByRole('button', { name: '발행하기' }))
    await screen.findByText(/발행 요청을 접수했습니다/)
    expect(screen.queryByRole('link', { name: '작업 진행 보기' })).toBeNull()
  })

  it('A07-R04 BLOCKING preview cannot be published', async () => {
    const user = userEvent.setup()
    const blocked = preview({ blocked: true, markdown: '', issues: [{ code: 'A07_PATH_OCCUPIED', severity: 'BLOCKING', message: 'x' }] })
    const api = installFakeApi(postApi({ 'POST /publish/previews': { status: 201, body: blocked } }))
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await screen.findByText(/이 경로에 이미 다른 파일이 있습니다/)
    expect(screen.getByRole('button', { name: '발행하기' })).toBeDisabled()
    expect(screen.getByLabelText(/동의합니다/)).toBeDisabled()
    expect(api.count('POST /jobs')).toBe(0)
  })

  it('A07-R04 limit issues are explained with the sizes and counts', async () => {
    const user = userEvent.setup()
    const limits = preview({
      blocked: true,
      issues: [
        { code: 'A07_ASSET_TOO_LARGE', severity: 'BLOCKING', message: 'x' },
        { code: 'A07_TOO_MANY_ASSETS', severity: 'BLOCKING', message: 'y' },
      ],
    })
    installFakeApi(postApi({ 'POST /publish/previews': { status: 201, body: limits } }))
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await screen.findByText(/파일 하나는 25MB, 한 번에 올리는 합계는 50MB/)
    expect(screen.getByText(/첨부 파일은 40개까지/)).toBeInTheDocument()
  })

  it('A07-R04 stale preview (409) drops the preview and asks to rebuild', async () => {
    const user = userEvent.setup()
    installFakeApi(
      postApi({
        'POST /publish/previews': { status: 201, body: preview() },
        'POST /jobs': { status: 409, body: errorBody('A07_PREVIEW_STALE', 'raw', { details: { reason: 'REVISION_CHANGED' } }) },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await user.click(await screen.findByLabelText(/동의합니다/))
    await user.click(screen.getByRole('button', { name: '발행하기' }))
    await screen.findByText(/미리보기가 낡았습니다/)
    expect(screen.queryByRole('button', { name: '발행하기' })).toBeNull()
    expect(screen.getByRole('button', { name: '발행 미리보기 만들기' })).toBeEnabled()
  })

  it('A07-R04 revision conflict while previewing reloads the post and explains', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(postApi({ 'POST /publish/previews': { status: 409, body: errorBody('REVISION_CONFLICT', 'raw', { details: { current_revision: 6 } }) } }))
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await screen.findByText(/글이 그사이 수정되었습니다/)
    await waitFor(() => expect(api.count(`GET /posts/${PID}`)).toBe(2))
  })

  it('A07-R04 no destination: preview is unavailable and the reason is shown', async () => {
    installFakeApi(postApi({ 'GET /publish/settings': { body: settings({ active: null }) } }))
    renderApp({ path: POST_PATH })
    // Step 2 is the open step: the repository form is shown and the publish step waits behind it.
    expect(await screen.findByRole('button', { name: '발행 대상 저장' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '발행 미리보기 만들기' })).toBeNull()
  })

  it('A07-R04 trashed post cannot be published', async () => {
    installFakeApi(postApi({ [`GET /posts/${PID}`]: { body: post({ trashed: true }) } }))
    renderApp({ path: POST_PATH })
    await screen.findByText(/휴지통에 있는 글은 발행할 수 없습니다/)
    expect(screen.getByRole('button', { name: '발행 미리보기 만들기' })).toBeDisabled()
  })

  it("A07-R04 another user's post (404) reveals nothing and offers an exit", async () => {
    installFakeApi(postApi({ [`GET /posts/${PID}`]: { status: 404, body: errorBody('NOT_FOUND', 'x') } }))
    renderApp({ path: POST_PATH })
    await screen.findByText('글을 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 글입니다.')
    expect(screen.getByRole('link', { name: '게시글 목록으로' })).toHaveAttribute('href', '/posts')
    expect(screen.queryByRole('button', { name: '발행 미리보기 만들기' })).toBeNull()
  })

  it('A07-R04 invalid post_id in the URL shows an error with an exit', async () => {
    installFakeApi(postApi())
    renderApp({ path: '/publish/github?post_id=not-a-uuid' })
    await screen.findByText('글 주소가 올바르지 않습니다.')
    expect(screen.getByRole('link', { name: '게시글 목록으로' })).toBeInTheDocument()
  })
})

describe('A07 status panel', () => {
  const variants: [S['PublishStatus']['state'], string, Partial<S['PublishStatus']>][] = [
    ['NOT_PUBLISHED', '발행 전', {}],
    ['PUBLISHED', '발행됨', { ...published, file_url: FILE_URL, commit_sha: 'abcdef1234567', remote_state: 'IN_SYNC' }],
    ['PR_OPEN', 'PR 검토 대기', { pr_number: 7, pr_url: PR_URL, path: 'posts/s.md', revision: 5 }],
    ['PR_CLOSED', 'PR 닫힘(반영 안 됨)', { pr_number: 7, pr_url: PR_URL, path: 'posts/s.md', revision: 5 }],
    ['FAILED', '실패', { revision: 5, job_id: JOB }],
    ['REVIEW_REQUIRED', '확인 필요', { revision: 5, job_id: JOB }],
    ['PUBLISHING', '처리하는 중', { revision: 5, job_id: JOB }],
    ['UNPUBLISHED', '철회됨', { path: 'posts/s.md' }],
  ]
  it.each(variants)('A07-R03 state %s is shown in Korean', async (state, label, over) => {
    installFakeApi(postApi({ 'GET /publish/status': { body: status({ state, operation: state === 'NOT_PUBLISHED' ? null : 'PUBLISH', ...over }) } }))
    renderApp({ path: POST_PATH, modules: withJobs })
    const title = await screen.findByRole('heading', { name: /발행 상태/ })
    expect(within(title).getByText(label)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(PR_CLOSED|PR_OPEN|NOT_PUBLISHED|REVIEW_REQUIRED|PUBLISHING|UNPUBLISHED|IN_SYNC)\b/)
  })

  it('A07-R03 PR_CLOSED says nothing was merged, keeps the old revision and the outdated mark', async () => {
    installFakeApi(
      postApi({ 'GET /publish/status': { body: status({ state: 'PR_CLOSED', operation: 'PUBLISH', pr_number: 7, pr_url: PR_URL, published_revision: 3, revision: 5, path: 'posts/s.md', outdated: true }) } }),
    )
    renderApp({ path: POST_PATH })
    await screen.findByText(/병합되지 않고 닫혔습니다/)
    expect(screen.getByText('발행 후 수정됨')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '#7 열기 (새 창)' })).toHaveAttribute('href', PR_URL)
  })

  it('A07-R03 PR_OPEN is not shown as published', async () => {
    installFakeApi(postApi({ 'GET /publish/status': { body: status({ state: 'PR_OPEN', operation: 'PUBLISH', pr_number: 7, revision: 5, path: 'posts/s.md' }) } }))
    renderApp({ path: POST_PATH })
    await screen.findByText(/병합해야 발행이 완료됩니다/)
    expect(screen.queryByText('발행됨')).toBeNull()
  })

  it('A07-R03 refresh reconciles with GitHub and shows the new state', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      postApi({
        'GET /publish/status': { body: status({ state: 'PR_OPEN', operation: 'PUBLISH', pr_number: 7, revision: 5, path: 'posts/s.md' }) },
        'POST /publish/status/refresh': { body: status({ ...published, pr_number: 7, remote_state: 'IN_SYNC' }) },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '상태 새로고침' }))
    await screen.findByText('GitHub에서 최신 상태를 확인했습니다.')
    expect(api.last('POST /publish/status/refresh')?.body).toEqual({ post_id: PID, destination_id: DID })
    expect(within(screen.getByRole('heading', { name: /발행 상태/ })).getByText('발행됨')).toBeInTheDocument()
  })

  it('A07-R03 stale PR_OPEN record is reconciled once automatically', async () => {
    const api = installFakeApi(
      postApi({
        'GET /publish/status': { body: status({ state: 'PR_OPEN', operation: 'PUBLISH', pr_number: 7, revision: 5, path: 'posts/s.md', last_checked_at: '2020-01-01T00:00:00Z' }) },
        'POST /publish/status/refresh': { body: status({ state: 'PR_CLOSED', operation: 'PUBLISH', pr_number: 7, revision: 5, path: 'posts/s.md' }) },
      }),
    )
    renderApp({ path: POST_PATH })
    await screen.findByText(/병합되지 않고 닫혔습니다/)
    expect(api.count('POST /publish/status/refresh')).toBe(1)
  })

  it('A07-R03 refresh refused while a job is active explains why', async () => {
    const user = userEvent.setup()
    installFakeApi(
      postApi({
        'GET /publish/status': { body: status({ state: 'FAILED', operation: 'PUBLISH', revision: 5, path: 'posts/s.md' }) },
        'POST /publish/status/refresh': { status: 409, body: errorBody('A07_OPERATION_ACTIVE', 'raw', { details: { job_id: JOB } }) },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '상태 새로고침' }))
    await screen.findByText(/작업이 진행 중이라 지금은 실행할 수 없습니다/)
  })

  it('A07-R06 remote modified by hand is flagged', async () => {
    installFakeApi(postApi({ 'GET /publish/status': { body: status({ ...published, remote_state: 'MODIFIED' }) } }))
    renderApp({ path: POST_PATH })
    await screen.findByText(/저장소의 파일이 이 서비스가 올린 내용과 다릅니다/)
  })

  it('A07-R06 remote file is shown as text only', async () => {
    const user = userEvent.setup()
    installFakeApi(
      postApi({
        'GET /publish/status': { body: status(published) },
        'GET /publish/remote': {
          body: {
            post_id: PID,
            destination_id: DID,
            path: 'posts/s.md',
            state: 'PRESENT',
            blob_sha: 'a'.repeat(40),
            size_bytes: 40,
            content: '# 원격\n<img src=x onerror=alert(1)>',
            matches_published: false,
            branch_commit_sha: 'b'.repeat(40),
            file_url: FILE_URL,
            fetched_at: '2026-12-12T00:00:00Z',
          },
        },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: 'GitHub의 현재 파일 보기' }))
    const pre = await screen.findByLabelText(/저장소 파일 내용/)
    expect(pre.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText('다름')).toBeInTheDocument()
  })

  it('A07-R06 unpublish asks for confirmation listing the exact paths, then sends approved_paths', async () => {
    const user = userEvent.setup()
    const paths = ['posts/s.md', 'posts/assets/1a-x.png']
    const api = installFakeApi(
      postApi({
        'GET /publish/status': { body: status({ ...published, removable_paths: paths }) },
        'POST /jobs': { status: 202, body: { ...JOB_BODY, kind: 'GITHUB_UNPUBLISH' } },
      }),
    )
    renderApp({ path: POST_PATH, modules: withJobs })
    await user.click(await screen.findByRole('button', { name: '발행 철회' }))
    const dialog = await screen.findByRole('dialog', { name: '발행을 철회할까요?' })
    expect(within(dialog).getByText('posts/assets/1a-x.png')).toBeInTheDocument()
    expect(within(dialog).getByText(/과거 커밋에는 내용이 그대로 남으며/)).toBeInTheDocument()
    expect(api.count('POST /jobs')).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(api.count('POST /jobs')).toBe(0)
    await user.click(screen.getByRole('button', { name: '발행 철회' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '철회하기' }))
    await screen.findByText(/철회 요청을 접수했습니다/)
    expect(api.last('POST /jobs')?.body).toMatchObject({ kind: 'GITHUB_UNPUBLISH', post_id: PID, destination_id: DID, approved_paths: paths })
    expect(screen.getByRole('link', { name: '작업 진행 보기' })).toHaveAttribute('href', `/jobs/${JOB}`)
  })

  it('E2E-D1 a permanently deleted post still shows its kept publication and can be withdrawn', async () => {
    const user = userEvent.setup()
    const paths = ['posts/s.md']
    const api = installFakeApi(
      postApi({
        [`GET /posts/${PID}`]: { status: 404, body: errorBody('NOT_FOUND', 'x') },
        'GET /publish/status': { body: status({ ...published, post_exists: false, removable_paths: paths }) },
        'POST /jobs': { status: 202, body: { ...JOB_BODY, kind: 'GITHUB_UNPUBLISH' } },
      }),
    )
    renderApp({ path: POST_PATH, modules: withJobs })
    await screen.findByText('삭제된 글의 발행물')
    expect(screen.queryByText(/글을 찾을 수 없습니다/)).toBeNull()
    expect(screen.queryByRole('button', { name: '발행 미리보기 만들기' })).toBeNull()
    await user.click(await screen.findByRole('button', { name: '발행 철회' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '철회하기' }))
    await screen.findByText(/철회 요청을 접수했습니다/)
    expect(api.last('POST /jobs')?.body).toMatchObject({ kind: 'GITHUB_UNPUBLISH', post_id: PID, destination_id: DID, approved_paths: paths })
  })

  it('A07-R06 unpublish with changed paths (409) explains and refreshes the status', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      postApi({
        'GET /publish/status': { body: status({ ...published, removable_paths: ['posts/s.md'] }) },
        'POST /jobs': { status: 409, body: errorBody('A07_UNPUBLISH_PATHS_STALE', 'raw', { details: { paths: ['posts/s.md', 'x'] } }) },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 철회' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '철회하기' }))
    await screen.findByText(/철회할 파일 목록이 바뀌었습니다/)
    await waitFor(() => expect(api.count('GET /publish/status')).toBeGreaterThan(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('A07 history and summary', () => {
  it('A07-R06 history pages with a cursor, Korean outcomes, and links', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /publish/history': ({ url }) =>
          url.includes('cursor=c2')
            ? { body: { items: [event(3, { outcome: 'PR_CLOSED', pr_number: 7, pr_url: PR_URL })], next_cursor: null } }
            : { body: { items: [event(1), event(2, { outcome: 'FAILED', error_code: 'A07_GITHUB_API_TIMEOUT', operation: 'UNPUBLISH' })], next_cursor: 'c2' } },
      }),
    )
    renderApp({ path: '/publish/history', modules: withJobs })
    await screen.findByText('기록 1', { exact: false })
    expect(screen.getByText('실패', { selector: '.badge' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(PR_CLOSED|FAILED|PUBLISHED|UNPUBLISH)\b|A07_/)
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    await screen.findByText('기록 3', { exact: false })
    expect(screen.getByText('PR 닫힘(반영 안 됨)', { selector: '.badge' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull()
    expect(api.count('GET /publish/history')).toBe(2)
    expect(screen.getAllByRole('link', { name: '이 글의 발행 화면' })[0]).toHaveAttribute('href', `/publish/github?post_id=${PID}`)
  })

  it('A07-R06 load failure has retry and exit; empty history has a next step', async () => {
    const user = userEvent.setup()
    let fail = true
    installFakeApi(loggedInApi({ 'GET /publish/history': () => (fail ? summaryFail : { body: { items: [], next_cursor: null } }) }))
    renderApp({ path: '/publish/history' })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('link', { name: '발행 설정으로 이동' })).toBeInTheDocument()
    fail = false
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }))
    await screen.findByText('발행 기록이 없습니다.')
    expect(screen.getByRole('link', { name: 'GitHub 발행 열기' })).toHaveAttribute('href', '/publish/github')
  })

  it('A07-R06 history filtered by post sends post_id', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /publish/history': { body: { items: [event(1)], next_cursor: null } } }))
    renderApp({ path: `/publish/history?post_id=${PID}` })
    await screen.findByText('기록 1', { exact: false })
    expect(api.last('GET /publish/history')?.url).toContain(`post_id=${PID}`)
  })

  it('A07-R03 summary card shows counts and recent events', async () => {
    installFakeApi(
      loggedInApi({
        'GET /publish/settings': { body: settings() },
        'GET /publish/summary': { body: { connection_status: 'CONNECTED', destination: dest(), counts: { ...counts, published_current: 4, published_outdated: 2 }, recent: [event(1)] } },
      }),
    )
    renderApp({ path: '/publish/github' })
    const card = await screen.findByRole('region', { name: 'GitHub 발행 현황' })
    await within(card).findByText('기록 1', { exact: false })
    expect(within(card).getByText('최신 상태로 발행됨').nextSibling?.textContent).toBe('4')
    expect(within(card).getByRole('link', { name: '발행 이력 전체 보기' })).toHaveAttribute('href', '/publish/history')
  })
})

const pickPost = (over: Record<string, unknown> = {}) => post(over)

describe('A07 UX phase 1: picker, steps, return, wording', () => {
  it('UX-01 menu entry without post_id lists posts with a publish link and states', async () => {
    const user = userEvent.setup()
    const long = '아주 긴 제목 '.repeat(20)
    const api = installFakeApi(
      loggedInApi({
        'GET /publish/settings': { body: settings() },
        'GET /publish/summary': { body: { connection_status: 'CONNECTED', destination: null, counts, recent: [] } },
        'GET /posts': {
          body: {
            items: [pickPost({ title: long, published_revision: 5, editing_state: 'ACTIVE' }), pickPost({ id: PID.replace(/1$/, '2'), title: '두번째', published_revision: 2 })],
            next_cursor: null,
          },
        },
      }),
    )
    renderApp({ path: '/publish/github' })
    const link = await screen.findByRole('link', { name: `${long.trim()} 발행하기` })
    expect(link).toHaveAttribute('href', `/publish/github?post_id=${PID}`)
    expect(screen.getByText('작성 완료')).toBeInTheDocument()
    expect(screen.getByText('발행됨')).toBeInTheDocument()
    expect(screen.getByText('발행 후 수정됨')).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    await user.type(screen.getByLabelText('글 검색'), '두번째')
    await waitFor(() => expect(api.last('GET /posts')?.url).toContain('q=%EB%91%90%EB%B2%88%EC%A7%B8'))
  })

  it('UX-01 no posts: empty state with a new-post action', async () => {
    installFakeApi(loggedInApi({ 'GET /publish/settings': { body: settings() }, 'GET /publish/summary': summaryFail, 'GET /posts': { body: { items: [], next_cursor: null } } }))
    renderApp({ path: '/publish/github' })
    await screen.findByText('아직 글이 없습니다.')
    expect(screen.getByRole('link', { name: '새 글 쓰기' })).toHaveAttribute('href', '/posts/new')
  })

  it('UX-02 step guide: only the first incomplete step is expanded; counters are collapsed below', async () => {
    installFakeApi(
      loggedInApi({
        'GET /publish/settings': { body: settings({ active: null }) },
        'GET /publish/summary': summaryFail,
        'GET /posts': { body: { items: [], next_cursor: null } },
      }),
    )
    renderApp({ path: '/publish/github' })
    const steps = await screen.findByRole('list', { name: 'GitHub 발행 3단계' })
    const items = within(steps).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(within(items[0]).getByText('완료')).toBeInTheDocument()
    expect(within(items[1]).getByText('지금 할 단계')).toBeInTheDocument()
    expect(within(items[1]).getByRole('button', { name: '발행 대상 저장' })).toBeInTheDocument()
    expect(within(items[2]).getByText('아직 안 함')).toBeInTheDocument()
    expect(items[1]).toHaveAttribute('aria-current', 'step')
    expect(screen.getByText('발행 현황 자세히').closest('details')).not.toHaveAttribute('open')
  })

  it('UX-03 connect starts OAuth with return_to = this publish URL', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /publish/settings': { body: settings({ connection_status: 'NOT_CONNECTED', active: null }) },
        [`GET /posts/${PID}`]: { body: post() },
        'GET /publish/status': { body: status() },
        'POST /auth/connections/github/start': { body: { provider: 'GITHUB', authorization_url: 'https://github.com/login/oauth/authorize?x=1', expires_at: '2026-12-12T01:00:00Z' } },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: 'GitHub 연결하러 가기' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?x=1'))
    expect(api.last('POST /auth/connections/github/start')?.body).toEqual({ return_to: POST_PATH })
  })

  it('UX-03 after the OAuth callback a success banner is shown on the publish page', async () => {
    installFakeApi(postApi())
    renderApp({ path: `${POST_PATH}&connected=github`, modules: withJobs })
    expect(await screen.findByText(/GitHub 연결이 완료되었습니다/)).toBeInTheDocument()
  })

  it('UX-04 preview shows no internal terms and the consent is in plain Korean', async () => {
    const user = userEvent.setup()
    installFakeApi(postApi({ 'POST /publish/previews': { status: 201, body: preview() } }))
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await screen.findByText(/공개 저장소입니다/)
    expect(screen.getByLabelText(/이 미리보기 내용 그대로 올리는 데 동의합니다/)).toBeInTheDocument()
    expect(screen.queryByText(/승인 코드|수정본|슬러그/)).toBeNull()
    expect(screen.queryByText(HASH.slice(0, 12))).toBeNull()
  })

  it('UX-04 after submit the job is polled and the result links to GitHub', async () => {
    const user = userEvent.setup()
    installFakeApi(
      postApi({
        'POST /publish/previews': { status: 201, body: preview() },
        'POST /jobs': { status: 202, body: JOB_BODY },
        [`GET /jobs/${JOB}`]: { body: { ...JOB_BODY, state: 'SUCCESS' } },
        'GET /publish/status': { body: status({ ...published, file_url: FILE_URL }) },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await user.click(await screen.findByLabelText(/동의합니다/))
    await user.click(screen.getByRole('button', { name: '발행하기' }))
    const link = await screen.findByRole('link', { name: /GitHub에서 보기/ })
    expect(link).toHaveAttribute('href', FILE_URL)
  })

  it('UX-04 a failed job shows a plain failure message', async () => {
    const user = userEvent.setup()
    installFakeApi(
      postApi({
        'POST /publish/previews': { status: 201, body: preview() },
        'POST /jobs': { status: 202, body: JOB_BODY },
        [`GET /jobs/${JOB}`]: { body: { ...JOB_BODY, state: 'FAILED', error: { code: 'A07_REPO_NOT_WRITABLE', message: 'raw', retryable: false } } },
      }),
    )
    renderApp({ path: POST_PATH })
    await user.click(await screen.findByRole('button', { name: '발행 미리보기 만들기' }))
    await user.click(await screen.findByLabelText(/동의합니다/))
    await user.click(screen.getByRole('button', { name: '발행하기' }))
    const alert = await screen.findByText(/글을 올릴 권한\(쓰기\)이 없습니다/)
    expect(alert.closest('[role="alert"]')).not.toBeNull()
  })
})

import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useRegistry } from '../../app/shell/contexts'
import { fetchJobSummary } from '../../shared/api/auth'
import { ApiError, apiFetch } from '../../shared/api/client'
import { queryKeys } from '../../shared/api/queries'
import type { components } from '../../shared/api/schema'
import { Status, type StatusKind } from '../../shared/ui/Status'
import { useSetup } from './setup'

type DriveStatus = components['schemas']['DriveStatus']
type PublishSummary = components['schemas']['PublishSummary']
type JobSummary = components['schemas']['JobSummary']
type ConnectionStatus = DriveStatus['connection_status']

const CONNECTION_LABEL: Record<ConnectionStatus, string> = {
  CONNECTED: '연결됨',
  NOT_CONNECTED: '연결 안 됨',
  REAUTH_REQUIRED: '다시 연결 필요',
  ERROR: '연결 오류',
}

const CONNECTIONS_PATH = '/settings/connections'
const FAILED_JOBS_PATH = '/jobs?state=FAILED'

/** A 404 means the feature is not deployed on this server: its row is left out (no error banner). */
function missing(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404
}

interface Fact {
  kind: StatusKind
  label: string
  count: number
}

interface LineProps<T> {
  title: string
  query: UseQueryResult<T>
  to: string
  linkLabel: string
  connection?: ConnectionStatus
  /** Counts in order of urgency. The first that is not zero is the line's state; the others follow in words. */
  facts: (data: T) => readonly Fact[]
  /** The state when every count is zero. */
  calm: (data: T) => ReactNode
}

function Line<T>({ title, query, to, linkLabel, connection, facts, calm }: LineProps<T>) {
  if (query.error && missing(query.error)) return null
  const data = query.error ? undefined : query.data
  const off = connection !== undefined && connection !== 'CONNECTED'
  const shown = data === undefined ? [] : facts(data).filter((f) => f.count > 0)
  const main = off ? undefined : shown[0]
  const rest = off ? shown : shown.slice(1)
  return (
    <section className="a01-line" aria-label={title}>
      <h3 className="a01-line-name">{title}</h3>
      {query.isPending && <span className="hint">불러오는 중…</span>}
      {Boolean(query.error) && <span className="hint">상태를 불러오지 못했습니다.</span>}
      {data !== undefined &&
        (off ? (
          <Status kind={connection === 'NOT_CONNECTED' ? 'muted' : 'warn'}>{CONNECTION_LABEL[connection]}</Status>
        ) : main ? (
          <Status kind={main.kind}>
            {main.label} {main.count}
          </Status>
        ) : (
          calm(data)
        ))}
      {query.error ? (
        <button type="button" className="btn btn-link" onClick={() => void query.refetch()}>
          다시 시도
        </button>
      ) : (
        <Link className="btn btn-link" to={off ? CONNECTIONS_PATH : to}>
          {off ? '연결 관리' : linkLabel}
        </Link>
      )}
      {rest.length > 0 && <p className="hint a01-line-rest">{rest.map((f) => `${f.label} ${f.count}`).join(' · ')}</p>}
    </section>
  )
}

interface Todo {
  key: string
  title: string
  text: string
  to: string
  action: string
}

/** What needs the user's hand now, from the same three answers as the status lines. */
function todos(drive: DriveStatus | undefined, publish: PublishSummary | undefined, jobs: JobSummary | undefined): Todo[] {
  const list: Todo[] = []
  const broken = (s: ConnectionStatus | undefined) => s === 'REAUTH_REQUIRED' || s === 'ERROR'
  if (broken(drive?.connection_status)) list.push({ key: 'drive-auth', title: 'Google Drive를 다시 연결해 주세요', text: '연결할 때까지 글을 Drive에 저장할 수 없습니다.', to: CONNECTIONS_PATH, action: '연결 관리' })
  if (broken(publish?.connection_status)) list.push({ key: 'github-auth', title: 'GitHub를 다시 연결해 주세요', text: '연결할 때까지 글을 발행할 수 없습니다.', to: CONNECTIONS_PATH, action: '연결 관리' })
  const driveFailed = drive?.counts?.failed ?? 0
  const driveReview = drive?.counts?.review_required ?? 0
  const publishFailed = publish?.counts.failed ?? 0
  const publishReview = publish?.counts.review_required ?? 0
  if (driveFailed > 0) {
    list.push({ key: 'drive-failed', title: `Drive에 저장하지 못한 글 ${driveFailed}개`, text: '글 내용은 이 서비스에 남아 있습니다.', to: jobs && jobs.failed > 0 ? FAILED_JOBS_PATH : '/storage/sync', action: jobs && jobs.failed > 0 ? '실패한 작업 보기' : '저장 현황 보기' })
  }
  if (driveReview > 0) list.push({ key: 'drive-review', title: `Drive에서 확인이 필요한 글 ${driveReview}개`, text: 'Drive의 파일이 여기서 저장한 내용과 다릅니다.', to: '/storage/sync', action: '저장 현황 보기' })
  if (publishFailed + publishReview > 0) list.push({ key: 'publish-failed', title: `발행을 끝내지 못한 글 ${publishFailed + publishReview}개`, text: '발행 화면에서 상태를 확인해 주세요.', to: '/publish/github', action: '발행 화면으로' })
  if (publish && publish.counts.published_outdated > 0) list.push({ key: 'outdated', title: `발행한 뒤 고친 글 ${publish.counts.published_outdated}개`, text: 'GitHub에는 고치기 전 내용이 있습니다.', to: '/publish/github', action: '발행 화면으로' })
  // Job counts only when no line above already speaks about the same failure.
  if (jobs && jobs.failed > 0 && driveFailed + publishFailed === 0) list.push({ key: 'jobs-failed', title: `실패한 작업 ${jobs.failed}건`, text: '원인을 확인하고 다시 시도할 수 있습니다.', to: FAILED_JOBS_PATH, action: '실패한 작업 보기' })
  if (jobs && jobs.review_required > 0 && driveReview + publishReview === 0) list.push({ key: 'jobs-review', title: `확인이 필요한 작업 ${jobs.review_required}건`, text: '결과를 확인해야 다음으로 넘어갑니다.', to: '/jobs?state=REVIEW_REQUIRED', action: '작업 보기' })
  return list
}

/** The next step of the first setup, while the account has posts but has not published yet. */
function NextSetupStep() {
  const { next, at } = useSetup()
  if (!next || next.key === 'post') return null
  return (
    <section className="a01-todo is-info" aria-label="처음 설정">
      <h3>처음 설정 4단계 중 {at}단계: {next.label}</h3>
      <p className="text">{next.text}</p>
      <Link className="btn btn-quiet" to={next.to}>
        {next.action}
      </Link>
    </section>
  )
}

/**
 * Side column of the home page (MODULE_CONTRACTS 11.2): what to check, then the state of Drive, publishing and jobs,
 * read by A01 from their owners' APIs. A line appears only when its feature's screen is registered.
 */
export function HomeSide() {
  const { routeById } = useRegistry()
  const hasDrive = routeById.has('a05.sync')
  const hasPublish = routeById.has('a07.github')
  const hasJobs = routeById.has('a09.jobs')
  const drive = useQuery({
    queryKey: ['a01', 'home', 'drive'],
    queryFn: async ({ signal }) => (await apiFetch<DriveStatus>('/storage/drive/status', { signal })).data,
    enabled: hasDrive,
  })
  const publish = useQuery({
    queryKey: ['a01', 'home', 'publish'],
    queryFn: async ({ signal }) => (await apiFetch<PublishSummary>('/publish/summary', { signal })).data,
    enabled: hasPublish,
  })
  const jobs = useQuery({ queryKey: queryKeys.jobSummary, queryFn: ({ signal }) => fetchJobSummary(signal), enabled: hasJobs })
  if (!hasDrive && !hasPublish && !hasJobs) return null
  const todo = todos(hasDrive ? drive.data : undefined, hasPublish ? publish.data : undefined, hasJobs ? jobs.data : undefined)

  return (
    <div className="a01-side">
      <div className="a01-side-todo">
        {hasDrive && hasPublish && routeById.has('a10.connections') && <NextSetupStep />}
        {todo.length > 0 && (
          <>
            <h2 className="a01-h2">확인할 일 {todo.length}건</h2>
            <ul className="a01-todos">
              {todo.map((t) => (
                <li key={t.key} className="a01-todo">
                  <h3>{t.title}</h3>
                  <p className="text">{t.text}</p>
                  <Link className="btn btn-quiet" to={t.to}>
                    {t.action}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="a01-side-status">
        <h2 className="a01-h2">연동과 작업 상태</h2>
        {hasDrive && (
          <Line
            title="Google Drive"
            query={drive}
            to="/storage/sync"
            linkLabel="저장 현황"
            connection={drive.data?.connection_status}
            facts={(d) => [
            { kind: 'warn', label: '실패', count: d.counts?.failed ?? 0 },
            { kind: 'warn', label: '확인 필요', count: d.counts?.review_required ?? 0 },
            { kind: 'run', label: '저장 중', count: d.counts?.syncing ?? 0 },
            { kind: 'muted', label: '저장 안 된 글', count: d.counts?.unsynced ?? 0 },
            ]}
            calm={(d) => (d.state === 'SYNCED' ? <Status kind="ok">모두 저장됨</Status> : <Status kind="muted">저장할 글 없음</Status>)}
          />
        )}
        {hasPublish && (
          <Line
            title="GitHub 발행"
            query={publish}
            to="/publish/github"
            linkLabel="발행 화면"
            connection={publish.data?.connection_status}
            facts={(d) => [
            { kind: 'warn', label: '실패', count: d.counts.failed },
            { kind: 'warn', label: '확인 필요', count: d.counts.review_required },
            { kind: 'run', label: '발행 중', count: d.counts.publishing },
            { kind: 'ok', label: '최신', count: d.counts.published_current },
            { kind: 'warn', label: '수정 후 미발행', count: d.counts.published_outdated },
            { kind: 'muted', label: 'PR 검토 중', count: d.counts.pr_open },
            ]}
            calm={() => <Status kind="muted">발행한 글 없음</Status>}
          />
        )}
        {hasJobs && (
          <Line
            title="작업"
            query={jobs}
            to={jobs.data && jobs.data.failed > 0 ? FAILED_JOBS_PATH : '/jobs'}
            linkLabel={jobs.data && jobs.data.failed > 0 ? '실패한 작업' : '작업 목록'}
            facts={(d) => [
            { kind: 'warn', label: '실패', count: d.failed },
            { kind: 'warn', label: '확인 필요', count: d.review_required },
            { kind: 'run', label: '진행 중', count: d.active },
            ]}
            calm={() => <Status kind="muted">진행 중 0</Status>}
          />
        )}
      </div>
    </div>
  )
}

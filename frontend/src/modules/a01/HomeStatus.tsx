import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useRegistry } from '../../app/shell/contexts'
import { fetchJobSummary } from '../../shared/api/auth'
import { ApiError, apiFetch } from '../../shared/api/client'
import { queryKeys } from '../../shared/api/queries'
import type { components } from '../../shared/api/schema'

type DriveStatus = components['schemas']['DriveStatus']
type PublishSummary = components['schemas']['PublishSummary']
type ConnectionStatus = DriveStatus['connection_status']

const CONNECTION_LABEL: Record<ConnectionStatus, string> = {
  CONNECTED: '연결됨',
  NOT_CONNECTED: '연결되지 않음',
  REAUTH_REQUIRED: '다시 연결 필요',
  ERROR: '연결 오류',
}

const DRIVE_STATE_LABEL: Record<DriveStatus['state'], string> = {
  NOT_SYNCED: '아직 저장 안 함',
  SYNCING: '저장 중',
  SYNCED: '모두 저장됨',
  FAILED: '저장 실패 있음',
  REVIEW_REQUIRED: '확인 필요',
}

/** A 404 means the feature is not deployed on this server: the card is left out (no error banner). */
function hideOn404(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404
}

function StatusCard(props: {
  title: string
  pending: boolean
  error: unknown
  onRetry: () => void
  to: string
  linkLabel: string
  children?: ReactNode
}) {
  const { title, pending, error, onRetry, to, linkLabel, children } = props
  if (error && hideOn404(error)) return null
  return (
    <section className="card a01-status-card" aria-label={title}>
      <h2 className="card-title">{title}</h2>
      {pending && <p className="hint">불러오는 중…</p>}
      {Boolean(error) && (
        <div className="a01-status-error">
          <p className="hint">상태를 불러오지 못했습니다.</p>
          <button type="button" className="btn btn-quiet" onClick={onRetry}>
            다시 시도
          </button>
        </div>
      )}
      {!pending && !error && children}
      <Link className="btn btn-quiet" to={to}>
        {linkLabel}
      </Link>
    </section>
  )
}

function Counts({ items }: { items: readonly [string, number][] }) {
  return (
    <dl className="a01-status-counts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function ConnectionNote({ status }: { status: ConnectionStatus }) {
  if (status === 'CONNECTED') return null
  return (
    <p className="text a01-status-note">
      {CONNECTION_LABEL[status]} · <Link to="/settings/connections">연결 관리</Link>
    </p>
  )
}

function DriveCard() {
  const q = useQuery({
    queryKey: ['a01', 'home', 'drive'],
    queryFn: async ({ signal }) => (await apiFetch<DriveStatus>('/storage/drive/status', { signal })).data,
  })
  const d = q.data
  return (
    <StatusCard title="Google Drive 저장" pending={q.isPending} error={q.error} onRetry={() => void q.refetch()} to="/storage/sync" linkLabel="저장 현황 보기">
      {d && (
        <>
          <ConnectionNote status={d.connection_status} />
          {d.connection_status === 'CONNECTED' && <p className="text">{DRIVE_STATE_LABEL[d.state]}</p>}
          {d.counts && (
            <Counts
              items={[
                ['저장 안 된 글', d.counts.unsynced],
                ['실패', d.counts.failed],
                ['확인 필요', d.counts.review_required],
              ]}
            />
          )}
        </>
      )}
    </StatusCard>
  )
}

function PublishCard() {
  const q = useQuery({
    queryKey: ['a01', 'home', 'publish'],
    queryFn: async ({ signal }) => (await apiFetch<PublishSummary>('/publish/summary', { signal })).data,
  })
  const d = q.data
  return (
    <StatusCard title="GitHub 발행" pending={q.isPending} error={q.error} onRetry={() => void q.refetch()} to="/publish/github" linkLabel="발행 화면으로">
      {d && (
        <>
          <ConnectionNote status={d.connection_status} />
          <Counts
            items={[
              ['최신 발행', d.counts.published_current],
              ['수정 후 미발행', d.counts.published_outdated],
              ['PR 검토 중', d.counts.pr_open],
              ['실패', d.counts.failed],
            ]}
          />
        </>
      )}
    </StatusCard>
  )
}

function JobsCard() {
  const q = useQuery({ queryKey: queryKeys.jobSummary, queryFn: ({ signal }) => fetchJobSummary(signal) })
  const d = q.data
  return (
    <StatusCard title="작업" pending={q.isPending} error={q.error} onRetry={() => void q.refetch()} to={d && d.failed > 0 ? '/jobs?state=FAILED' : '/jobs'} linkLabel={d && d.failed > 0 ? '실패한 작업 보기' : '작업 목록 보기'}>
      {d && (
        <Counts
          items={[
            ['진행 중', d.active],
            ['실패', d.failed],
            ['확인 필요', d.review_required],
          ]}
        />
      )}
    </StatusCard>
  )
}

/**
 * Home status strip (MODULE_CONTRACTS 11.2): Drive, publishing and jobs, read by A01 from their owners' APIs.
 * A card appears only when its feature's screen is registered, so the link never leads to a missing page.
 */
export function HomeStatus() {
  const registry = useRegistry()
  const drive = registry.routeById.has('a05.sync')
  const publish = registry.routeById.has('a07.github')
  const jobs = registry.routeById.has('a09.jobs')
  if (!drive && !publish && !jobs) return null
  return (
    <div className="page a01-status">
      <h2 className="a01-status-heading">연동과 작업 상태</h2>
      <div className="a01-status-grid">
        {drive && <DriveCard />}
        {publish && <PublishCard />}
        {jobs && <JobsCard />}
      </div>
    </div>
  )
}

import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { formatDateTime } from '../../shared/format'
import { Glyph } from '../../shared/ui/Glyph'
import { Banner, ErrorState, LoadingState } from '../../shared/ui/StateViews'
import { a06Keys, useReference } from './hooks'
import { ReferenceDeleteDialog, ReferenceEditDialog } from './ReferenceDialogs'
import { ReferenceTarget, ReferenceTypeBadge } from './ReferenceParts'
import { isNotFound } from './util'
import './a06.css'

export default function ReferenceDetailPage() {
  const { referenceId = '' } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const query = useReference(referenceId)
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const ref = query.data

  const back = (
    <Link className="btn btn-quiet" to="/references">
      참고 자료 목록으로
    </Link>
  )
  if (query.isPending) return <div className="page a06"><LoadingState /></div>
  if (query.isError || !ref) {
    return (
      <div className="page a06">
        <ErrorState
          error={query.error}
          message={isNotFound(query.error) ? '참고 자료를 찾을 수 없습니다. 삭제되었거나 접근할 수 없는 자료입니다.' : undefined}
          onRetry={isNotFound(query.error) ? undefined : () => void query.refetch()}
          action={back}
        />
      </div>
    )
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: a06Keys.root })

  return (
    <div className="page a06">
      <Link className="btn btn-link is-plain back-link" to="/references">
        <Glyph name="back" />
        참고 자료 목록
      </Link>
      <h1 className="page-title a06-name">{ref.title.trim() === '' ? '제목 없음' : ref.title}</h1>
      {notice && (
        <Banner kind="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Banner>
      )}
      <section className="card a06-section" aria-label="참고 자료 정보">
        <dl className="a06-dl">
          <dt>종류</dt>
          <dd>
            <ReferenceTypeBadge type={ref.type} />
          </dd>
          <dt>대상</dt>
          <dd>
            <ReferenceTarget reference={ref} />
            {ref.type === 'DRIVE_FILE' && <p className="hint">접근 여부는 확인하지 않았습니다. 원본이 지워지면 열리지 않습니다.</p>}
          </dd>
          <dt>출처</dt>
          <dd>{ref.source || '없음'}</dd>
          <dt>저자</dt>
          <dd>{ref.author || '없음'}</dd>
          <dt>메모</dt>
          <dd>{ref.note || '없음'}</dd>
          <dt>연결된 글</dt>
          <dd>{ref.post_count}개</dd>
          <dt>수정한 때</dt>
          <dd>{formatDateTime(ref.updated_at)}</dd>
        </dl>
        <div className="actions">
          <button type="button" className="btn" onClick={() => setDialog('edit')}>
            수정
          </button>
          <button type="button" className="btn btn-danger" onClick={() => setDialog('delete')}>
            삭제
          </button>
        </div>
      </section>
      {dialog === 'edit' && (
        <ReferenceEditDialog
          reference={ref}
          onClose={() => setDialog(null)}
          onSaved={async () => {
            setDialog(null)
            await refresh()
            setNotice('참고 자료를 수정했습니다.')
          }}
        />
      )}
      {dialog === 'delete' && (
        <ReferenceDeleteDialog
          reference={ref}
          onClose={() => setDialog(null)}
          onDeleted={async () => {
            setDialog(null)
            await refresh()
            void navigate('/references')
          }}
        />
      )}
    </div>
  )
}

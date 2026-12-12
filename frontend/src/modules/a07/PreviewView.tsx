import { useId, useState } from 'react'
import { formatDateTime } from '../../shared/format'
import type { PublishPreview } from './api'
import { ACTION_LABEL, CHANGE_LABEL, formatSize, issueText, MODE_LABEL, safeHttpsUrl, SEVERITY_LABEL } from './util'

const SEV_BADGE = { INFO: 'badge-muted', WARNING: 'badge-warn', BLOCKING: 'badge-error' } as const

interface Props {
  preview: PublishPreview
  busy: boolean
  onPublish: () => void
  onDiscard: () => void
}

/** Preview + hash-bound approval. The Markdown is shown as plain text only (never rendered as HTML). */
export function PreviewView({ preview, busy, onPublish, onDiscard }: Props) {
  const [approved, setApproved] = useState(false)
  const checkId = useId()
  const dest = preview.destination
  const assets = preview.files.filter((f) => f.kind === 'ASSET')
  const warnCount = preview.issues.filter((i) => i.severity === 'WARNING').length + preview.warnings.filter((w) => w.severity === 'WARNING').length
  const fileLink = safeHttpsUrl(preview.file_url)
  const totalSize = preview.files.reduce((n, f) => n + f.size, 0)
  const hashLabel = preview.preview_hash.slice(0, 12)

  return (
    <section className="card a07-section" aria-labelledby="a07-preview-title">
      <h2 id="a07-preview-title" className="card-title">
        발행 미리보기
      </h2>
      {preview.blocked && (
        <div className="state state-error" role="alert">
          <p className="text">발행할 수 없는 문제가 있습니다. 아래 ‘발행 불가’ 항목을 해결한 뒤 미리보기를 다시 만들어 주세요.</p>
        </div>
      )}
      <dl className="rows a07-rows">
        <div className="row">
          <dt>올릴 곳</dt>
          <dd className="a07-wrap">
            {dest.owner}/{dest.repo}@{dest.branch}
          </dd>
        </div>
        <div className="row">
          <dt>저장소 공개 여부</dt>
          <dd>{dest.private === null ? '알 수 없음' : dest.private ? '비공개' : '공개 (누구나 볼 수 있음)'}</dd>
        </div>
        <div className="row">
          <dt>글 파일 경로</dt>
          <dd className="a07-wrap">{preview.path}</dd>
        </div>
        <div className="row">
          <dt>작업 내용</dt>
          <dd>{ACTION_LABEL[preview.action]}</dd>
        </div>
        <div className="row">
          <dt>반영 방식</dt>
          <dd>{MODE_LABEL[preview.mode]}</dd>
        </div>
        <div className="row">
          <dt>수정본 번호</dt>
          <dd>{preview.revision}</dd>
        </div>
        <div className="row">
          <dt>미리보기 만료</dt>
          <dd>{formatDateTime(preview.expires_at)}</dd>
        </div>
        <div className="row">
          <dt>미리보기 승인 코드</dt>
          <dd className="a07-wrap">
            <code>{hashLabel}</code>
          </dd>
        </div>
      </dl>
      {fileLink && (
        <p className="hint">
          <a href={fileLink} target="_blank" rel="noreferrer noopener">
            발행 후 GitHub에서 열릴 주소 (새 창)
          </a>
        </p>
      )}

      <h3 className="a07-h3">확인할 사항</h3>
      {preview.issues.length === 0 && preview.warnings.length === 0 ? (
        <p className="text">문제나 경고가 없습니다.</p>
      ) : (
        <ul className="a07-list" aria-label="발행 경고와 안내">
          {preview.issues.map((i, n) => (
            <li key={`i-${i.code}-${n}`} className="a07-item">
              <span className={`badge ${SEV_BADGE[i.severity]}`}>{SEVERITY_LABEL[i.severity]}</span>
              <span className="text a07-wrap">{issueText(i.code, i.message)}</span>
            </li>
          ))}
          {preview.warnings.map((w, n) => (
            <li key={`w-${w.code}-${n}`} className="a07-item">
              <span className={`badge ${SEV_BADGE[w.severity]}`}>{SEVERITY_LABEL[w.severity]}</span>
              <span className="text a07-wrap">{w.message}</span>
            </li>
          ))}
        </ul>
      )}

      <h3 className="a07-h3">
        올라갈 파일 {preview.files.length}개 <span className="hint">(합계 {formatSize(totalSize)}, 첨부 {assets.length}개)</span>
      </h3>
      <ul className="a07-list" aria-label="올라갈 파일">
        {preview.files.map((f) => (
          <li key={f.path} className="a07-item">
            <span className="badge badge-muted">{f.kind === 'POST' ? '글' : '첨부'}</span>
            <span className="text a07-wrap">
              {f.path} · {formatSize(f.size)} · {CHANGE_LABEL[f.change]}
            </span>
          </li>
        ))}
      </ul>
      <p className="hint">본문에 쓰인 첨부 파일만 올라갑니다. 연결된 참고 자료는 올라가지 않습니다.</p>

      <h3 className="a07-h3">올라갈 Markdown 내용</h3>
      {preview.markdown === '' ? (
        <p className="hint">발행 불가 문제가 있어 내용을 만들지 못했습니다.</p>
      ) : (
        <pre className="a07-pre" tabIndex={0} aria-label="Markdown 내용(글자 그대로 표시)">
          <code>{preview.markdown}</code>
        </pre>
      )}

      <div className="a07-approve">
        <div className="field-check">
          <input id={checkId} type="checkbox" checked={approved} disabled={busy || preview.blocked} onChange={(e) => setApproved(e.target.checked)} />
          <label htmlFor={checkId}>
            위 파일 {preview.files.length}개와 경고 {warnCount}건, 저장소 공개 여부를 확인했고 이 미리보기(승인 코드 {hashLabel})를 그대로 발행하는 데 동의합니다.
          </label>
        </div>
        <div className="actions">
          <button type="button" className="btn" disabled={busy || preview.blocked || !approved} onClick={onPublish}>
            {busy ? '요청하는 중…' : '발행하기'}
          </button>
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={onDiscard}>
            미리보기 닫기
          </button>
        </div>
      </div>
    </section>
  )
}

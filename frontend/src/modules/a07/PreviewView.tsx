import { useId, useState } from 'react'
import { formatDateTime } from '../../shared/format'
import { Glyph } from '../../shared/ui/Glyph'
import type { PublishPreview } from './api'
import { Fold } from './Fold'
import { ACTION_LABEL, CHANGE_LABEL, formatSize, issueText, MODE_LABEL, safeHttpsUrl, savedAs, SEVERITY_LABEL } from './util'

const NOTE_ORDER = { BLOCKING: 0, WARNING: 1, INFO: 2 } as const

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
  const warnCount = preview.issues.filter((i) => i.severity === 'WARNING').length + preview.warnings.filter((w) => w.severity === 'WARNING').length
  const fileLink = safeHttpsUrl(preview.file_url)
  const totalSize = preview.files.reduce((n, f) => n + f.size, 0)
  const hashLabel = preview.preview_hash.slice(0, 12)

  const notes = [
    ...preview.issues.map((i) => ({ code: i.code, severity: i.severity, text: issueText(i.code, i.message) })),
    ...preview.warnings.map((w) => ({ code: w.code, severity: w.severity, text: w.message })),
  ].sort((a, b) => NOTE_ORDER[a.severity] - NOTE_ORDER[b.severity])

  return (
    <>
      <div className="a07-body">
        <Fold title={`올라갈 파일 ${preview.files.length}개`} value={`합계 ${formatSize(totalSize)}`}>
          <ul className="a07-files" aria-label="올라갈 파일">
            {preview.files.map((f) => (
              <li key={f.path}>
                <strong>{f.kind === 'POST' ? '글' : '첨부'}</strong>
                <span className="a07-wrap">{f.path}</span>
                <span className="hint">
                  {formatSize(f.size)} · {CHANGE_LABEL[f.change]}
                </span>
              </li>
            ))}
          </ul>
          <p className="hint">본문에 쓰인 첨부 파일만 올라갑니다. 연결된 참고 자료는 올라가지 않습니다.</p>
        </Fold>
        <Fold title="올라갈 Markdown 내용" value="">
          {preview.markdown === '' ? (
            <p className="hint">발행 불가 문제가 있어 내용을 만들지 못했습니다.</p>
          ) : (
            <pre className="a07-pre" tabIndex={0} aria-label="Markdown 내용(글자 그대로 표시)">
              <code>{preview.markdown}</code>
            </pre>
          )}
        </Fold>
      </div>

      <section className="a07-check" aria-labelledby="a07-preview-title">
        <div className="a07-check-info">
          <h2 id="a07-preview-title" className="a07-h2">
            올리기 전에 확인하세요
          </h2>
          {preview.blocked && (
            <p className="a07-note a07-note-blocking" role="alert">
              발행할 수 없는 문제가 있습니다. 아래 ‘발행 불가’ 항목을 해결한 뒤 미리보기를 다시 만들어 주세요.
            </p>
          )}
          {notes.length === 0 ? (
            <p className="text">문제나 경고가 없습니다.</p>
          ) : (
            <ul className="a07-notes" aria-label="발행 경고와 안내">
              {notes.map((n, i) => (
                <li key={`${n.code}-${i}`} className={`a07-note a07-note-${n.severity.toLowerCase()}`}>
                  {n.severity !== 'INFO' && <Glyph name="warn" />}
                  <span className="a07-wrap">
                    <span className={n.severity === 'BLOCKING' ? 'a07-note-kind' : 'sr-only'}>{SEVERITY_LABEL[n.severity]}: </span>
                    {n.text}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <dl className="a07-facts">
            <dt>올릴 곳</dt>
            <dd>
              {dest.owner}/{dest.repo}, {dest.branch}
            </dd>
            <dt>공개 여부</dt>
            <dd>{dest.private === null ? '알 수 없음' : dest.private ? '비공개' : '공개 (누구나 볼 수 있음)'}</dd>
            <dt>파일 경로</dt>
            <dd>{preview.path}</dd>
            <dt>작업 내용</dt>
            <dd>{ACTION_LABEL[preview.action]}</dd>
            <dt>반영 방식</dt>
            <dd>{MODE_LABEL[preview.mode]}</dd>
            <dt>올릴 내용</dt>
            <dd>{savedAs(preview.revision)}</dd>
            <dt>미리보기</dt>
            <dd>{formatDateTime(preview.expires_at)}까지 유효</dd>
            <dt>승인 코드</dt>
            <dd>
              <code>{hashLabel}</code>
            </dd>
          </dl>
          {fileLink && (
            <a className="a07-out" href={fileLink} target="_blank" rel="noreferrer noopener">
              발행 후 GitHub에서 열릴 주소 (새 창)
            </a>
          )}
        </div>
        <div className="a07-approve">
          <div className="field-check">
            <input id={checkId} type="checkbox" checked={approved} disabled={busy || preview.blocked} onChange={(e) => setApproved(e.target.checked)} />
            <label htmlFor={checkId}>
              파일 {preview.files.length}개와 경고 {warnCount}건, 저장소 공개 여부를 확인했고 이 내용 그대로 올리는 데 동의합니다.
            </label>
          </div>
          <button type="button" className="btn btn-block a07-go" disabled={busy || preview.blocked || !approved} onClick={onPublish}>
            {busy ? '요청하는 중…' : '발행하기'}
          </button>
          <button type="button" className="btn btn-link btn-block a07-close" disabled={busy} onClick={onDiscard}>
            미리보기 닫기
          </button>
        </div>
      </section>
    </>
  )
}

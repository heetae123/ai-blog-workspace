import { useState } from 'react'
import { formatDateTime } from '../../shared/format'
import { ConfirmDialog } from '../../shared/ui/ConfirmDialog'
import { PreviewPane } from './PreviewPane'
import type { ConflictView } from './session'

interface Props {
  conflict: ConflictView
  onUseServer: () => void
  onOverwrite: () => void
  onSaveAsNew: () => void
}

/** 409 and stale recovery records: server version and mine side by side (tabs at 390 px), three explicit choices, no merging (16.6). */
export function ConflictScreen({ conflict, onUseServer, onOverwrite, onSaveAsNew }: Props) {
  const [tab, setTab] = useState<'mine' | 'server'>('mine')
  const [confirmServer, setConfirmServer] = useState(false)
  const [confirmOverwrite, setConfirmOverwrite] = useState(false)
  const server = conflict.server
  const why =
    conflict.kind === 'stale-recovery'
      ? '이 브라우저에 보관된 내용을 만든 뒤 서버의 글이 바뀌었습니다.'
      : '다른 곳에서 이 글이 먼저 수정되어 자동 저장을 멈췄습니다.'
  return (
    <section className="a02-conflict" aria-label="저장 충돌">
      <h2 className="page-title a02-conflict-title">내용을 어떻게 할까요?</h2>
      <p className="text">{why} 자동으로 합치지 않습니다. 아래에서 어느 쪽을 쓸지 선택해 주세요. 선택하기 전에는 내 본문이 이 브라우저에 보관됩니다.</p>
      <div className="a02-tabs a02-conflict-tabs" role="tablist" aria-label="비교 보기">
        <button type="button" role="tab" aria-selected={tab === 'mine'} className={`btn btn-quiet${tab === 'mine' ? ' is-active' : ''}`} onClick={() => setTab('mine')}>
          내 본문
        </button>
        <button type="button" role="tab" aria-selected={tab === 'server'} className={`btn btn-quiet${tab === 'server' ? ' is-active' : ''}`} onClick={() => setTab('server')}>
          서버 최신본
        </button>
      </div>
      <div className="a02-conflict-cols">
        <div className="a02-conflict-col" hidden={tab !== 'mine'} data-side="mine">
          <h3 className="a02-side-title">내 본문</h3>
          <p className="text hint">{conflict.mine.title.trim() === '' ? '제목 없음' : conflict.mine.title}</p>
          <PreviewPane source={conflict.mine.markdown !== null ? { kind: 'markdown', text: conflict.mine.markdown } : { kind: 'doc', doc: conflict.mine.document }} />
        </div>
        <div className="a02-conflict-col" hidden={tab !== 'server'} data-side="server">
          <h3 className="a02-side-title">서버 최신본</h3>
          {conflict.loading && <p className="text">서버의 최신 글을 불러오는 중…</p>}
          {conflict.error && (
            <p className="text field-error" role="alert">
              {conflict.error}
            </p>
          )}
          {server && (
            <>
              <p className="text hint">
                수정본 {server.revision} · {formatDateTime(server.savedAt)} · {server.title.trim() === '' ? '제목 없음' : server.title}
              </p>
              <PreviewPane source={{ kind: 'doc', doc: server.document }} />
            </>
          )}
        </div>
      </div>
      {conflict.error && !server && <p className="text hint">서버 최신본을 읽지 못하면 선택할 수 없습니다. 잠시 후 이 화면을 다시 열어 주세요.</p>}
      {conflict.error && server && (
        <p className="text field-error" role="alert">
          {conflict.error}
        </p>
      )}
      <div className="actions a02-conflict-actions">
        <button type="button" className="btn" disabled={!server || conflict.busy} onClick={() => setConfirmServer(true)}>
          서버본 사용
        </button>
        <button type="button" className="btn" disabled={!server || conflict.busy} onClick={() => setConfirmOverwrite(true)}>
          내 본문으로 덮어쓰기
        </button>
        <button type="button" className="btn" disabled={conflict.busy} onClick={onSaveAsNew}>
          내 본문을 새 글로 저장
        </button>
      </div>
      {confirmServer && (
        <ConfirmDialog
          title="서버본을 사용할까요?"
          onCancel={() => setConfirmServer(false)}
          actions={[
            { label: '취소', onClick: () => setConfirmServer(false), kind: 'quiet' },
            {
              label: '서버본 사용',
              kind: 'danger',
              onClick: () => {
                setConfirmServer(false)
                onUseServer()
              },
            },
          ]}
        >
          <p className="text">내 변경 사항과 이 브라우저에 보관된 복구 기록이 사라집니다. 되돌릴 수 없습니다.</p>
        </ConfirmDialog>
      )}
      {confirmOverwrite && (
        <ConfirmDialog
          title="내 본문으로 덮어쓸까요?"
          onCancel={() => setConfirmOverwrite(false)}
          actions={[
            { label: '취소', onClick: () => setConfirmOverwrite(false), kind: 'quiet' },
            {
              label: '덮어쓰기',
              onClick: () => {
                setConfirmOverwrite(false)
                onOverwrite()
              },
            },
          ]}
        >
          <p className="text">서버의 최신본은 새 수정본 아래로 덮입니다. 이전 서버본은 이전 수정본으로 남지만 중요 버전으로 지정하지 않았다면 복원할 수 없습니다.</p>
        </ConfirmDialog>
      )}
    </section>
  )
}

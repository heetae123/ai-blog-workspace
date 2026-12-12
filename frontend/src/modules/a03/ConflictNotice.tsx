/** 409 REVISION_CONFLICT: a clear message and a reload action (13.3). */
export function ConflictNotice({ currentRevision, onReload }: { currentRevision: number | null; onReload: () => void }) {
  return (
    <div className="banner banner-error" role="alert">
      <p className="text banner-text">
        다른 곳에서 이 글이 먼저 수정되었습니다
        {currentRevision !== null ? ` (현재 수정본 ${currentRevision})` : ''}. 지금 입력한 내용은 저장되지 않았습니다. 최신 내용을 불러온 뒤 다시 수정해 주세요.
      </p>
      <button type="button" className="btn btn-quiet" onClick={onReload}>
        최신 내용 불러오기
      </button>
    </div>
  )
}

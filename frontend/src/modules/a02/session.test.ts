import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromMarkdown, hashOf, normalize, type DocNode, type Document } from './model'
import { MemoryRecoveryStore, type RecoveryRecord } from './recovery'
import { saveLabel } from './labels'
import { EditorSession } from './session'
import { conflictBody, hashOfText, installDraftApi, POST_ID, postFixture, snapshotFixture, textDoc } from './testkit'
import { errorBody } from '../../test/harness'

const USER = '11111111-1111-4111-8111-111111111111'
let store: MemoryRecoveryStore
let sessions: EditorSession[] = []

beforeEach(() => {
  vi.useFakeTimers()
  store = new MemoryRecoveryStore()
})
afterEach(() => {
  sessions.forEach((s) => s.dispose())
  sessions = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function open(doc: Document = textDoc('안녕'), over: { post?: Partial<ReturnType<typeof postFixture>>; snapshot?: Record<string, unknown> } = {}) {
  const post = postFixture({ content_hash: normalize(doc).hash, ...over.post })
  const snapshot = snapshotFixture({ document: doc, content_hash: normalize(doc).hash, revision: post.revision, ...over.snapshot })
  const session = new EditorSession({ userId: USER, env: 'test', store, post, snapshot })
  sessions.push(session)
  return session
}

const richJson = (...paragraphs: string[]) => textDoc(...paragraphs).doc as DocNode
const flushMicro = () => vi.advanceTimersByTimeAsync(0)

const underlineDoc: Document = {
  schema_version: 1,
  asset_ids: [],
  doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '밑줄 글자', marks: [{ type: 'underline' }] }] }] },
}
const headingDoc: Document = {
  schema_version: 1,
  asset_ids: [],
  doc: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '제목' }] }, { type: 'paragraph', content: [{ type: 'text', text: '본문 글' }] }] },
}

describe('A02-R02 RICH and MARKDOWN modes', () => {
  it('A02-R02 a lossless document switches at once and the round trip keeps the same hash', () => {
    installDraftApi()
    const s = open(headingDoc)
    s.requestMode('MARKDOWN')
    const st = s.getSnapshot()
    expect(st.dialog).toBeNull()
    expect(st.editMode).toBe('MARKDOWN')
    expect(st.markdown).toContain('# 제목')
    const back = fromMarkdown(st.markdown).document as Document
    expect(hashOf(back)).toBe(hashOf(headingDoc))
    // Switching alone changes nothing: no unsaved work.
    expect(st.dirty).toBe(false)
  })

  it('A02-R02 underline is a WARNING: the user sees the loss, cancel stays in RICH, approve switches without changing the document', async () => {
    const api = installDraftApi()
    const s = open(underlineDoc)
    s.requestMode('MARKDOWN')
    let d = s.getSnapshot().dialog
    expect(d?.type).toBe('loss')
    if (d?.type === 'loss') {
      expect(d.warnings.map((w) => w.code)).toContain('A04_UNDERLINE_DROPPED')
      expect(d.warnings[0].path).not.toBe('')
    }
    s.cancelDialog()
    expect(s.getSnapshot().editMode).toBe('RICH')
    s.requestMode('MARKDOWN')
    s.approveLoss()
    expect(s.getSnapshot().editMode).toBe('MARKDOWN')
    expect(s.getSnapshot().mdLossyUntouched).toBe(true)
    // Not edited: nothing is applied or saved, and going back keeps the underline.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(api.puts).toHaveLength(0)
    s.requestMode('RICH')
    expect(s.getSnapshot().dialog).toBeNull()
    expect(JSON.stringify(s.getSnapshot().doc)).toContain('underline')
    d = s.getSnapshot().dialog
    expect(d).toBeNull()
  })

  it('A02-R02 after an approved lossy switch the first edit applies and the approved loss reaches the saved document', async () => {
    const api = installDraftApi()
    const s = open(underlineDoc)
    s.requestMode('MARKDOWN')
    s.approveLoss()
    s.setMarkdown(`${s.getSnapshot().markdown.trimEnd()} 더하기\n`)
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.puts).toHaveLength(1)
    expect(JSON.stringify(api.puts[0].document)).not.toContain('underline')
    expect(JSON.stringify(api.puts[0].document)).toContain('더하기')
  })

  it('A02-R02 Markdown edits without WARNING are applied automatically and saved as a normal draft', async () => {
    const api = installDraftApi()
    const s = open(headingDoc)
    s.requestMode('MARKDOWN')
    s.setMarkdown('# 새 제목\n\n새 본문\n')
    expect(s.getSnapshot().mdUnapplied).toBe(true)
    expect(saveLabel(s.getSnapshot(), null)).toBe('Markdown 변경 적용 대기 중')
    await vi.advanceTimersByTimeAsync(2000)
    const st = s.getSnapshot()
    expect(api.puts).toHaveLength(1)
    expect(st.mdUnapplied).toBe(false)
    expect(JSON.stringify(st.doc)).toContain('새 본문')
    expect(saveLabel(st, null)).toBe('임시 저장 완료')
  })

  it('A02-R02 a WARNING in the Markdown is not applied: status says so, nothing is sent, the buffer and leave guard hold it', async () => {
    const api = installDraftApi()
    const s = open(headingDoc)
    s.requestMode('MARKDOWN')
    s.setMarkdown('# 제목\n\n<div>원시 HTML</div>\n')
    await vi.advanceTimersByTimeAsync(2000)
    const st = s.getSnapshot()
    expect(api.puts).toHaveLength(0)
    expect(st.mdUnapplied).toBe(true)
    expect(st.mdPending?.warnings.map((w) => w.code)).toContain('A04_RAW_HTML_PRESERVED')
    expect(saveLabel(st, null)).toBe('Markdown 변경 미적용(확인 필요)')
    expect(saveLabel(st, { connected: true, state: 'SYNCED' })).not.toMatch(/저장 완료/)
    expect(st.dirty).toBe(true)
    expect(s.getGuard().dirty).toBe(true)
    const record = await store.get(USER, POST_ID)
    expect(record?.markdown).toContain('원시 HTML')
    expect(record?.mode).toBe('MARKDOWN')
    // saveDraft refuses (needs confirmation) and sends nothing.
    expect(await s.saveDraft()).toEqual({ ok: false })
    expect(api.puts).toHaveLength(0)
  })

  it('A02-R02 "적용" shows the warnings, approval applies that source hash and then the draft is saved', async () => {
    const api = installDraftApi()
    const s = open(headingDoc)
    s.requestMode('MARKDOWN')
    s.setMarkdown('# 제목\n\n<div>원시 HTML</div>\n')
    await vi.advanceTimersByTimeAsync(2000)
    s.requestApply()
    const d = s.getSnapshot().dialog
    expect(d?.type).toBe('apply')
    s.approveApply()
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.getSnapshot().mdUnapplied).toBe(false)
    expect(JSON.stringify(s.getSnapshot().doc)).toContain('unsupportedBlock')
    expect(api.puts).toHaveLength(1)
  })

  it('A02-R02 when the source changes after the warnings were shown the user must confirm again', async () => {
    installDraftApi()
    const s = open(headingDoc)
    s.requestMode('MARKDOWN')
    s.setMarkdown('# 제목\n\n<div>하나</div>\n')
    await vi.advanceTimersByTimeAsync(2000)
    s.requestApply()
    s.setMarkdown('# 제목\n\n<div>둘</div>\n')
    s.approveApply()
    const d = s.getSnapshot().dialog
    expect(d?.type === 'apply' && d.reconfirm).toBe(true)
    expect(s.getSnapshot().mdUnapplied).toBe(true)
    s.approveApply()
    expect(s.getSnapshot().mdUnapplied).toBe(false)
  })

  it('A02-R02 leaving MARKDOWN with an unapplied change goes through the apply step; cancel stays, revert restores the last applied Markdown', async () => {
    installDraftApi()
    const s = open(headingDoc)
    s.requestMode('MARKDOWN')
    const original = s.getSnapshot().markdown
    s.setMarkdown(`${original}\n<div>x</div>\n`)
    await vi.advanceTimersByTimeAsync(2000)
    s.requestMode('RICH')
    expect(s.getSnapshot().dialog?.type).toBe('apply')
    s.cancelDialog()
    expect(s.getSnapshot().editMode).toBe('MARKDOWN')
    s.requestMode('RICH')
    s.revertMarkdown()
    expect(s.getSnapshot().markdown).toBe(original)
    expect(s.getSnapshot().mdUnapplied).toBe(false)
    s.requestMode('RICH')
    expect(s.getSnapshot().editMode).toBe('RICH')
  })

  it('A02-R02 PREVIEW shows the unapplied Markdown source when there is one and needs no confirmation', () => {
    installDraftApi()
    const s = open(headingDoc)
    s.requestMode('MARKDOWN')
    s.setMarkdown('# 제목\n\n<div>원시</div>\n')
    s.requestMode('PREVIEW')
    expect(s.getSnapshot().view).toBe('PREVIEW')
    expect(s.getSnapshot().dialog).toBeNull()
    s.requestMode('RICH')
    expect(s.getSnapshot().dialog?.type).toBe('apply')
  })
})

describe('A02-R03 session level', () => {
  it('A02-R03 autosave sends only PUT draft: no /versions or /jobs requests', async () => {
    const d = installDraftApi()
    const s = open()
    for (let i = 0; i < 3; i += 1) {
      s.editorChanged(richJson(`편집 ${i}`))
      await vi.advanceTimersByTimeAsync(2000)
    }
    expect(d.puts).toHaveLength(3)
    expect(d.api.calls.filter((c) => /versions|jobs/.test(c.path))).toHaveLength(0)
  })

  it('A02-R03 409 whose current hash equals mine continues silently with the new revision', async () => {
    const mine = hashOfText('같은 본문')
    const d = installDraftApi()
    d.state.fail = () => ({ status: 409, body: conflictBody(mine, 8) })
    const s = open()
    s.editorChanged(richJson('같은 본문'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.getSnapshot().conflict).toBeNull()
    expect(s.getSnapshot().saver.status).toBe('clean')
    d.state.fail = null
    s.editorChanged(richJson('다음 입력'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(d.puts[d.puts.length - 1].base).toBe(8)
  })

  describe('409 with a different body', () => {
    async function conflicted() {
      const serverDoc = textDoc('서버에 있는 본문')
      const d = installDraftApi({
        [`GET /posts/${POST_ID}`]: { body: postFixture({ revision: 9, title: '서버 제목', content_hash: hashOfText('서버에 있는 본문') }) },
        [`GET /posts/${POST_ID}/document`]: { body: snapshotFixture({ revision: 9, document: serverDoc, content_hash: hashOfText('서버에 있는 본문') }) },
      })
      d.state.fail = () => ({ status: 409, body: conflictBody(hashOfText('서버에 있는 본문'), 9) })
      const s = open()
      s.editorChanged(richJson('내가 쓴 본문'))
      await vi.advanceTimersByTimeAsync(2000)
      await vi.advanceTimersByTimeAsync(0)
      return { d, s }
    }

    it('A02-R03 stops autosave, opens the comparison with server and mine, and keeps my body in the buffer', async () => {
      const { d, s } = await conflicted()
      const st = s.getSnapshot()
      expect(st.conflict?.kind).toBe('save')
      expect(st.conflict?.server?.revision).toBe(9)
      expect(JSON.stringify(st.conflict?.mine.document)).toContain('내가 쓴 본문')
      expect(saveLabel(st, null)).toContain('저장 충돌')
      s.editorChanged(richJson('내가 쓴 본문 더'))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(d.puts).toHaveLength(1)
      expect((await store.get(USER, POST_ID))?.document).toBeTruthy()
    })

    it('A02-R03 "서버본 사용" replaces my body with the server version and drops the buffer', async () => {
      const { s } = await conflicted()
      s.useServerVersion()
      const st = s.getSnapshot()
      expect(st.conflict).toBeNull()
      expect(JSON.stringify(st.doc)).toContain('서버에 있는 본문')
      expect(st.title).toBe('서버 제목')
      expect(st.dirty).toBe(false)
      await flushMicro()
      expect(await store.get(USER, POST_ID)).toBeNull()
    })

    it('A02-R03 "내 본문으로 덮어쓰기" saves with the server current revision as base_revision', async () => {
      const { d, s } = await conflicted()
      d.state.fail = null
      d.state.revision = 9
      await s.overwriteWithMine()
      expect(d.puts[d.puts.length - 1].base).toBe(9)
      expect(JSON.stringify(d.puts[d.puts.length - 1].document)).toContain('내가 쓴 본문')
      expect(s.getSnapshot().conflict).toBeNull()
    })

    it('A02-R03 "새 글로 저장" creates a post, saves my body there and reopens the server version', async () => {
      const { d, s } = await conflicted()
      const NEW_ID = '30000000-0000-4000-8000-0000000000aa'
      d.api.set('POST /posts', { body: postFixture({ id: NEW_ID, revision: 0, title: '' }) })
      d.api.set(`PUT /posts/${NEW_ID}/draft`, ({ body }) => {
        const b = body as { document: Document }
        return { body: { post_id: NEW_ID, revision: 1, content_hash: normalize(b.document).hash, saved_at: '2026-12-12T00:00:00Z', changed: true } }
      })
      await s.saveMineAsNewPost()
      expect(d.api.count('POST /posts')).toBe(1)
      expect(d.api.last(`PUT /posts/${NEW_ID}/draft`)).toBeTruthy()
      expect(s.getSnapshot().savedAsNewPostId).toBe(NEW_ID)
      expect(JSON.stringify(s.getSnapshot().doc)).toContain('서버에 있는 본문')
    })
  })

  it('A02-R03 a trashed post (409 A03_POST_TRASHED) turns the editor read-only and stops saving', async () => {
    const d = installDraftApi()
    d.state.fail = () => ({ status: 409, body: errorBody('A03_POST_TRASHED', '휴지통') })
    const s = open()
    s.editorChanged(richJson('수정'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(s.getSnapshot().readOnly).toBe('trashed')
    expect(saveLabel(s.getSnapshot(), null)).toContain('읽기 전용')
  })
})

describe('A02-R04 recovery buffer, guard and tabs', () => {
  const record = (over: Partial<RecoveryRecord> = {}): RecoveryRecord => ({
    schema: 1,
    env: 'test',
    user_id: USER,
    post_key: POST_ID,
    tab_id: 'other-tab',
    base_revision: 3,
    base_content_hash: hashOfText('안녕'),
    mode: 'RICH',
    document: textDoc('복구할 본문'),
    content_hash: hashOfText('복구할 본문'),
    markdown: null,
    title: null,
    converter_version: '1',
    updated_at: '2026-12-12T01:00:00Z',
    ...over,
  })

  it('A02-R04 same hash and no unapplied source: the record is deleted silently', async () => {
    installDraftApi()
    await store.put(record({ content_hash: hashOfText('안녕'), document: textDoc('안녕') }))
    const s = open()
    await s.checkRecovery()
    expect(s.getSnapshot().dialog).toBeNull()
    expect(s.getSnapshot().conflict).toBeNull()
    expect(await store.get(USER, POST_ID)).toBeNull()
  })

  it('A02-R04 same base revision: offers recovery; recovering loads it unsaved on the server revision, discarding deletes it', async () => {
    const d = installDraftApi()
    await store.put(record())
    const s = open()
    await s.checkRecovery()
    expect(s.getSnapshot().dialog?.type).toBe('recover')
    s.restoreRecord()
    let st = s.getSnapshot()
    expect(JSON.stringify(st.doc)).toContain('복구할 본문')
    expect(st.dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(d.puts[0].base).toBe(3)
    st = s.getSnapshot()
    expect(st.dirty).toBe(false)

    await store.put(record({ post_key: POST_ID }))
    const s2 = open()
    await s2.checkRecovery()
    s2.discardRecord()
    await flushMicro()
    expect(await store.get(USER, POST_ID)).toBeNull()
  })

  it('A02-R04 a different base revision never recovers automatically: the comparison screen opens', async () => {
    installDraftApi()
    await store.put(record({ base_revision: 2 }))
    const s = open()
    await s.checkRecovery()
    const st = s.getSnapshot()
    expect(st.dialog).toBeNull()
    expect(st.conflict?.kind).toBe('stale-recovery')
    expect(JSON.stringify(st.conflict?.mine.document)).toContain('복구할 본문')
    expect(JSON.stringify(st.conflict?.server?.document)).toContain('안녕')
  })

  it('A02-R04 an unapplied Markdown source in the record blocks the silent delete', async () => {
    installDraftApi()
    await store.put(record({ content_hash: hashOfText('안녕'), document: textDoc('안녕'), markdown: '# 미적용\n\n<div>x</div>' }))
    const s = open()
    await s.checkRecovery()
    expect(s.getSnapshot().dialog?.type).toBe('recover')
    s.restoreRecord()
    expect(s.getSnapshot().editMode).toBe('MARKDOWN')
    expect(s.getSnapshot().markdown).toContain('미적용')
  })

  it('A02-R04 the buffer is written 0.5 s after a change, immediately on hidden and pagehide, and deleted on the matching ACK', async () => {
    const d = installDraftApi()
    const s = open()
    s.editorChanged(richJson('입력 중'))
    await vi.advanceTimersByTimeAsync(499)
    expect(await store.get(USER, POST_ID)).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    const first = await store.get(USER, POST_ID)
    expect(first?.base_revision).toBe(3)
    expect(first?.base_content_hash).toBe(hashOfText('안녕'))
    expect(first?.content_hash).toBe(hashOfText('입력 중'))
    expect(first?.mode).toBe('RICH')

    s.editorChanged(richJson('입력 중 더'))
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushMicro()
    expect((await store.get(USER, POST_ID))?.content_hash).toBe(hashOfText('입력 중 더'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })

    s.editorChanged(richJson('입력 중 더 더'))
    window.dispatchEvent(new Event('pagehide'))
    await flushMicro()
    expect((await store.get(USER, POST_ID))?.content_hash).toBe(hashOfText('입력 중 더 더'))

    await vi.advanceTimersByTimeAsync(2000)
    expect(d.puts).toHaveLength(1)
    await flushMicro()
    expect(await store.get(USER, POST_ID)).toBeNull()
  })

  it('A02-R04 text typed while a request is in flight keeps its own record (the ACK hash differs)', async () => {
    const gates: (() => void)[] = []
    const d = installDraftApi()
    const original = d.api.last
    void original
    d.api.set(`PUT /posts/${POST_ID}/draft`, async ({ body }) => {
      const b = body as { document: Document }
      await new Promise<void>((r) => gates.push(r))
      d.state.revision += 1
      return { body: { post_id: POST_ID, revision: d.state.revision, content_hash: normalize(b.document).hash, saved_at: '2026-12-12T00:00:00Z', changed: true } }
    })
    const s = open()
    s.editorChanged(richJson('보내는 중'))
    await vi.advanceTimersByTimeAsync(2000)
    s.editorChanged(richJson('보내는 중 새 글자'))
    gates.shift()?.()
    await vi.advanceTimersByTimeAsync(600)
    const kept = await store.get(USER, POST_ID)
    expect(kept?.content_hash).toBe(hashOfText('보내는 중 새 글자'))
  })

  it('A02-R04 guard: dirty while unsaved, saveDraft resolves ok with the ACK revision, discard is synchronous and clears the buffer', async () => {
    const d = installDraftApi()
    const s = open()
    expect(s.getGuard().dirty).toBe(false)
    s.editorChanged(richJson('저장할 글'))
    expect(s.getGuard().dirty).toBe(true)
    const result = await s.saveDraft()
    expect(result).toEqual({ ok: true, revision: 4 })
    expect(d.puts).toHaveLength(1)
    expect(s.getGuard().dirty).toBe(false)

    s.editorChanged(richJson('버릴 글'))
    expect(s.getGuard().dirty).toBe(true)
    await vi.advanceTimersByTimeAsync(600) // buffer written
    expect(await store.get(USER, POST_ID)).not.toBeNull()
    const ret = s.getGuard().discard()
    expect(ret).toBeUndefined() // synchronous
    expect(s.getGuard().dirty).toBe(false)
    await flushMicro()
    expect(await store.get(USER, POST_ID)).toBeNull()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(d.puts).toHaveLength(1)
  })

  it('A02-R04 saveDraft fails (ok false) while the server is unreachable, the content stays buffered, and the retry succeeds later', async () => {
    const d = installDraftApi()
    d.state.fail = () => ({ status: 503, body: errorBody('SERVICE_UNAVAILABLE', '불가') })
    const s = open()
    s.editorChanged(richJson('오프라인 입력'))
    const failed = await s.saveDraft()
    expect(failed.ok).toBe(false)
    expect(saveLabel(s.getSnapshot(), null)).toBe('저장 실패, 다시 시도 중')
    expect((await store.get(USER, POST_ID))?.content_hash).toBe(hashOfText('오프라인 입력'))
    d.state.fail = null
    await vi.advanceTimersByTimeAsync(5000)
    expect(s.getSnapshot().saver.status).toBe('clean')
    await flushMicro()
    expect(await store.get(USER, POST_ID)).toBeNull()
  })

  it('A02-R04 after a 401 the leave guard\'s discard keeps the recovery record (16.4 401 row)', async () => {
    const d = installDraftApi()
    d.state.fail = () => ({ status: 401, body: errorBody('AUTH_REQUIRED', '로그인이 필요합니다.') })
    const s = open()
    s.editorChanged(richJson('만료 직전 입력'))
    expect((await s.saveDraft()).ok).toBe(false)
    expect(s.getSnapshot().saver.haltReason).toBe('auth')
    s.getGuard().discard()
    await flushMicro()
    expect((await store.get(USER, POST_ID))?.content_hash).toBe(hashOfText('만료 직전 입력'))
    // Re-login: a new session on the same post is offered the record.
    const again = open(textDoc('안녕'), {})
    await again.checkRecovery()
    expect(again.getSnapshot().dialog?.type).toBe('recover')
  })

  it('A02-R04 a session reported as expired keeps the record on discard even before any save failed', async () => {
    installDraftApi()
    const s = open()
    s.editorChanged(richJson('아직 저장 안 함'))
    s.markSessionExpired()
    s.getGuard().discard()
    await flushMicro()
    expect((await store.get(USER, POST_ID))?.content_hash).toBe(hashOfText('아직 저장 안 함'))
    expect(s.getSnapshot().dirty).toBe(false)
  })

  it('A02-R04 without a 401 discard still deletes the record', async () => {
    installDraftApi()
    const s = open()
    s.editorChanged(richJson('버릴 입력'))
    await vi.advanceTimersByTimeAsync(600)
    s.getGuard().discard()
    await flushMicro()
    expect(await store.get(USER, POST_ID)).toBeNull()
  })

  it('A02-R04 an unapplied Markdown source survives a recovered new post', async () => {
    installDraftApi()
    const session = new EditorSession({
      userId: USER,
      env: 'test',
      store,
      newPostKey: 'abc',
      initial: { title: '새 글', document: textDoc('본문'), markdown: '# 미적용 제목\n\n<div>x</div>' },
    })
    sessions.push(session)
    const st = session.getSnapshot()
    expect(st.editMode).toBe('MARKDOWN')
    expect(st.markdown).toContain('미적용 제목')
    expect(st.mdUnapplied).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect((await store.get(USER, 'new:abc'))?.markdown).toContain('미적용 제목')
  })

  describe('unapplied Markdown in a stale recovery record', () => {
    const MD = '# 미적용 제목\n\n<div>x</div>'
    const stale = () =>
      store.put({
        schema: 1, env: 'test', user_id: USER, post_key: POST_ID, tab_id: 'other-tab', base_revision: 2, base_content_hash: 'x', mode: 'MARKDOWN',
        document: textDoc('적용된 본문'), content_hash: hashOfText('적용된 본문'), markdown: MD, title: null, converter_version: '1', updated_at: '2026-12-12T01:00:00Z',
      })

    it('A02-R04 "내 본문으로 덮어쓰기" brings the Markdown source back instead of dropping it', async () => {
      installDraftApi()
      await stale()
      const s = open()
      await s.checkRecovery()
      expect(s.getSnapshot().conflict?.mine.markdown).toContain('미적용 제목')
      await s.overwriteWithMine()
      const st = s.getSnapshot()
      expect(st.editMode).toBe('MARKDOWN')
      expect(st.markdown).toBe(MD)
    })

    it('A02-R04 "새 글로 저장" saves the converted Markdown, not the older applied body', async () => {
      const d = installDraftApi()
      await stale()
      const s = open()
      await s.checkRecovery()
      const NEW_ID = '30000000-0000-4000-8000-0000000000bb'
      d.api.set('POST /posts', { body: postFixture({ id: NEW_ID, revision: 0, title: '' }) })
      d.api.set(`PUT /posts/${NEW_ID}/draft`, ({ body }) => {
        const b = body as { document: Document }
        return { body: { post_id: NEW_ID, revision: 1, content_hash: normalize(b.document).hash, saved_at: '2026-12-12T00:00:00Z', changed: true } }
      })
      await s.saveMineAsNewPost()
      const sent = JSON.stringify(d.api.last(`PUT /posts/${NEW_ID}/draft`)?.body)
      expect(sent).toContain('미적용 제목')
      expect(sent).not.toContain('적용된 본문')
    })
  })
})

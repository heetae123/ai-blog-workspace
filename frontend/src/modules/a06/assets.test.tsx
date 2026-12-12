import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { modules } from '../../app/registry/modules'
import { asset, fileAsset, ids, page, reference } from './fixtures'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

class FakeXhr {
  static all: FakeXhr[] = []
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeout: (() => void) | null = null
  onabort: (() => void) | null = null
  status = 0
  responseText = ''
  timeout = 0
  withCredentials = false
  method = ''
  url = ''
  headers: Record<string, string> = {}
  form: FormData | null = null
  open(m: string, u: string) {
    this.method = m
    this.url = u
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v
  }
  getResponseHeader() {
    return null
  }
  abort() {}
  send(form: FormData) {
    this.form = form
    FakeXhr.all.push(this)
  }
  progress(loaded: number, total: number) {
    act(() => this.upload.onprogress?.({ lengthComputable: true, loaded, total }))
  }
  respond(status: number, body: unknown) {
    this.status = status
    this.responseText = JSON.stringify(body)
    act(() => this.onload?.())
  }
}

const setupUpload = () => {
  FakeXhr.all = []
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return userEvent.setup({ applyAccept: false })
}

const pick = (user: ReturnType<typeof userEvent.setup>, file: File) => user.upload(screen.getByLabelText('올릴 파일 선택'), file)

describe('A06 asset library', () => {
  it('A06-R04 lists assets as cards with Korean labels, Drive state and usage; images carry alt text', async () => {
    installFakeApi(
      loggedInApi({
        'GET /assets': page([
          asset({ state: 'PENDING', usage_count: 2 }),
          fileAsset({ state: 'FAILED', title: '아주 긴 이름의 첨부 파일이라서 줄바꿈이 필요한 경우를 확인하는 이름'.repeat(2) }),
        ]),
      }),
    )
    renderApp({ path: '/assets' })
    await screen.findByRole('link', { name: '구조도' })
    expect(screen.getByRole('img', { name: '구조도' })).toHaveAttribute('src', expect.stringContaining('/assets/' + ids.a1 + '/download'))
    expect(screen.getByText('Drive 보관 전')).toBeInTheDocument()
    expect(screen.getByText('Drive 보관 실패')).toBeInTheDocument()
    expect(screen.getByText('글 2개 · 참고 자료 0개에서 사용')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(PENDING|FAILED|READY|IMAGE|REVIEW_REQUIRED)\b/)
  })

  it('A06-R04 shows an empty state and an error state with retry', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /assets': page([]) }))
    const { unmount } = renderApp({ path: '/assets' })
    await screen.findByText('아직 올린 자산이 없습니다.')
    unmount()
    api.set('GET /assets', { status: 503, body: errorBody('SERVICE_UNAVAILABLE', 'x') })
    renderApp({ path: '/assets' })
    await screen.findByRole('alert')
    api.set('GET /assets', page([asset()]))
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    await screen.findByRole('link', { name: '구조도' })
  })

  it('A06-R04 filters send kind, trashed, unused and q, with 더 보기 cursor paging', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /assets': ({ url }) => {
          if (url.includes('cursor=c2')) return page([fileAsset()])
          return page([asset()], 'c2')
        },
      }),
    )
    renderApp({ path: '/assets' })
    await screen.findByRole('link', { name: '구조도' })
    await user.click(screen.getByRole('button', { name: '더 보기' }))
    await screen.findByRole('link', { name: '강의 자료' })
    expect(screen.getByRole('link', { name: '구조도' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull()

    await user.selectOptions(screen.getByLabelText('종류'), 'IMAGE')
    await waitFor(() => expect(api.last('GET /assets')?.url).toContain('kind=IMAGE'))
    await user.selectOptions(screen.getByLabelText('보기'), 'trash')
    await waitFor(() => expect(api.last('GET /assets')?.url).toContain('trashed=true'))
    await user.click(screen.getByLabelText('어디에도 쓰지 않는 자산만'))
    await waitFor(() => expect(api.last('GET /assets')?.url).toContain('unused=true'))
    await user.type(screen.getByLabelText('이름 검색'), '구조')
    await user.click(screen.getByRole('button', { name: '검색' }))
    await waitFor(() => expect(api.last('GET /assets')?.url).toContain('q=%EA%B5%AC%EC%A1%B0'))
  })
})

describe('A06 upload', () => {
  it('A06-R04 rejects svg, oversize and unsupported files before any request', async () => {
    const user = setupUpload()
    const api = installFakeApi(loggedInApi({ 'GET /assets': page([]) }))
    renderApp({ path: '/assets' })
    await screen.findByText('아직 올린 자산이 없습니다.')
    await pick(user, new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }))
    await pick(user, new File(['x'], 'run.exe'))
    const big = new File(['x'], 'huge.pdf')
    Object.defineProperty(big, 'size', { value: 51 * 1024 * 1024 })
    await pick(user, big)
    const list = await screen.findByRole('list', { name: '올리기 상태' })
    expect(within(list).getByText(/SVG 파일은 보안상/)).toBeInTheDocument()
    expect(within(list).getByText(/올릴 수 없는 형식입니다/)).toBeInTheDocument()
    expect(within(list).getByText(/최대 50MB/)).toBeInTheDocument()
    expect(FakeXhr.all).toHaveLength(0)
    expect(api.count('POST /assets')).toBe(0)
  })

  it('A06-R03 uploads multipart with progress and shows the 202 processing result', async () => {
    const user = setupUpload()
    const api = installFakeApi(loggedInApi({ 'GET /assets': page([]) }))
    renderApp({ path: '/assets' })
    await screen.findByText('아직 올린 자산이 없습니다.')
    await pick(user, new File(['png-bytes'], 'photo.png', { type: 'image/png' }))
    await waitFor(() => expect(FakeXhr.all).toHaveLength(1))
    const xhr = FakeXhr.all[0]
    expect(xhr.method).toBe('POST')
    expect(xhr.url).toBe('/api/v1/assets')
    expect((xhr.form!.get('file') as File).name).toBe('photo.png')
    xhr.progress(50, 100)
    expect(await screen.findByText('올리는 중 50%')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'photo.png 올리는 중' })).toHaveAttribute('value', '50')
    api.set('GET /assets', page([asset({ id: ids.a3, title: 'photo', state: 'PENDING' })]))
    xhr.respond(202, asset({ id: ids.a3, title: 'photo', state: 'PENDING' }))
    await screen.findByText(/Google Drive 보관은 뒤에서 이어집니다/)
    expect(screen.getByRole('link', { name: '자세히 보기' })).toHaveAttribute('href', '/assets/' + ids.a3)
    await screen.findByRole('link', { name: 'photo' })
  })

  it('A06-R03 tells the user when identical bytes were already stored (200)', async () => {
    const user = setupUpload()
    installFakeApi(loggedInApi({ 'GET /assets': page([]) }))
    renderApp({ path: '/assets' })
    await screen.findByText('아직 올린 자산이 없습니다.')
    await pick(user, new File(['x'], 'again.png', { type: 'image/png' }))
    await waitFor(() => expect(FakeXhr.all).toHaveLength(1))
    FakeXhr.all[0].respond(200, asset())
    await screen.findByText(/이미 올려 둔 같은 파일/)
  })

  it.each([
    [413, 'A06_FILE_TOO_LARGE', { limit: 50 * 1024 * 1024 }, /최대 50MB/],
    [415, 'UNSUPPORTED_MEDIA_TYPE', undefined, /올릴 수 없는 형식/],
    [422, 'A06_FILE_TYPE_NOT_ALLOWED', { detected: 'text/html', extension: '.png' }, /확장자와 실제 내용이 다릅니다/],
    [422, 'A06_IMAGE_TOO_LARGE', { width: 12000, height: 100 }, /10,000px/],
    [422, 'A06_LIMIT_EXCEEDED', { limit: 10000 }, /보관 한도/],
  ])('A06-R04 maps server %i %s to Korean text', async (status, code, details, text) => {
    const user = setupUpload()
    installFakeApi(loggedInApi({ 'GET /assets': page([]) }))
    renderApp({ path: '/assets' })
    await screen.findByText('아직 올린 자산이 없습니다.')
    await pick(user, new File(['x'], 'p.png', { type: 'image/png' }))
    await waitFor(() => expect(FakeXhr.all).toHaveLength(1))
    FakeXhr.all[0].respond(status, errorBody(code, 'raw server text', details ? { details } : {}))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(text)
    expect(alert.textContent).not.toMatch(/A06_|raw server text/)
  })
})

describe('A06 asset detail', () => {
  const usagePosts = {
    asset_id: ids.a1,
    posts: [
      { post_id: ids.p1, title: '리액트 글', trashed: false, current: true, revision: 3 },
      { post_id: ids.p2, title: '옛 글', trashed: true, current: false, revision: 1 },
    ],
    references: [{ reference_id: ids.r1, title: '문서 자료' }],
    trashable: false,
  }
  const base = (over = {}) =>
    loggedInApi({
      [`GET /assets/${ids.a1}`]: { body: asset(over) },
      [`GET /assets/${ids.a1}/usage`]: { body: usagePosts },
    })

  it('A06-R04 previews images inline, offers attachment download, and shows non-images without a preview', async () => {
    installFakeApi({
      ...base(),
      [`GET /assets/${ids.a2}`]: { body: fileAsset() },
      [`GET /assets/${ids.a2}/usage`]: { body: { ...usagePosts, asset_id: ids.a2, posts: [], references: [], trashable: true } },
    })
    const { unmount } = renderApp({ path: `/assets/${ids.a1}` })
    const img = await screen.findByRole('img', { name: '구조도' })
    expect(img).toHaveAttribute('src', `/api/v1/assets/${ids.a1}/download?disposition=inline`)
    expect(screen.getByRole('link', { name: '내려받기' })).toHaveAttribute('href', `/api/v1/assets/${ids.a1}/download?disposition=attachment`)
    expect(screen.getByRole('link', { name: '새 탭에서 원본 보기' })).toHaveAttribute('rel', expect.stringContaining('noopener'))
    unmount()
    renderApp({ path: `/assets/${ids.a2}` })
    await screen.findByRole('heading', { name: '강의 자료' })
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText(/미리 볼 수 없습니다/)).toBeInTheDocument()
  })

  it('A06-R04 lists usage with links to posts and references', async () => {
    installFakeApi(base())
    renderApp({ path: `/assets/${ids.a1}` })
    const link = await screen.findByRole('link', { name: '리액트 글' })
    expect(link).toHaveAttribute('href', `/posts/${ids.p1}`)
    expect(screen.getByText('현재 쓰는 중')).toBeInTheDocument()
    expect(screen.getByText('이전 수정본에서만 사용')).toBeInTheDocument()
    expect(screen.getByText('휴지통 글')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '문서 자료' })).toHaveAttribute('href', `/references/${ids.r1}`)
  })

  it('A06-R04 renames through PATCH', async () => {
    const user = userEvent.setup()
    const api = installFakeApi({ ...base(), [`PATCH /assets/${ids.a1}`]: { body: asset({ title: '새 이름' }) } })
    renderApp({ path: `/assets/${ids.a1}` })
    const input = await screen.findByLabelText('이름')
    expect(screen.getByRole('button', { name: '이름 저장' })).toBeDisabled()
    await user.clear(input)
    await user.type(input, '새 이름')
    await user.click(screen.getByRole('button', { name: '이름 저장' }))
    await waitFor(() => expect(api.last(`PATCH /assets/${ids.a1}`)?.body).toEqual({ title: '새 이름' }))
    await screen.findByText('이름을 바꿨습니다.')
  })

  it('A06-R02 moves to trash after confirmation', async () => {
    const user = userEvent.setup()
    const api = installFakeApi({ ...base(), [`DELETE /assets/${ids.a1}`]: { status: 204 } })
    renderApp({ path: `/assets/${ids.a1}` })
    await user.click(await screen.findByRole('button', { name: '휴지통으로 이동' }))
    const dialog = screen.getByRole('dialog')
    expect(api.count(`DELETE /assets/${ids.a1}`)).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '휴지통으로 이동' }))
    await screen.findByText('휴지통으로 옮겼습니다.')
    expect(api.last(`DELETE /assets/${ids.a1}`)?.url).not.toContain('permanent')
  })

  it('A06-R02 explains a 409 in-use block when trashing', async () => {
    const user = userEvent.setup()
    installFakeApi({
      ...base(),
      [`DELETE /assets/${ids.a1}`]: { status: 409, body: errorBody('A06_ASSET_IN_USE', 'x', { details: { post_ids: [ids.p1], post_count: 1, reference_ids: [ids.r1] } }) },
    })
    renderApp({ path: `/assets/${ids.a1}` })
    await user.click(await screen.findByRole('button', { name: '휴지통으로 이동' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '휴지통으로 이동' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('현재 본문에서 쓰는 글 1개')
    expect(alert).toHaveTextContent('참고 자료 1개')
    expect(alert.textContent).not.toMatch(/A06_/)
  })

  it('A06-R02 restores a trashed asset', async () => {
    const user = userEvent.setup()
    const api = installFakeApi({ ...base({ trashed: true, trashed_at: '2026-12-11T00:00:00Z' }), [`POST /assets/${ids.a1}/restore`]: { body: asset() } })
    renderApp({ path: `/assets/${ids.a1}` })
    await screen.findByText(/휴지통에 있는 자산입니다/)
    await user.click(screen.getByRole('button', { name: '복원' }))
    await screen.findByText('자산을 복원했습니다.')
    expect(api.count(`POST /assets/${ids.a1}/restore`)).toBe(1)
  })

  it('A06-R02 permanent delete needs the typed confirmation word and warns about history-only use', async () => {
    const user = userEvent.setup()
    const api = installFakeApi({
      ...base({ trashed: true }),
      [`DELETE /assets/${ids.a1}`]: { status: 204 },
      'GET /assets': page([]),
    })
    renderApp({ path: `/assets/${ids.a1}` })
    await user.click(await screen.findByRole('button', { name: '영구 삭제' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/이전 수정본에서 이 자산을 쓴 글이 1개/)).toBeInTheDocument()
    const confirm = within(dialog).getByRole('button', { name: '영구 삭제하기' })
    expect(confirm).toBeDisabled()
    await user.type(within(dialog).getByLabelText(/를 입력하세요/), '영구')
    expect(confirm).toBeDisabled()
    await user.type(within(dialog).getByLabelText(/를 입력하세요/), ' 삭제')
    await user.click(confirm)
    await waitFor(() => expect(api.last(`DELETE /assets/${ids.a1}`)?.url).toContain('permanent=true'))
    await screen.findByText('아직 올린 자산이 없습니다.')
  })

  it('A06-R02 permanent delete 409 in use and upload-active are explained', async () => {
    const user = userEvent.setup()
    const api = installFakeApi({
      ...base({ trashed: true }),
      [`DELETE /assets/${ids.a1}`]: { status: 409, body: errorBody('A06_ASSET_IN_USE', 'x', { details: { post_ids: [ids.p1], post_count: 1, reference_ids: [] } }) },
    })
    renderApp({ path: `/assets/${ids.a1}` })
    const run = async () => {
      await user.click(await screen.findByRole('button', { name: '영구 삭제' }))
      const dialog = screen.getByRole('dialog')
      await user.type(within(dialog).getByLabelText(/를 입력하세요/), '영구 삭제')
      await user.click(within(dialog).getByRole('button', { name: '영구 삭제하기' }))
    }
    await run()
    await screen.findByText(/지금 쓰고 있어 삭제할 수 없습니다/)
    api.set(`DELETE /assets/${ids.a1}`, { status: 409, body: errorBody('A06_ASSET_IN_USE', 'x', { details: { reason: 'UPLOAD_ACTIVE' } }) })
    await run()
    await screen.findByText(/Google Drive로 옮기는 작업이 진행 중/)
  })

  it("A06-R04 another user's asset (404) shows a not-found state with an escape", async () => {
    installFakeApi(loggedInApi({}))
    renderApp({ path: `/assets/${ids.a3}` })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('자산을 찾을 수 없습니다')
    expect(screen.getByRole('link', { name: '자산 보관함으로' })).toHaveAttribute('href', '/assets')
  })
})

describe('A06 menu', () => {
  it('registers 자료 in the main group; /assets has no menu entry and is the 자료 section tab', async () => {
    const route = (id: string) => modules.flatMap((m) => m.routes).find((r) => r.id === id)
    expect(route('a06.references')?.menu).toMatchObject({ group: 'main', label: '자료', order: 40 })
    expect(route('a06.assets')?.menu).toBeUndefined()
    installFakeApi(loggedInApi({ 'GET /assets': page([]), 'GET /references': page([reference()]) }))
    renderApp({ path: '/assets' })
    await screen.findByText('아직 올린 자산이 없습니다.')
    const tabs = screen.getByRole('navigation', { name: '자료 구역' })
    expect(within(tabs).getByRole('link', { name: '이미지·파일' })).toHaveAttribute('aria-current', 'page')
    expect(within(tabs).getByRole('link', { name: '참고 자료' })).toHaveAttribute('href', '/references')
    expect(within(screen.getByRole('list', { name: '주 메뉴' })).getByRole('link', { name: '자료' })).toHaveAttribute('aria-current', 'true')
  })
})

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { asset, ids, page, reference } from './fixtures'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

describe('A06 references', () => {
  it('A06-R01 lists references with Korean type labels and safe external links', async () => {
    installFakeApi(
      loggedInApi({
        'GET /references': page([
          reference({ post_count: 2 }),
          reference({ id: ids.r2, type: 'DRIVE_FILE', title: '강의 노트', url: 'https://drive.google.com/open?id=abc', drive_file_id: 'abc', source: '' }),
          reference({ id: ids.r3, type: 'FILE', title: '첨부 자료', url: null, asset_id: ids.a1 }),
        ]),
      }),
    )
    renderApp({ path: '/references' })
    await screen.findByRole('link', { name: '리액트 공식 문서' })
    expect(screen.getByText('웹 주소', { selector: '.a06-type' })).toBeInTheDocument()
    expect(screen.getByText('Drive 파일', { selector: '.a06-type' })).toBeInTheDocument()
    expect(screen.getByText('보관함 파일', { selector: '.a06-type' })).toBeInTheDocument()
    const ext = screen.getByRole('link', { name: 'https://react.dev/learn' })
    expect(ext).toHaveAttribute('target', '_blank')
    expect(ext).toHaveAttribute('rel', 'noopener noreferrer nofollow')
    expect(screen.getByRole('link', { name: '보관함의 파일 열기' })).toHaveAttribute('href', `/assets/${ids.a1}`)
    expect(document.body.textContent).not.toMatch(/\b(URL|DRIVE_FILE|FILE)\b/)
  })

  it('A06-R02 searches by q and filters by type; empty state offers a way out', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /references': ({ url }) => (url.includes('q=') ? page([]) : page([reference()])) }))
    renderApp({ path: '/references' })
    await screen.findByRole('link', { name: '리액트 공식 문서' })
    await user.selectOptions(screen.getByLabelText('종류'), 'URL')
    await waitFor(() => expect(api.last('GET /references')?.url).toContain('type=URL'))
    await user.type(screen.getByLabelText('참고 자료 검색'), '없는말')
    await user.click(screen.getByRole('button', { name: '검색' }))
    await screen.findByText('조건에 맞는 참고 자료가 없습니다.')
    await user.click(screen.getByRole('button', { name: '조건 지우기' }))
    await screen.findByRole('link', { name: '리액트 공식 문서' })
  })

  it('A06-R01 validates the URL on the client and never sends an invalid one', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /references': page([]), 'GET /assets': page([]), 'POST /references': { status: 201, body: reference() } }))
    renderApp({ path: '/references' })
    await user.click((await screen.findAllByRole('button', { name: '참고 자료 추가' }))[0])
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('제목'), '나쁜 주소')
    await user.type(within(dialog).getByLabelText('링크 주소'), 'javascript:alert(1)')
    expect(within(dialog).getByText(/http:\/\/ 또는 https:\/\/로 시작하는 주소만/, { selector: '.field-error' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    expect(api.count('POST /references')).toBe(0)
    await user.clear(within(dialog).getByLabelText('링크 주소'))
    await user.type(within(dialog).getByLabelText('링크 주소'), 'https://u:p@example.com')
    expect(within(dialog).getByText(/아이디나 비밀번호/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    expect(api.count('POST /references')).toBe(0)
  })

  it('A06-R01 creates URL, Drive and FILE references with the right body', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /references': page([]),
        'GET /assets': page([asset()]),
        'POST /references': ({ body }) => ({ status: 201, body: reference({ title: (body as { title: string }).title }) }),
      }),
    )
    renderApp({ path: '/references' })
    await screen.findAllByRole('button', { name: '참고 자료 추가' })
    const open = async () => {
      await user.click(screen.getAllByRole('button', { name: '참고 자료 추가' })[0])
      return screen.getByRole('dialog')
    }
    let dialog = await open()
    await user.type(within(dialog).getByLabelText('제목'), '공식 문서')
    await user.type(within(dialog).getByLabelText('링크 주소'), 'https://React.dev/learn')
    await user.type(within(dialog).getByLabelText('출처'), 'react.dev')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await screen.findByText('‘공식 문서’ 참고 자료를 추가했습니다.')
    expect(api.last('POST /references')?.body).toEqual({ type: 'URL', title: '공식 문서', url: 'https://React.dev/learn', source: 'react.dev' })

    dialog = await open()
    await user.click(within(dialog).getByRole('radio', { name: 'Drive 파일' }))
    await user.type(within(dialog).getByLabelText('제목'), '노트')
    await user.type(within(dialog).getByLabelText('Drive 공유 링크 또는 파일 ID'), 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view')
    expect(within(dialog).getByText(/인식한 파일 ID: 1AbCdEfGhIjKlMnOpQrStUv/)).toBeInTheDocument()
    expect(within(dialog).getByText(/접근 가능 여부는 확인하지 않습니다/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await screen.findByText('‘노트’ 참고 자료를 추가했습니다.')
    expect(api.last('POST /references')?.body).toEqual({ type: 'DRIVE_FILE', title: '노트', drive_file_id: '1AbCdEfGhIjKlMnOpQrStUv' })

    dialog = await open()
    await user.click(within(dialog).getByRole('radio', { name: '보관함 파일' }))
    await within(dialog).findByRole('option', { name: '구조도' })
    await user.selectOptions(within(dialog).getByLabelText('올려 둔 파일'), ids.a1)
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await screen.findByText('‘구조도’ 참고 자료를 추가했습니다.')
    expect(api.last('POST /references')?.body).toEqual({ type: 'FILE', title: '구조도', asset_id: ids.a1 })
  })

  it('A06-R02 duplicate (409) points to the existing reference; server url error is shown', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /references': page([]),
        'POST /references': { status: 409, body: errorBody('A06_REFERENCE_DUPLICATE', 'x', { details: { existing_id: ids.r2 } }) },
      }),
    )
    renderApp({ path: '/references' })
    await user.click((await screen.findAllByRole('button', { name: '참고 자료 추가' }))[0])
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('제목'), '중복')
    await user.type(within(dialog).getByLabelText('링크 주소'), 'https://example.com')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    const link = await within(dialog).findByRole('link', { name: '기존 자료 열기' })
    expect(link).toHaveAttribute('href', `/references/${ids.r2}`)
    api.set('POST /references', { status: 422, body: errorBody('VALIDATION_FAILED', 'x', { details: { fields: { url: ['서버가 거부한 주소입니다.'] } } }) })
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await within(dialog).findByText('서버가 거부한 주소입니다.')
  })

  it('A06-R01 edits title and url with PATCH (type and target cannot change)', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /references': page([reference()]), [`PATCH /references/${ids.r1}`]: { body: reference({ title: '바뀐 제목' }) } }))
    renderApp({ path: '/references' })
    await user.click(await screen.findByRole('button', { name: '수정 리액트 공식 문서' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByRole('radio')).toBeNull()
    await user.clear(within(dialog).getByLabelText('제목'))
    await user.type(within(dialog).getByLabelText('제목'), '바뀐 제목')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await screen.findByText('‘바뀐 제목’ 참고 자료를 수정했습니다.')
    expect(api.last(`PATCH /references/${ids.r1}`)?.body).toMatchObject({ title: '바뀐 제목', url: 'https://react.dev/learn' })
  })

  it('A06-R02 delete works and a 409 in-use explains how to unlink first', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /references': page([reference({ post_count: 2 })]),
        [`DELETE /references/${ids.r1}`]: { status: 409, body: errorBody('A06_REFERENCE_IN_USE', 'x', { details: { post_count: 2 } }) },
      }),
    )
    renderApp({ path: '/references' })
    await user.click(await screen.findByRole('button', { name: '삭제 리액트 공식 문서' }))
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await within(dialog).findByText(/글 2개에 연결되어 있어 삭제할 수 없습니다/)
    api.set(`DELETE /references/${ids.r1}`, { status: 204 })
    api.set('GET /references', page([]))
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    await screen.findByText('‘리액트 공식 문서’ 참고 자료를 삭제했습니다.')
  })

  it("A06-R01 detail shows the target, the Drive caveat and 404 for another user's reference", async () => {
    installFakeApi(
      loggedInApi({
        [`GET /references/${ids.r2}`]: { body: reference({ id: ids.r2, type: 'DRIVE_FILE', title: '강의 노트', url: 'https://drive.google.com/open?id=abc', drive_file_id: 'abc' }) },
      }),
    )
    const { unmount } = renderApp({ path: `/references/${ids.r2}` })
    await screen.findByRole('heading', { name: '강의 노트' })
    expect(screen.getByText(/원본이 지워지면 열리지 않습니다/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'https://drive.google.com/open?id=abc' })).toHaveAttribute('rel', 'noopener noreferrer nofollow')
    unmount()
    renderApp({ path: `/references/${ids.r3}` })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('참고 자료를 찾을 수 없습니다')
    expect(screen.getByRole('link', { name: '참고 자료 목록으로' })).toBeInTheDocument()
  })
})

describe('A06 post-reference links', () => {
  const postHandlers = (linked = [reference()], library = [reference(), reference({ id: ids.r2, title: '두 번째 자료' })]) => ({
    [`GET /posts/${ids.p1}`]: { body: { id: ids.p1, title: '내 글', trashed: false } },
    [`GET /posts/${ids.p1}/references`]: { body: { items: linked, next_cursor: null } },
    'GET /references': page(library),
  })

  it('A06-R02 shows linked references and offers only unlinked library items', async () => {
    installFakeApi(loggedInApi(postHandlers()))
    renderApp({ path: `/posts/${ids.p1}/references` })
    await screen.findByRole('heading', { name: '참고 자료 연결' })
    const linked = await screen.findByRole('list', { name: '연결된 자료 목록' })
    expect(within(linked).getByText('리액트 공식 문서')).toBeInTheDocument()
    const lib = await screen.findByRole('list', { name: '보관함 자료 목록' })
    expect(within(lib).queryByText('리액트 공식 문서')).toBeNull()
    expect(within(lib).getByText('두 번째 자료')).toBeInTheDocument()
  })

  it('A06-R02 adds a library reference (POST reference_id) and refreshes', async () => {
    const user = userEvent.setup()
    let linked = [reference()]
    const api = installFakeApi(
      loggedInApi({
        ...postHandlers(),
        [`GET /posts/${ids.p1}/references`]: () => ({ body: { items: linked, next_cursor: null } }),
        [`POST /posts/${ids.p1}/references`]: () => {
          linked = [reference({ id: ids.r2, title: '두 번째 자료' }), ...linked]
          return { status: 204 }
        },
      }),
    )
    renderApp({ path: `/posts/${ids.p1}/references` })
    await user.click(await screen.findByRole('button', { name: '연결 두 번째 자료' }))
    await screen.findByText('‘두 번째 자료’을(를) 글에 연결했습니다.')
    expect(api.last(`POST /posts/${ids.p1}/references`)?.body).toEqual({ reference_id: ids.r2 })
    const list = await screen.findByRole('list', { name: '연결된 자료 목록' })
    await waitFor(() => expect(within(list).getByText('두 번째 자료')).toBeInTheDocument())
  })

  it('A06-R02 removes a link (DELETE) and keeps the reference in the library', async () => {
    const user = userEvent.setup()
    let linked = [reference()]
    const api = installFakeApi(
      loggedInApi({
        ...postHandlers(),
        [`GET /posts/${ids.p1}/references`]: () => ({ body: { items: linked, next_cursor: null } }),
        [`DELETE /posts/${ids.p1}/references/${ids.r1}`]: () => {
          linked = []
          return { status: 204 }
        },
      }),
    )
    renderApp({ path: `/posts/${ids.p1}/references` })
    await user.click(await screen.findByRole('button', { name: '연결 해제 리액트 공식 문서' }))
    await screen.findByText(/연결을 해제했습니다/)
    expect(api.count(`DELETE /posts/${ids.p1}/references/${ids.r1}`)).toBe(1)
    await screen.findByText('아직 연결된 자료가 없습니다.')
    await waitFor(() => expect(within(screen.getByRole('list', { name: '보관함 자료 목록' })).getByText('리액트 공식 문서')).toBeInTheDocument())
  })

  it('A06-R02 maps trashed-post and limit errors to Korean text', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        ...postHandlers(),
        [`POST /posts/${ids.p1}/references`]: { status: 409, body: errorBody('A03_POST_TRASHED', 'x') },
      }),
    )
    renderApp({ path: `/posts/${ids.p1}/references` })
    await user.click(await screen.findByRole('button', { name: '연결 두 번째 자료' }))
    await screen.findByText(/휴지통에 있는 글에는 자료를 연결할 수 없습니다/)
    api.set(`POST /posts/${ids.p1}/references`, { status: 422, body: errorBody('A06_LIMIT_EXCEEDED', 'x', { details: { limit: 200 } }) })
    await user.click(screen.getByRole('button', { name: '연결 두 번째 자료' }))
    await screen.findByText(/보관 한도를 넘었습니다/)
  })

  it("A06-R02 another user's post (404) shows not-found with an escape and no library", async () => {
    const api = installFakeApi(loggedInApi({ 'GET /references': page([reference()]) }))
    renderApp({ path: `/posts/${ids.p2}/references` })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('글을 찾을 수 없습니다')
    expect(screen.getByRole('link', { name: '게시글 목록으로' })).toBeInTheDocument()
    expect(api.count('GET /references')).toBe(0)
  })
})

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorBody, installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import { category, ids, page, post, tag } from './fixtures'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const tree = () => [
  category({ id: ids.c1, name: '개발', post_count: 2 }),
  category({ id: ids.c2, name: '프론트엔드', parent_id: ids.c1, post_count: 5 }),
]

describe('A03 categories', () => {
  it('A03-R01 shows a two-level tree with counts and blocks deleting a category that has children', async () => {
    installFakeApi(loggedInApi({ 'GET /categories': page(tree()) }))
    renderApp({ path: '/categories' })
    await screen.findByText('프론트엔드')
    const subtree = screen.getByRole('list', { name: '개발의 소분류' })
    expect(within(subtree).getByText('프론트엔드')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '삭제 개발' })).toBeDisabled()
    expect(screen.getByText(/하위 분류가 있어 삭제할 수 없습니다/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '삭제 프론트엔드' })).toBeEnabled()
    // the parent select only offers top-level categories (depth limit 2)
    const parent = screen.getByLabelText('상위 분류')
    expect(within(parent).queryByRole('option', { name: /프론트엔드/ })).not.toBeInTheDocument()
    expect(within(parent).getByRole('option', { name: '개발 아래의 소분류' })).toBeInTheDocument()
  })

  it('A03-R01 post count is a link to the filtered post list; h1 is the menu label', async () => {
    installFakeApi(loggedInApi({ 'GET /categories': page(tree()) }))
    renderApp({ path: '/categories' })
    await screen.findByText('프론트엔드')
    expect(screen.getByRole('heading', { level: 1, name: '분류' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '프론트엔드 분류의 글 5개 보기' })).toHaveAttribute('href', `/posts?category=${ids.c2}`)
  })

  it('A03-R01 delete warning says posts become uncategorized and revisions rise; then DELETE', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(loggedInApi({ 'GET /categories': page(tree()), [`DELETE /categories/${ids.c2}`]: { status: 204 } }))
    renderApp({ path: '/categories' })
    await user.click(await screen.findByRole('button', { name: '삭제 프론트엔드' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/글 5개는 ‘분류 없음’으로 바뀌고, 각 글에 수정 기록이 하나씩 남습니다/)).toBeInTheDocument()
    expect(within(dialog).getByText(/글은 삭제되지 않습니다/)).toBeInTheDocument()
    expect(api.count(`DELETE /categories/${ids.c2}`)).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '분류 삭제' }))
    await screen.findByText('‘프론트엔드’ 분류를 삭제했습니다.')
    expect(api.count(`DELETE /categories/${ids.c2}`)).toBe(1)
  })

  it('A03-R01 creating under a sub-category is refused by the server with a Korean depth message', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /categories': page(tree()),
        'POST /categories': { status: 422, body: errorBody('A03_CATEGORY_DEPTH', 'depth') },
      }),
    )
    renderApp({ path: '/categories' })
    await user.type(await screen.findByLabelText('이름'), '새 분류')
    await user.click(screen.getByRole('button', { name: '분류 만들기' }))
    expect(await screen.findByText('분류는 대분류와 소분류, 두 단계까지만 만들 수 있습니다.')).toBeInTheDocument()
  })

  it('A03-R01 same-name conflict and rename both show Korean results', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /categories': page(tree()),
        'POST /categories': { status: 409, body: errorBody('A03_NAME_CONFLICT', 'x', { details: { existing_id: ids.c1 } }) },
        [`PATCH /categories/${ids.c1}`]: { body: category({ id: ids.c1, name: '백엔드' }) },
      }),
    )
    renderApp({ path: '/categories' })
    await user.type(await screen.findByLabelText('이름'), '개발')
    await user.click(screen.getByRole('button', { name: '분류 만들기' }))
    expect(await screen.findByText('같은 이름이 이미 있습니다.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '이름·위치 변경 개발' }))
    const dialog = screen.getByRole('dialog')
    const input = within(dialog).getByLabelText('이름')
    await user.clear(input)
    await user.type(input, '백엔드')
    await user.click(within(dialog).getByRole('button', { name: '저장' }))
    await screen.findByText('분류를 수정했습니다.')
    expect(api.last(`PATCH /categories/${ids.c1}`)?.body).toEqual({ name: '백엔드' })
  })

  it('A03-R01 empty and error states have an escape', async () => {
    const api = installFakeApi(loggedInApi({ 'GET /categories': page([]) }))
    const { unmount } = renderApp({ path: '/categories' })
    await screen.findByText('아직 분류가 없습니다.')
    unmount()
    api.set('GET /categories', { status: 500, body: errorBody('INTERNAL_ERROR', 'x') })
    renderApp({ path: '/categories' })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(within(alert).getByRole('link', { name: '게시글 목록으로' })).toBeInTheDocument()
  })
})

describe('A03 tags', () => {
  it('A03-R01 lists tags with post counts', async () => {
    installFakeApi(loggedInApi({ 'GET /tags': page([tag({ id: ids.t1, name: 'react', post_count: 3 }), tag({ id: ids.t2, name: '테스트', post_count: 0 })]) }))
    renderApp({ path: '/tags' })
    await screen.findByText('react')
    expect(screen.getByRole('heading', { level: 1, name: '태그' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'react 태그의 글 3개 보기' })).toHaveTextContent('글 3개')
    expect(screen.getByRole('link', { name: 'react 태그의 글 3개 보기' })).toHaveAttribute('href', `/posts?tag=${ids.t1}`)
    expect(screen.getByText('글 0개')).toBeInTheDocument()
  })

  it('A03-R01 normalization is previewed before saving and the stored name is reported', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'GET /tags': page([]),
        'POST /tags': ({ body }) => ({ status: 201, body: tag({ id: ids.t2, name: (body as { name: string }).name.replace(/^#/, '').replace(/\s+/g, ' ').trim() }) }),
      }),
    )
    renderApp({ path: '/tags' })
    await user.type(await screen.findByLabelText('태그 이름'), '#react   native')
    expect(screen.getByTestId('tag-preview')).toHaveTextContent('저장될 이름: react native')
    await user.click(screen.getByRole('button', { name: '태그 만들기' }))
    await screen.findByText(/‘react native’ 태그를 만들었습니다. 입력한 ‘#react native’이\(가\) 규칙에 맞게 정리되어 저장되었습니다./)
    expect(api.last('POST /tags')?.body).toEqual({ name: '#react   native' })
  })

  it('A03-R01 duplicate tag name tells the user to use the existing tag (existing_id)', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'GET /tags': page([tag({ id: ids.t1, name: 'react' })]),
        'POST /tags': { status: 409, body: errorBody('A03_NAME_CONFLICT', 'x', { details: { existing_id: ids.t1 } }) },
      }),
    )
    renderApp({ path: '/tags' })
    await user.type(await screen.findByLabelText('태그 이름'), 'React')
    await user.click(screen.getByRole('button', { name: '태그 만들기' }))
    expect(await screen.findByText('이미 같은 태그가 있습니다. ‘react’ 태그를 그대로 사용하세요.')).toBeInTheDocument()
  })

  it('A03-R01 comma is refused before sending; delete warns about posts that lose the tag', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({ 'GET /tags': page([tag({ id: ids.t1, name: 'react', post_count: 4 })]), [`DELETE /tags/${ids.t1}`]: { status: 204 } }),
    )
    renderApp({ path: '/tags' })
    await user.type(await screen.findByLabelText('태그 이름'), 'a,b')
    expect(screen.getByRole('button', { name: '태그 만들기' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '삭제 react' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/글 4개에서 태그가 빠지고, 각 글에 수정 기록이 하나씩 남습니다/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '태그 삭제' }))
    await waitFor(() => expect(api.count(`DELETE /tags/${ids.t1}`)).toBe(1))
  })
})

describe('A03 markdown import', () => {
  const md = (name = 'note.md', body = '# 제목\n본문') => new File([body], name, { type: 'text/markdown' })

  it('A03-R06 rejects files over 1MB and non-markdown files before any request', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const api = installFakeApi(loggedInApi())
    renderApp({ path: '/posts/import' })
    const input = await screen.findByLabelText('Markdown 파일')
    await user.upload(input, new File([new Uint8Array(1024 * 1024 + 1)], 'big.md'))
    expect(await screen.findByText('파일이 너무 큽니다. 1MB 이하의 Markdown 파일만 가져올 수 있습니다.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '가져오기' })).toBeDisabled()
    await user.upload(input, new File(['x'], 'a.txt'))
    expect(await screen.findByText('.md 또는 .markdown 파일만 가져올 수 있습니다.')).toBeInTheDocument()
    expect(api.count('POST /imports/markdown')).toBe(0)
  })

  it('A03-R06 clean import creates the post and links to it', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(
      loggedInApi({
        'POST /imports/markdown': { status: 201, body: { post: post({ id: ids.p2, title: '가져온 글', revision: 1 }), source_hash: 'abc', converter_version: '1.0.0+schema.1', warnings: [] } },
      }),
    )
    renderApp({ path: '/posts/import' })
    await user.upload(await screen.findByLabelText('Markdown 파일'), md())
    await user.click(screen.getByRole('button', { name: '가져오기' }))
    await screen.findByText('‘가져온 글’ 글을 가져왔습니다.')
    expect(screen.getByRole('link', { name: '가져온 글 보기' })).toHaveAttribute('href', `/posts/${ids.p2}`)
    const sent = api.last('POST /imports/markdown')?.body as Record<string, unknown>
    expect(sent.filename).toBe('note.md')
    expect(sent.markdown).toBe('# 제목\n본문')
    expect(sent.approved_source_hash).toBeUndefined()
  })

  it('A03-R06 warnings require approval: Korean list, then resend with approved_source_hash and a new key', async () => {
    const user = userEvent.setup()
    let calls = 0
    const warnings = [
      { code: 'A04_FRONT_MATTER_PRESERVED', path: 'L1', message: 'front matter는 본문에 그대로 보존됩니다.', severity: 'WARNING' },
      { code: 'A04_EXTERNAL_IMAGE', path: 'L12:C3', message: '외부 이미지는 내려받지 않고 링크로 둡니다.', severity: 'WARNING' },
    ]
    const api = installFakeApi(
      loggedInApi({
        'POST /imports/markdown': ({ body }) => {
          calls += 1
          if (!(body as { approved_source_hash?: string }).approved_source_hash) {
            return { status: 409, body: errorBody('A03_IMPORT_APPROVAL_REQUIRED', 'x', { details: { source_hash: 'hash-1', warnings } }) }
          }
          return { status: 201, body: { post: post({ id: ids.p2, title: '승인 후 글', revision: 1 }), source_hash: 'hash-1', converter_version: 'v', warnings } }
        },
      }),
    )
    renderApp({ path: '/posts/import' })
    await user.upload(await screen.findByLabelText('Markdown 파일'), md())
    await user.click(screen.getByRole('button', { name: '가져오기' }))
    const region = await screen.findByRole('region', { name: '변환하면서 달라지는 내용이 있습니다' })
    expect(within(region).getByText(/front matter는 본문에 그대로 보존됩니다./)).toBeInTheDocument()
    expect(within(region).getByText(/12번째 줄 3번째 칸/)).toBeInTheDocument()
    expect(within(region).getAllByText('주의')).toHaveLength(2)
    expect(document.body.textContent).not.toMatch(/A04_|WARNING/)
    await user.click(within(region).getByRole('button', { name: '경고를 확인했고 가져오기' }))
    await screen.findByText('‘승인 후 글’ 글을 가져왔습니다.')
    expect(calls).toBe(2)
    const [first, second] = api.calls.filter((c) => c.method === 'POST' && c.path === '/imports/markdown').map((c) => c.body as { idempotency_key: string; approved_source_hash?: string })
    expect(second.approved_source_hash).toBe('hash-1')
    expect(second.idempotency_key).not.toBe(first.idempotency_key)
  })

  it('A03-R06 blocking warnings refuse the import and list the reasons', async () => {
    const user = userEvent.setup()
    installFakeApi(
      loggedInApi({
        'POST /imports/markdown': {
          status: 422,
          body: errorBody('A03_IMPORT_BLOCKED', 'x', { details: { warnings: [{ code: 'X', path: 'L3', message: '지원하지 않는 구조입니다.', severity: 'BLOCKING' }] } }),
        },
      }),
    )
    renderApp({ path: '/posts/import' })
    await user.upload(await screen.findByLabelText('Markdown 파일'), md())
    await user.click(screen.getByRole('button', { name: '가져오기' }))
    expect(await screen.findByText('이 파일은 변환할 수 없는 내용이 있어 가져올 수 없습니다.')).toBeInTheDocument()
    expect(screen.getByText(/지원하지 않는 구조입니다./)).toBeInTheDocument()
    expect(screen.getByText('가져올 수 없음')).toBeInTheDocument()
  })

  it('A03-R06 server-side size rejection (413) gets the Korean size message', async () => {
    const user = userEvent.setup()
    installFakeApi(loggedInApi({ 'POST /imports/markdown': { status: 413, body: errorBody('A04_INPUT_TOO_LARGE', 'x') } }))
    renderApp({ path: '/posts/import' })
    await user.upload(await screen.findByLabelText('Markdown 파일'), md())
    await user.click(screen.getByRole('button', { name: '가져오기' }))
    expect(await screen.findByText('파일이 너무 큽니다. 1MB 이하의 Markdown 파일만 가져올 수 있습니다.')).toBeInTheDocument()
  })
})

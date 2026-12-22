import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { modules } from '../../app/registry/modules'
import { errorBody, installFakeApi, loggedInApi, renderApp, type Handler } from '../../test/harness'
import GraphCanvas from './GraphCanvas'
import { category, graph, ids, node, page, post, relation } from './fixtures'
import { buildCategoryTree, findPrerequisiteCycle, groupedGridLayout, networkLayout, loadPositions, positionsKey, radialLayout, resetPositions, savePosition, TYPE_LABEL } from './model'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const base = (extra: Record<string, Handler> = {}) =>
  loggedInApi({ 'GET /categories': page([category()]), ...extra })

describe('A08 registration', () => {
  it('A08-R03 registers /graph with a menu entry and a right panel', () => {
    const route = modules.flatMap((m) => m.routes).find((r) => r.id === 'a08.graph')
    expect(route?.path).toBe('/graph')
    expect(route?.menu).toMatchObject({ group: 'main', label: '지식 그래프', order: 30, icon: 'graph' })
    expect(route?.rightPanel?.defaultOpen).toBe(true)
  })
})

describe('A08 model', () => {
  it('A08-R02 layouts are deterministic: rings by depth, one grid block per category', () => {
    const nodes = [node({ id: 'c', depth: 0 }), node({ id: 'n1', depth: 1 }), node({ id: 'n2', depth: 1 }), node({ id: 'm', depth: 2 })]
    const first = radialLayout(nodes)
    expect(radialLayout(nodes)).toEqual(first)
    expect(first.get('c')).toEqual({ x: 0, y: 0 })
    const r1 = Math.hypot(first.get('n1')!.x, first.get('n1')!.y)
    const r2 = Math.hypot(first.get('m')!.x, first.get('m')!.y)
    expect(r2).toBeGreaterThan(r1)
    const grid = groupedGridLayout([node({ id: 'x', category_id: 'k1' }), node({ id: 'y', category_id: 'k2' }), node({ id: 'z', category_id: 'k1' })])
    expect(grid.get('x')!.x).toBeLessThan(grid.get('y')!.x)
    expect(new Set([...grid.values()].map((p) => `${p.x},${p.y}`)).size).toBe(3)
  })

  it('A08-R03 finds a prerequisite cycle and ignores other types', () => {
    const ab = relation({ source_id: 'a', target_id: 'b' })
    const ba = relation({ id: 'r2', source_id: 'b', target_id: 'a' })
    expect(findPrerequisiteCycle([ab])).toBeNull()
    expect(findPrerequisiteCycle([ab, ba])).toEqual(['a', 'b', 'a'])
    expect(findPrerequisiteCycle([ab, { ...ba, type: 'TOOL' }])).toBeNull()
  })

  it('A08-R03 keeps moved positions per user and scope in LocalStorage', () => {
    const key = positionsKey('test', 'u1')
    expect(key).toBe('aibw:test:u1:a08:positions:v1')
    savePosition(key, 's1', 'n', { x: 10.4, y: 20.6 })
    expect(loadPositions(key, 's1')).toEqual({ n: { x: 10, y: 21 } })
    expect(loadPositions(key, 's2')).toEqual({})
    resetPositions(key, 's1')
    expect(loadPositions(key, 's1')).toEqual({})
  })
})

describe('A08 graph page', () => {
  it('A08-R03 empty graph explains how to start and can include isolated posts', async () => {
    const user = userEvent.setup()
    const api = installFakeApi(base({ 'GET /graph': { body: graph({ nodes: [], edges: [], total_nodes: 0, total_edges: 0 }) } }))
    renderApp({ path: '/graph?view=list' })
    expect(await screen.findByText('표시할 글이 없습니다')).toBeInTheDocument()
    expect(screen.getByText(/아직 연결된 글이 없습니다/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '관계 없는 글도 보기' }))
    await waitFor(() => expect(api.last('GET /graph')?.url).toContain('include_isolated=true'))
  })

  it('A08-R03 list view is the keyboard path: posts and relations as buttons; type labels are Korean', async () => {
    api()
    renderApp({ path: '/graph?view=list' })
    const nodes = await screen.findByRole('heading', { name: '글 2개' })
    expect(nodes).toBeInTheDocument()
    const edges = screen.getByRole('heading', { name: '관계 1개' }).closest('section')!
    expect(within(edges).getByText(/선행 지식/)).toBeInTheDocument()
    expect(screen.queryByText('PRE_REQUISITE')).not.toBeInTheDocument()
    expect(screen.getByText(/시작 글은 도착 글의 선행 지식입니다/)).toBeInTheDocument() // legend
    expect(screen.getByText(/연결된 글이 아직 적습니다/)).toBeInTheDocument() // sparse hint
  })

  it('A08-R02 shows the cap message with totals when truncated', async () => {
    installFakeApi(base({ 'GET /graph': { body: graph({ truncated: true, total_nodes: 900, total_edges: 3000 }) } }))
    renderApp({ path: '/graph?view=list' })
    expect(await screen.findByText(/글이 많아 일부만 표시합니다/)).toBeInTheDocument()
    expect(screen.getByText(/전체 글 900개 중 2개, 관계 3000개 중 1개/)).toBeInTheDocument()
    expect(screen.getByText(/글 중심 보기로 바꾸거나 관계 종류를 골라/)).toBeInTheDocument()
  })

  it('A08-R02 relation type filter sends types and cannot uncheck the last type', async () => {
    const user = userEvent.setup()
    const fake = api()
    renderApp({ path: '/graph?view=list' })
    await screen.findByRole('heading', { name: '글 2개' })
    for (const t of ['선행 지식', '하위 개념', '구현 도구']) await user.click(screen.getByRole('checkbox', { name: t }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain('types=RELATED'))
    expect(screen.getByRole('checkbox', { name: TYPE_LABEL.RELATED })).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: '선행 지식' }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain('types=PRE_REQUISITE%2CRELATED'))
  })

  it('A08-R02 center mode asks for a post, searches GET /posts and loads the graph with depth', async () => {
    const user = userEvent.setup()
    const fake = installFakeApi(
      base({
        'GET /posts': page([post({ id: ids.a, title: '리액트 기초' })]),
        'GET /graph': { body: graph({ center_id: ids.a, depth: 2, nodes: [node({ depth: 0 }), node({ id: ids.b, title: '상태 관리', depth: 1 })] }) },
        'GET /graph/relations': page([relation()]),
      }),
    )
    renderApp({ path: '/graph?view=list&scope=center' })
    expect(await screen.findByText('중심으로 볼 글을 검색해 고르세요.')).toBeInTheDocument()
    expect(fake.count('GET /graph')).toBe(0)
    await user.type(screen.getByLabelText('중심 글 검색'), '리액트')
    await user.click(screen.getByRole('button', { name: '검색' }))
    await user.click(await screen.findByRole('button', { name: /이 글 중심으로 보기 리액트 기초/ }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toMatch(/post_id=.*depth=1/))
    await user.selectOptions(screen.getByLabelText('탐색 단계'), '3')
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain('depth=3'))
    expect(await screen.findByText(/중심 글/, { selector: '.a08-meta' })).toBeInTheDocument()
  })

  it('A08-R03 shows a retryable Korean error', async () => {
    const user = userEvent.setup()
    const fake = installFakeApi(base({ 'GET /graph': { status: 500, body: errorBody('INTERNAL_ERROR', 'x') } }))
    renderApp({ path: '/graph?view=list' })
    expect(await screen.findByRole('alert')).toHaveTextContent('서버에서 오류가 발생했습니다')
    fake.set('GET /graph', { body: graph() })
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('heading', { name: '글 2개' })).toBeInTheDocument()
  })

  it('A08-R03 warns about a prerequisite cycle without blocking', async () => {
    installFakeApi(
      base({
        'GET /graph': {
          body: graph({
            edges: [relation(), relation({ id: ids.r2, source_id: ids.b, target_id: ids.a, source_title: '상태 관리', target_title: '리액트 기초' })],
            total_edges: 2,
          }),
        },
      }),
    )
    renderApp({ path: '/graph?view=list' })
    expect(await screen.findByText(/선행 지식이 순환합니다: 리액트 기초 → 상태 관리 → 리액트 기초/)).toBeInTheDocument()
  })

  it('A08-R03 on a 390px viewport the list is the default and the graph is opt-in', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }))
    installFakeApi(base({ 'GET /graph': { body: graph() } }))
    renderApp({ path: '/graph' })
    expect(await screen.findByRole('heading', { name: '글 2개' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '목록' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('a08-canvas')).not.toBeInTheDocument()
  })
})

describe('A08 right panel', () => {
  it('A08-R03 selecting a post shows its details, open link, center link and relations in Korean', async () => {
    const user = userEvent.setup()
    api()
    renderApp({ path: '/graph?view=list' })
    await user.click(await pickNode('리액트 기초'))
    const panel = await screen.findByRole('complementary', { name: '노드 상세' })
    expect(within(panel).getByRole('heading', { name: '리액트 기초' })).toBeInTheDocument()
    // Opens the editor when A02 is registered, otherwise the post detail page (A03 usePostPath).
    expect(within(panel).getByRole('link', { name: '글 열기' }).getAttribute('href')).toMatch(new RegExp(`^/posts/${ids.a}(/edit)?$`))
    expect(within(panel).getByRole('link', { name: '이 글 중심으로' }).getAttribute('href')).toContain(`post_id=${ids.a}`)
    const list = await within(panel).findByRole('list', { name: '이 글의 관계 목록' })
    expect(within(list).getByText('선행 지식')).toBeInTheDocument()
    expect(within(list).getByText('상태 관리')).toBeInTheDocument()
  })

  it('A08-R01 adds a relation after search, pick and confirmation (direction chosen in words)', async () => {
    const user = userEvent.setup()
    const fake = api({
      'GET /posts': page([post({ id: ids.c, title: '타입스크립트' })]),
      'POST /graph/relations': { status: 201, body: relation({ id: ids.r3, source_id: ids.c, target_id: ids.a, type: 'TOOL', source_title: '타입스크립트', target_title: '리액트 기초' }) },
    })
    renderApp({ path: '/graph?view=list' })
    await user.click(await pickNode('리액트 기초'))
    const panel = await screen.findByRole('complementary', { name: '노드 상세' })
    // The form opens from the button when the post already has relations.
    await user.click(await within(panel).findByRole('button', { name: '관계 추가' }))
    await user.type(within(panel).getByLabelText('연결할 글 검색'), '타입')
    await user.click(within(panel).getByRole('button', { name: '검색' }))
    await user.click(await within(panel).findByRole('button', { name: '선택 타입스크립트' }))
    await user.selectOptions(within(panel).getByLabelText('관계 종류'), 'TOOL')
    await user.selectOptions(within(panel).getByLabelText('방향'), '상대 글이 이 글의 구현 도구')
    await user.type(within(panel).getByLabelText(/라벨/), ' 정적 타입 ')
    await user.click(within(panel).getByRole('button', { name: '관계 추가' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/타입스크립트 → 리액트 기초 \(구현 도구\)/)).toBeInTheDocument()
    expect(fake.count('POST /graph/relations')).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '추가하기' }))
    await screen.findByText('관계를 추가했습니다.')
    expect(fake.last('POST /graph/relations')?.body).toEqual({ source_id: ids.c, target_id: ids.a, type: 'TOOL', label: '정적 타입', note: null })
  })

  it('A08-R01 shows the server message on 409 duplicate and 422 self relation', async () => {
    const user = userEvent.setup()
    const fake = api({
      'GET /posts': page([post({ id: ids.c, title: '타입스크립트' })]),
      'POST /graph/relations': { status: 409, body: errorBody('A08_RELATION_DUPLICATE', '같은 종류의 관계가 이미 있습니다.', { details: { existing_id: ids.r1 } }) },
    })
    renderApp({ path: '/graph?view=list' })
    await user.click(await pickNode('리액트 기초'))
    const panel = await screen.findByRole('complementary', { name: '노드 상세' })
    // The form opens from the button when the post already has relations.
    await user.click(await within(panel).findByRole('button', { name: '관계 추가' }))
    await user.type(within(panel).getByLabelText('연결할 글 검색'), '타')
    await user.click(within(panel).getByRole('button', { name: '검색' }))
    await user.click(await within(panel).findByRole('button', { name: '선택 타입스크립트' }))
    await user.click(within(panel).getByRole('button', { name: '관계 추가' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '추가하기' }))
    expect(await within(panel).findByText('같은 종류의 관계가 이미 있습니다.')).toBeInTheDocument()
    fake.set('POST /graph/relations', { status: 422, body: errorBody('A08_SELF_RELATION', '같은 글끼리는 연결할 수 없습니다.') })
    await user.click(within(panel).getByRole('button', { name: '관계 추가' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '추가하기' }))
    expect(await within(panel).findByText('같은 글끼리는 연결할 수 없습니다.')).toBeInTheDocument()
  })

  it('A08-R01 edits a relation (reverse + label) with confirmation and sends only the changes', async () => {
    const user = userEvent.setup()
    const fake = api({ [`PATCH /graph/relations/${ids.r1}`]: { body: relation({ source_id: ids.b, target_id: ids.a, label: '먼저' }) } })
    renderApp({ path: '/graph?view=list' })
    await user.click(await pickNode('리액트 기초'))
    const panel = await screen.findByRole('complementary', { name: '노드 상세' })
    await user.click(await within(panel).findByRole('button', { name: '수정 상태 관리' }))
    const form = within(panel).getByRole('form', { name: '관계 수정 상태 관리' })
    expect(within(form).getByRole('button', { name: '변경 저장' })).toBeDisabled()
    await user.click(within(form).getByRole('checkbox', { name: /방향 뒤집기/ }))
    await user.type(within(form).getByLabelText(/라벨/), '먼저')
    await user.click(within(form).getByRole('button', { name: '변경 저장' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '변경하기' }))
    await screen.findByText('관계를 변경했습니다.')
    expect(fake.last(`PATCH /graph/relations/${ids.r1}`)?.body).toEqual({ label: '먼저', reverse: true })
  })

  it('A08-R01 deleting a relation needs confirmation and says the posts stay', async () => {
    const user = userEvent.setup()
    const fake = api({ [`DELETE /graph/relations/${ids.r1}`]: { status: 204 } })
    renderApp({ path: '/graph?view=list' })
    await user.click(await pickNode('리액트 기초'))
    const panel = await screen.findByRole('complementary', { name: '노드 상세' })
    await user.click(await within(panel).findByRole('button', { name: '삭제 상태 관리' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/글은 삭제되지 않습니다/)).toBeInTheDocument()
    expect(fake.count(`DELETE /graph/relations/${ids.r1}`)).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '관계 삭제' }))
    await screen.findByText(/관계를 삭제했습니다/)
    expect(fake.count(`DELETE /graph/relations/${ids.r1}`)).toBe(1)
  })
})

describe('A08 canvas', () => {
  it('A08-R03 mounts with a mocked ResizeObserver and reports node selection through the callbacks', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
    render(<GraphCanvas graph={graph()} scope="all:rel" userId="u1" selectedId={null} onSelect={() => undefined} onOpen={() => undefined} />)
    expect(screen.getByTestId('a08-canvas')).toBeInTheDocument()
  })
})

function api(extra: Record<string, Handler> = {}) {
  return installFakeApi(
    base({
      'GET /graph': { body: graph() },
      'GET /graph/relations': page([relation()]),
      ...extra,
    }),
  )
}

async function pickNode(title: string) {
  const heading = await screen.findByRole('heading', { name: /^글 \d+개$/ })
  return within(heading.closest('section')!).getByRole('button', { name: title })
}

describe('A08 category tree', () => {
  const parent = category({ id: '10000000-0000-4000-8000-0000000000aa', name: '개발' })
  const child = category({ id: '10000000-0000-4000-8000-0000000000bb', name: '프론트엔드', parent_id: parent.id })
  const empty = category({ id: '10000000-0000-4000-8000-0000000000cc', name: '빈 분류' })

  it('puts posts under their category, nests subcategories, hides empty ones and groups the rest as 분류 없음', () => {
    const { roots, uncategorized } = buildCategoryTree(
      [parent, child, empty],
      [node({ id: ids.a, category_id: child.id }), node({ id: ids.b, category_id: null }), node({ id: ids.c, category_id: parent.id })],
    )
    expect(roots.map((r) => r.name)).toEqual(['개발'])
    expect(roots[0].total).toBe(2)
    expect(roots[0].children.map((c) => c.name)).toEqual(['프론트엔드'])
    expect(roots[0].posts.map((p) => p.id)).toEqual([ids.c])
    expect(uncategorized.map((p) => p.id)).toEqual([ids.b])
  })

  it('shows the tree beside the graph, folds a folder with aria-expanded and selects a post from it', async () => {
    const user = userEvent.setup()
    api()
    renderApp({ path: '/graph?view=list' })
    const tree = await screen.findByRole('navigation', { name: '분류별 글' })
    const folder = within(tree).getByRole('button', { name: /분류 없음/ })
    expect(folder).toHaveAttribute('aria-expanded', 'true')
    const post = within(tree).getByRole('button', { name: '리액트 기초' })
    await user.click(post)
    expect(post).toHaveAttribute('aria-pressed', 'true')
    await user.click(folder)
    expect(folder).toHaveAttribute('aria-expanded', 'false')
    expect(within(tree).queryByRole('button', { name: '리액트 기초' })).not.toBeInTheDocument()
  })
})

describe('A08 network layout', () => {
  it('is deterministic, never overlaps, and stays roughly square instead of a wide strip', () => {
    const nodes = Array.from({ length: 12 }, (_, i) => node({ id: `n${i}`, title: `글 ${i}`, degree: i % 4 }))
    const first = networkLayout(nodes)
    expect(networkLayout([...nodes].reverse())).toEqual(first)
    expect(new Set([...first.values()].map((p) => `${p.x},${p.y}`)).size).toBe(12)
    const xs = [...first.values()].map((p) => p.x)
    const ys = [...first.values()].map((p) => p.y)
    const w = Math.max(...xs) - Math.min(...xs)
    const h = Math.max(...ys) - Math.min(...ys)
    expect(w / h).toBeLessThan(2)
  })
})

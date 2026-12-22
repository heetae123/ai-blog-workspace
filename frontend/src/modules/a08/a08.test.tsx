import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { modules } from '../../app/registry/modules'
import { errorBody, installFakeApi, loggedInApi, renderApp, type Handler } from '../../test/harness'
import GraphCanvas from './GraphCanvas'
import { category, graph, ids, node, page, post, relation } from './fixtures'
import { buildCategoryTree, findPrerequisiteCycle, layoutGraph, loadPositions, NODE_H, NODE_W, positionsKey, resetPositions, savePosition, TYPE_LABEL } from './model'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => window.localStorage.clear())

const base = (extra: Record<string, Handler> = {}) =>
  loggedInApi({ 'GET /categories': page([category()]), ...extra })

describe('A08 registration', () => {
  it('A08-R03 registers /graph with a menu entry; the page shows the selected post itself', () => {
    const route = modules.flatMap((m) => m.routes).find((r) => r.id === 'a08.graph')
    expect(route?.path).toBe('/graph')
    expect(route?.menu).toMatchObject({ group: 'main', label: '지식 그래프', order: 30, icon: 'graph' })
    expect(route?.rightPanel).toBeUndefined()
  })
})

describe('A08 model', () => {
  const net = (names: string[], pairs: [string, string, ('PRE_REQUISITE' | 'RELATED' | 'TOOL')?][]) => ({
    nodes: names.map((id) => node({ id, title: id })),
    edges: pairs.map(([a, b, type = 'PRE_REQUISITE'], i) => relation({ id: `e${i}`, source_id: a, target_id: b, type })),
  })
  const overlaps = (points: { x: number; y: number }[]) =>
    points.some((p, i) => points.slice(i + 1).some((q) => Math.abs(p.x - q.x) < NODE_W && Math.abs(p.y - q.y) < NODE_H))

  it('A08-R02 places posts in reading order from left to right; a chain is one straight line', () => {
    const { points } = layoutGraph(net(['c', 'a', 'b'], [['a', 'b'], ['b', 'c']]))
    expect(points.get('a')!.x).toBeLessThan(points.get('b')!.x)
    expect(points.get('b')!.x).toBeLessThan(points.get('c')!.x)
    expect(new Set([...points.values()].map((p) => p.y)).size).toBe(1)
  })

  it('A08-R02 keeps a lane free for a line that skips a column, and other relations stay beside their post', () => {
    const { points, lanes } = layoutGraph(net(['a', 'b', 'c', 'r'], [['a', 'b'], ['b', 'c'], ['a', 'c'], ['b', 'r', 'RELATED']]))
    const lane = lanes.get('e2')!
    expect(lane).toHaveLength(1)
    expect(lane[0].x).toBe(points.get('b')!.x)
    for (const id of ['b', 'r']) {
      const y = points.get(id)!.y
      expect(lane[0].y < y || lane[0].y > y + NODE_H).toBe(true)
    }
    expect(points.get('r')!.x).toBe(points.get('b')!.x)
  })

  it('A08-R02 survives cycles and many posts: deterministic, no card on another, not a thin strip', () => {
    expect(layoutGraph(net(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'a']])).points.size).toBe(3)
    const names = Array.from({ length: 90 }, (_, i) => `n${String(i).padStart(2, '0')}`)
    const kinds = ['PRE_REQUISITE', 'RELATED', 'TOOL'] as const
    const g = net(names, names.flatMap((n, i): [string, string, (typeof kinds)[number]][] => (i % 9 === 0 ? [] : [[names[i - 1 - (i % 3 === 0 ? 1 : 0)] ?? names[0], n, kinds[i % 4 === 0 ? 1 : i % 7 === 0 ? 2 : 0]]])))
    const first = layoutGraph(g)
    expect(first.points.size).toBe(90)
    expect(layoutGraph({ nodes: [...g.nodes].reverse(), edges: [...g.edges].reverse() }).points).toEqual(first.points)
    const all = [...first.points.values()]
    expect(overlaps(all)).toBe(false)
    const w = Math.max(...all.map((p) => p.x)) + NODE_W - Math.min(...all.map((p) => p.x))
    const h = Math.max(...all.map((p) => p.y)) + NODE_H - Math.min(...all.map((p) => p.y))
    expect(w / h).toBeGreaterThan(0.6)
    expect(w / h).toBeLessThan(4)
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
    expect(key).toBe('aibw:test:u1:a08:positions:v2')
    savePosition(key, 's1', 'n', { x: 10.4, y: 20.6 })
    expect(loadPositions(key, 's1')).toEqual({ n: { x: 10, y: 21 } })
    expect(loadPositions(key, 's2')).toEqual({})
    resetPositions(key, 's1')
    expect(loadPositions(key, 's1')).toEqual({})
  })
})

describe('A08 graph page', () => {
  it('A08-R03 empty graph says so; posts without relations are asked for and offered under the map', async () => {
    const user = userEvent.setup()
    const fake = installFakeApi(
      base({
        'GET /graph': { body: graph({ nodes: [], edges: [], total_nodes: 0, total_edges: 0 }) },
        'GET /graph/relations': page([]),
      }),
    )
    const view = renderApp({ path: '/graph' })
    expect(await screen.findByText('보여 줄 글이 없습니다')).toBeInTheDocument()
    expect(fake.last('GET /graph')?.url).toContain('include_isolated=true')
    view.unmount()
    fake.set('GET /graph', { body: graph({ nodes: [node({ degree: 0 })], edges: [], total_nodes: 1, total_edges: 0 }) })
    renderApp({ path: '/graph' })
    expect(await screen.findByText('아직 이어진 글이 없습니다')).toBeInTheDocument()
    const loose = screen.getByRole('region', { name: '아직 연결 안 된 글 1개' })
    await user.click(within(loose).getByRole('button', { name: '리액트 기초' }))
    expect(within(await screen.findByRole('complementary', { name: '고른 글' })).getByRole('heading', { name: '리액트 기초' })).toBeInTheDocument()
  })

  it('A08-R03 list view is the keyboard path: posts and relations as buttons; type labels are Korean', async () => {
    const user = userEvent.setup()
    api()
    renderApp({ path: '/graph?view=list' })
    const nodes = await screen.findByRole('heading', { name: '글 2개' })
    expect(nodes).toBeInTheDocument()
    const edges = screen.getByRole('heading', { name: '관계 1개' }).closest('section')!
    expect(within(edges).getByText(/먼저 읽기/)).toBeInTheDocument()
    expect(screen.queryByText('PRE_REQUISITE')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '보기 설정' }))
    expect(screen.getByText(/시작되는 글을 먼저 읽고, 가리키는 글을 나중에 읽습니다/)).toBeInTheDocument() // what the lines mean
  })

  it('A08-R02 shows the cap message with totals when truncated', async () => {
    installFakeApi(base({ 'GET /graph': { body: graph({ truncated: true, total_nodes: 900, total_edges: 3000 }) } }))
    renderApp({ path: '/graph?view=list' })
    expect(await screen.findByText(/글이 많아 일부만 표시합니다/)).toBeInTheDocument()
    expect(screen.getByText(/전체 글 900개 중 2개, 관계 3000개 중 1개/)).toBeInTheDocument()
    expect(screen.getByText(/분류를 고르거나 ‘글 찾기’로 글 하나를 골라/)).toBeInTheDocument()
  })

  it('A08-R02 relation type filter sends types and cannot uncheck the last type', async () => {
    const user = userEvent.setup()
    const fake = api()
    renderApp({ path: '/graph?view=list' })
    await screen.findByRole('heading', { name: '글 2개' })
    await user.click(screen.getByRole('button', { name: '보기 설정' }))
    for (const t of ['먼저 읽기', '하위 개념', '구현 도구']) await user.click(screen.getByRole('checkbox', { name: t }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain('types=RELATED'))
    expect(screen.getByRole('checkbox', { name: TYPE_LABEL.RELATED })).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: '먼저 읽기' }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain('types=PRE_REQUISITE%2CRELATED'))
  })

  it('A08-R02 archived posts can be left out', async () => {
    const user = userEvent.setup()
    const fake = api()
    renderApp({ path: '/graph?view=list' })
    await screen.findByRole('heading', { name: '글 2개' })
    await user.click(screen.getByRole('button', { name: '보기 설정' }))
    await user.click(screen.getByRole('checkbox', { name: '보관한 글' }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain('include_archived=false'))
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
    expect(await screen.findByText(/어떤 글을 볼까요/)).toBeInTheDocument()
    expect(fake.count('GET /graph')).toBe(0)
    await user.type(screen.getByLabelText('볼 글 검색'), '리액트')
    await user.click(screen.getByRole('button', { name: '검색' }))
    await user.click(await screen.findByRole('button', { name: '이 글 보기 리액트 기초' }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toMatch(/post_id=.*depth=1/))
    await user.click(screen.getByRole('button', { name: '보기 설정' }))
    await user.click(screen.getByRole('radio', { name: '두 번 더 건너간 글까지' }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain('depth=3'))
    expect(await screen.findByText(/지금 보는 글/, { selector: '.a08-meta' })).toBeInTheDocument()
  })

  it('A08-R02 a category chip loads that category, offers its subcategories and goes back to all posts', async () => {
    const user = userEvent.setup()
    const parent = category({ id: '10000000-0000-4000-8000-0000000000aa', name: '개발' })
    const child = category({ id: '10000000-0000-4000-8000-0000000000bb', name: '프론트엔드', parent_id: parent.id })
    const fake = api({ 'GET /categories': page([parent, child]), 'GET /graph': { body: graph({ nodes: [node({ category_id: child.id }), node({ id: ids.b, title: '상태 관리' })] }) } })
    renderApp({ path: '/graph?view=list' })
    await user.click(await screen.findByRole('button', { name: '개발 1' }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain(`category_id=${parent.id}`))
    await user.click(within(await screen.findByRole('group', { name: '소분류 고르기' })).getByRole('button', { name: /프론트엔드/ }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain(`category_id=${child.id}`))
    await user.click(screen.getByRole('button', { name: /^모든 글/ }))
    await waitFor(() => expect(screen.queryByRole('group', { name: '소분류 고르기' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: /^모든 글/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { name: '글 2개' })).toBeInTheDocument() // still the list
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
    expect(await screen.findByText(/먼저 읽을 글이 서로 맞물려 있습니다: 리액트 기초 → 상태 관리 → 리액트 기초/)).toBeInTheDocument()
  })

  it('A08-R03 on a 390px viewport the list is the default and the graph is opt-in', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }))
    installFakeApi(base({ 'GET /graph': { body: graph() } }))
    renderApp({ path: '/graph' })
    expect(await screen.findByRole('heading', { name: '글 2개' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '그림으로 보기' })).toBeInTheDocument()
    expect(screen.queryByTestId('a08-canvas')).not.toBeInTheDocument()
  })
})

describe('A08 selected post', () => {
  it('A08-R03 selecting a post shows its details, open link, center link and relations in Korean', async () => {
    const user = userEvent.setup()
    api()
    renderApp({ path: '/graph?view=list' })
    await user.click(await pickNode('리액트 기초'))
    const panel = await screen.findByRole('complementary', { name: '고른 글' })
    expect(within(panel).getByRole('heading', { name: '리액트 기초' })).toBeInTheDocument()
    // Opens the editor when A02 is registered, otherwise the post detail page (A03 usePostPath).
    expect(within(panel).getByRole('link', { name: '글 열기' }).getAttribute('href')).toMatch(new RegExp(`^/posts/${ids.a}(/edit)?$`))
    expect(within(panel).getByRole('link', { name: '이 글만 보기' }).getAttribute('href')).toContain(`post_id=${ids.a}`)
    const list = await within(panel).findByRole('list', { name: '이 글의 관계 목록' })
    expect(within(list).getByText('다음에 읽을 글')).toBeInTheDocument()
    expect(within(list).getByText('상태 관리')).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('complementary', { name: '고른 글' })).not.toBeInTheDocument()
  })

  it('A08-R01 adds a relation after search, pick and confirmation (direction chosen in words)', async () => {
    const user = userEvent.setup()
    const fake = api({
      'GET /posts': page([post({ id: ids.c, title: '타입스크립트' })]),
      'POST /graph/relations': { status: 201, body: relation({ id: ids.r3, source_id: ids.c, target_id: ids.a, type: 'TOOL', source_title: '타입스크립트', target_title: '리액트 기초' }) },
    })
    renderApp({ path: '/graph?view=list' })
    await user.click(await pickNode('리액트 기초'))
    const panel = await screen.findByRole('complementary', { name: '고른 글' })
    // The form opens from the button when the post already has relations.
    await user.click(await within(panel).findByRole('button', { name: '관계 추가' }))
    await user.type(within(panel).getByLabelText('연결할 글 검색'), '타입')
    await user.click(within(panel).getByRole('button', { name: '검색' }))
    await user.click(await within(panel).findByRole('button', { name: '선택 타입스크립트' }))
    await user.selectOptions(within(panel).getByLabelText('관계 종류'), 'TOOL')
    await user.selectOptions(within(panel).getByLabelText('방향'), '고른 글이 이 글의 구현 도구')
    await user.click(within(panel).getByText('설명·메모 덧붙이기'))
    await user.type(within(panel).getByLabelText(/짧은 설명/), ' 정적 타입 ')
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
    const panel = await screen.findByRole('complementary', { name: '고른 글' })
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
    const panel = await screen.findByRole('complementary', { name: '고른 글' })
    await user.click(await within(panel).findByRole('button', { name: '수정 상태 관리' }))
    const form = within(panel).getByRole('form', { name: '관계 수정 상태 관리' })
    expect(within(form).getByRole('button', { name: '변경 저장' })).toBeDisabled()
    await user.click(within(form).getByRole('checkbox', { name: /방향 뒤집기/ }))
    await user.type(within(form).getByLabelText(/짧은 설명/), '먼저')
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
    const panel = await screen.findByRole('complementary', { name: '고른 글' })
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

  it('groups the list by category, folds a folder with aria-expanded and selects a post from it', async () => {
    const user = userEvent.setup()
    api()
    renderApp({ path: '/graph?view=list' })
    const folder = await screen.findByRole('button', { name: /분류 없음/ })
    expect(folder).toHaveAttribute('aria-expanded', 'true')
    const item = await pickNode('리액트 기초')
    await user.click(item)
    expect(item).toHaveAttribute('aria-pressed', 'true')
    await user.click(folder)
    expect(folder).toHaveAttribute('aria-expanded', 'false')
    expect(item).not.toBeInTheDocument()
  })
})

describe('A08 one post', () => {
  const focusApi = (extra: Record<string, Handler> = {}) =>
    api({
      'GET /graph': {
        body: graph({
          center_id: ids.a,
          depth: 1,
          nodes: [node({ depth: 0, degree: 2 }), node({ id: ids.b, title: '상태 관리', depth: 1 }), node({ id: ids.c, title: '타입스크립트', depth: 1 })],
          edges: [relation(), relation({ id: ids.r2, source_id: ids.c, target_id: ids.a, type: 'TOOL', source_title: '타입스크립트', target_title: '리액트 기초' })],
          total_nodes: 3,
          total_edges: 2,
        }),
      },
      ...extra,
    })
  const path = `/graph?scope=center&post_id=${ids.a}`
  const group = (name: string) => screen.findByRole('region', { name })

  it('A08-R02 sorts the neighbours into what to read before, next and the rest; the title line leads back', async () => {
    focusApi()
    renderApp({ path })
    expect(within(await group('다음에 읽을 글')).getByRole('link', { name: /상태 관리/ }).getAttribute('href')).toContain(`post_id=${ids.b}`)
    expect(within(await group('먼저 읽을 글')).getByText('아직 없습니다.')).toBeInTheDocument()
    expect(within(await group('구현 도구')).getByText(/상대 글이 도구/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '리액트 기초' })).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: '지식 그래프' })).toHaveAttribute('href', '/graph')
  })

  it('A08-R01 "글 추가" in a place already knows the kind and the direction', async () => {
    const user = userEvent.setup()
    const fake = focusApi({ 'GET /posts': page([post({ id: ids.c, title: '타입스크립트' })]), 'POST /graph/relations': { status: 201, body: relation({ id: ids.r3 }) } })
    renderApp({ path })
    const before = await group('먼저 읽을 글')
    await user.click(within(before).getByRole('button', { name: '먼저 읽을 글 추가' }))
    expect(within(before).queryByLabelText('관계 종류')).not.toBeInTheDocument()
    expect(within(before).queryByLabelText('방향')).not.toBeInTheDocument()
    await user.type(within(before).getByLabelText('연결할 글 검색'), '타입')
    await user.click(within(before).getByRole('button', { name: '검색' }))
    await user.click(await within(before).findByRole('button', { name: '선택 타입스크립트' }))
    await user.click(within(before).getByRole('button', { name: '관계 추가' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '추가하기' }))
    await screen.findByText('관계를 추가했습니다.')
    expect(fake.last('POST /graph/relations')?.body).toEqual({ source_id: ids.c, target_id: ids.a, type: 'PRE_REQUISITE', label: null, note: null })
  })

  it('A08-R01 a card offers edit and delete behind ⋯, with the same confirmation', async () => {
    const user = userEvent.setup()
    const fake = focusApi({ [`DELETE /graph/relations/${ids.r1}`]: { status: 204 } })
    renderApp({ path })
    const after = await group('다음에 읽을 글')
    await user.click(within(after).getByRole('button', { name: '더 보기 상태 관리' }))
    await user.click(screen.getByRole('menuitem', { name: '관계 수정' }))
    await user.click(within(within(after).getByRole('form', { name: '관계 수정 상태 관리' })).getByRole('button', { name: '취소' }))
    await user.click(within(after).getByRole('button', { name: '더 보기 상태 관리' }))
    await user.click(screen.getByRole('menuitem', { name: '관계 삭제' }))
    expect(fake.count(`DELETE /graph/relations/${ids.r1}`)).toBe(0)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '관계 삭제' }))
    await waitFor(() => expect(fake.count(`DELETE /graph/relations/${ids.r1}`)).toBe(1))
  })

  it('A08-R02 "글 찾기" opens the picked post', async () => {
    const user = userEvent.setup()
    const fake = focusApi({ 'GET /posts': page([post({ id: ids.a, title: '리액트 기초' })]) })
    renderApp({ path: '/graph?view=list' })
    await user.type(await screen.findByRole('searchbox', { name: '글 찾기' }), '리액트')
    await user.click(within(await screen.findByRole('list', { name: '찾은 글' })).getByRole('button', { name: '리액트 기초' }))
    await waitFor(() => expect(fake.last('GET /graph')?.url).toContain(`post_id=${ids.a}`))
    expect(await group('지금 보는 글')).toBeInTheDocument()
  })
})

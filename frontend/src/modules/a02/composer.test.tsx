// Chat-style composer: the user's typed text becomes the post, one block per message.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loggedInApi, renderApp } from '../../test/harness'
import { COMPOSER_HINT } from './labels'
import { MemoryRecoveryStore, setRecoveryStoreOverride } from './recovery'
import { ASSET_ID, installDraftApi, POST_ID, postFixture, snapshotFixture } from './testkit'

beforeAll(async () => {
  await import('./EditorPage')
  await import('./SidePanel')
}, 30_000)
beforeEach(() => {
  const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  window.localStorage.clear()
  setRecoveryStoreOverride(new MemoryRecoveryStore())
})
afterEach(() => {
  setRecoveryStoreOverride(null)
  vi.unstubAllGlobals()
})

function api(extra: Record<string, unknown> = {}, post: Parameters<typeof postFixture>[0] = {}) {
  return installDraftApi(
    loggedInApi({
      [`GET /posts/${POST_ID}`]: { body: postFixture(post) },
      [`GET /posts/${POST_ID}/document`]: { body: snapshotFixture() },
      'GET /storage/drive/status': { body: { connected: false, connection_status: 'NOT_CONNECTED', state: 'NOT_SYNCED' } },
      ...(extra as Record<string, never>),
    }),
  )
}

async function open() {
  const view = renderApp({ path: `/posts/${POST_ID}/edit` })
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '블록 입력' })
  return { box, user: userEvent.setup(), view }
}
const blocks = () => Array.from(document.querySelectorAll('.a02-prose > *')).map((el) => el.textContent ?? '')
const send = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
  await user.type(screen.getByRole('textbox', { name: '블록 입력' }), `${text}{Enter}`)
}
const lastPut = (d: ReturnType<typeof api>) => JSON.stringify(d.puts[d.puts.length - 1]?.document)
async function saved(d: ReturnType<typeof api>, user: ReturnType<typeof userEvent.setup>) {
  const before = d.puts.length
  await user.click(screen.getByRole('button', { name: '지금 저장' }))
  await waitFor(() => expect(d.puts.length).toBeGreaterThan(before), { timeout: 5000 })
}

describe('chat-style composer', () => {
  it('shows numbered blocks, the hint line and a send button', async () => {
    api()
    const { box } = await open()
    expect(blocks()).toEqual(['안녕'])
    expect(screen.getAllByTestId('a02-block-number').map((n) => n.textContent)).toEqual(['#1'])
    expect(screen.getByText(COMPOSER_HINT)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '블록 추가' })).toBeInTheDocument()
    expect(box).toBeEnabled()
    // The stream itself cannot be typed into.
    expect(document.querySelector('.a02-prose')).toHaveAttribute('contenteditable', 'false')
  })

  it('an empty post shows the guide and the first message replaces the empty paragraph', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    const box = await screen.findByRole('textbox', { name: '블록 입력' })
    expect(screen.getByTestId('a02-empty-guide')).toHaveTextContent('아래 입력창에 쓰고 Enter를 누르면 블록이 추가됩니다.')
    await userEvent.setup().type(box, '첫 블록{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['첫 블록']))
    expect(screen.queryByTestId('a02-empty-guide')).toBeNull()
  })

  it('Enter appends a block, clears the input, and the autosave body contains it', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '새 문단입니다{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', '새 문단입니다']))
    expect(box).toHaveValue('')
    await saved(d, user)
    expect(lastPut(d)).toContain('새 문단입니다')
    expect(screen.getAllByTestId('a02-block-number').map((n) => n.textContent)).toEqual(['#1', '#2'])
  })

  it('Markdown typed in the message becomes the matching block', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '## 소제목{Enter}')
    await waitFor(() => expect(document.querySelector('.a02-prose h2')?.textContent).toBe('소제목'))
    await saved(d, user)
    expect(lastPut(d)).toContain('"type":"heading"')
  })

  it('Shift+Enter inserts a newline and does not send', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '가{Shift>}{Enter}{/Shift}나')
    expect(box).toHaveValue('가\n나')
    expect(blocks()).toEqual(['안녕'])
  })

  it('Enter during IME composition does not send', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '한')
    fireEvent.keyDown(box, { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 })
    expect(blocks()).toEqual(['안녕'])
    expect(box).toHaveValue('한')
  })

  it('an empty message does nothing', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '{Enter}')
    await user.type(box, '   {Enter}')
    expect(blocks()).toEqual(['안녕'])
    expect(d.puts).toHaveLength(0)
  })

  it('/수정 N loads block N, and sending replaces it', async () => {
    const d = api()
    const { box, user } = await open()
    await send(user, '둘째')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '/수정 1{Enter}')
    expect(box).toHaveValue('안녕')
    expect(screen.getByText('1번 블록 수정 중 · Esc 취소')).toBeInTheDocument()
    await user.clear(box)
    await user.type(box, '고친 글{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['고친 글', '둘째']))
    expect(screen.queryByText(/수정 중/)).toBeNull()
    await saved(d, user)
    expect(lastPut(d)).toContain('고친 글')
    expect(lastPut(d)).not.toContain('안녕')
  })

  it('Esc cancels editing and clears the loaded text', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '/수정 1{Enter}')
    expect(box).toHaveValue('안녕')
    await user.keyboard('{Escape}')
    expect(box).toHaveValue('')
    expect(screen.queryByText(/수정 중/)).toBeNull()
    expect(blocks()).toEqual(['안녕'])
  })

  it('ArrowUp in an empty composer edits the last block', async () => {
    api()
    const { box, user } = await open()
    await send(user, '마지막')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '{ArrowUp}')
    expect(box).toHaveValue('마지막')
    expect(screen.getByText('2번 블록 수정 중 · Esc 취소')).toBeInTheDocument()
  })

  it('/삭제 N deletes the block and offers undo', async () => {
    api()
    const { box, user } = await open()
    await send(user, '지울 글')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '/삭제 2{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕']))
    expect(screen.getByText(/2번 블록을 삭제했습니다/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '되돌리기(Ctrl+Z)' }))
    await waitFor(() => expect(blocks()).toEqual(['안녕', '지울 글']))
  })

  it('Ctrl+Z in an empty composer undoes the last change (history covers composer edits)', async () => {
    api()
    const { box, user } = await open()
    await send(user, '곧 취소')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '{Control>}z{/Control}')
    await waitFor(() => expect(blocks()).toEqual(['안녕']))
  })

  it('/이동 N M moves a block', async () => {
    const d = api()
    const { box, user } = await open()
    await send(user, 'B')
    await send(user, 'C')
    await waitFor(() => expect(blocks()).toEqual(['안녕', 'B', 'C']))
    await user.type(box, '/이동 3 1{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['C', '안녕', 'B']))
    await user.type(box, '/이동 1 3{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', 'B', 'C']))
    await saved(d, user)
  })

  it('/뒤에 N puts the next message after block N', async () => {
    api()
    const { box, user } = await open()
    await send(user, 'B')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '/뒤에 1{Enter}')
    expect(screen.getByText('1번 블록 뒤에 추가 · Esc 취소')).toBeInTheDocument()
    await user.type(box, '끼움{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', '끼움', 'B']))
    expect(screen.queryByText(/뒤에 추가/)).toBeNull()
  })

  it('/py makes a python code block; /수식 a math block; /도식 a mermaid block; /h2 a heading', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '/py print(1){Enter}')
    await waitFor(() => expect(document.querySelector('.a02-prose pre')?.textContent).toContain('print(1)'))
    await user.type(box, '/수식 E = mc^2{Enter}')
    await user.type(box, '/도식 graph TD{Shift>}{Enter}{/Shift}A-->B{Enter}')
    await user.type(box, '/h2 소제목{Enter}')
    await waitFor(() => expect(document.querySelector('.a02-prose h2')?.textContent).toBe('소제목'))
    await saved(d, user)
    const put = lastPut(d)
    expect(put).toContain('"language":"python"')
    expect(put).toContain('"type":"mathBlock"')
    expect(put).toContain('"latex":"E = mc^2"')
    expect(put).toContain('"type":"mermaid"')
  })

  it('/code lang takes the first line as the language', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '/code ts{Shift>}{Enter}{/Shift}const a = 1{Enter}')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await saved(d, user)
    expect(lastPut(d)).toContain('"language":"ts"')
  })

  it('/표 loads a table template into the composer, and sending makes a table', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '/표')
    await user.keyboard('{Enter}')
    expect(box.value).toContain('| 제목 1 | 제목 2 |')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(document.querySelector('.a02-prose table')).not.toBeNull())
  })

  it('an invalid block number shows a Korean error and changes nothing', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '/삭제 9{Enter}')
    expect(await screen.findByTestId('a02-notice')).toHaveTextContent('9번 블록이 없습니다')
    await user.clear(box)
    await user.type(box, '/수정 abc{Enter}')
    expect(await screen.findByTestId('a02-notice')).toHaveTextContent('숫자')
    await user.clear(box)
    await user.type(box, '/이동 1 5{Enter}')
    expect(await screen.findByTestId('a02-notice')).toHaveTextContent('5번 블록이 없습니다')
    await user.clear(box)
    await user.type(box, '/없는명령 x{Enter}')
    expect(await screen.findByTestId('a02-notice')).toHaveTextContent('없는 명령')
    expect(blocks()).toEqual(['안녕'])
    expect(d.puts).toHaveLength(0)
  })

  it('a message that cannot become blocks keeps its text and says why', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '<div>x</div>{Enter}')
    expect(await screen.findByTestId('a02-notice')).toBeInTheDocument()
    expect(box).toHaveValue('<div>x</div>')
    expect(blocks()).toEqual(['안녕'])
  })

  it('typing / lists commands; arrows and Enter pick one; Esc closes', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '/')
    const list = await screen.findByRole('listbox', { name: '명령' })
    expect(within(list).getAllByRole('option').length).toBeGreaterThanOrEqual(10)
    await user.type(box, '수')
    expect(within(screen.getByRole('listbox', { name: '명령' })).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('/수정'), expect.stringContaining('/수식')])
    await user.keyboard('{ArrowDown}{Enter}')
    expect(box).toHaveValue('/수식 ')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.clear(box)
    await user.type(box, '/')
    await screen.findByRole('listbox')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('keyboard shortcuts start the wrapper commands', async () => {
    api()
    const { box, user } = await open()
    await user.click(box)
    fireEvent.keyDown(box, { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(box).toHaveValue('/py ')
    await user.clear(box)
    fireEvent.keyDown(box, { key: '2', code: 'Digit2', ctrlKey: true, altKey: true })
    expect(box).toHaveValue('/h2 ')
    await user.clear(box)
    fireEvent.keyDown(box, { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true })
    expect(box).toHaveValue('/수식 ')
  })

  it('a pasted image is uploaded, shown as a chip and sent as an image block', async () => {
    const d = api({ 'POST /assets': { status: 202, body: { id: ASSET_ID, title: '캡처', file_name: 'shot.png', kind: 'IMAGE', mime: 'image/png', size: 1, hash: 'h', width: 1, height: 1, state: 'PENDING', job_id: null } } })
    const { box, user } = await open()
    const file = new File(['png'], 'shot.png', { type: 'image/png' })
    fireEvent.paste(box, { clipboardData: { files: [file], items: [], types: ['Files'] } })
    await screen.findByText('shot.png')
    await waitFor(() => expect(d.api.count('POST /assets')).toBe(1))
    await waitFor(() => expect(screen.queryByText('올리는 중…')).toBeNull())
    await user.type(box, '설명{Enter}')
    await waitFor(() => expect(document.querySelector('.a02-prose img')).not.toBeNull())
    expect(blocks()[1]).toContain('설명')
    expect(screen.queryByText('shot.png')).toBeNull()
    await saved(d, user)
    expect(lastPut(d)).toContain(`"asset_id":"${ASSET_ID}"`)
  })

  it('a failed upload shows the reason on the chip and the text still sends', async () => {
    api({ 'POST /assets': { status: 422, body: { code: 'A06_FILE_TYPE_NOT_ALLOWED', message: 'no', request_id: 'r', details: null, retryable: false } } })
    const { box, user } = await open()
    await user.upload(screen.getByTestId('a02-file-input'), new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }))
    expect(await screen.findByText(/이 형식의 파일은 올릴 수 없습니다/)).toBeInTheDocument()
    await user.type(box, '글만{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', '글만']))
    expect(screen.getByText('x.svg')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'x.svg 첨부 취소' }))
    expect(screen.queryByText('x.svg')).toBeNull()
  })

  it('a read-only post disables the composer with a reason', async () => {
    api({}, { trashed: true })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const box = await screen.findByRole('textbox', { name: '블록 입력' })
    expect(box).toBeDisabled()
    expect(screen.getByRole('button', { name: '블록 추가' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '파일 첨부' })).toBeDisabled()
    expect(screen.getByText(/휴지통에 있는 글은 쓸 수 없습니다/)).toBeInTheDocument()
  })
})

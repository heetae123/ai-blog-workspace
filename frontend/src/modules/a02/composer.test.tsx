// Chat-style composer: the user's typed text becomes the post, one block per message.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loggedInApi, renderApp } from '../../test/harness'
import { MemoryRecoveryStore, setRecoveryStoreOverride } from './recovery'
import { ASSET_ID, clickMenuItem, installDraftApi, POST_ID, postFixture, snapshotFixture } from './testkit'

beforeAll(async () => {
  await import('./EditorPage')
  await import('./SidePanel')
}, 30_000)
beforeEach(() => {
  const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect as DOMRect
  window.localStorage.clear()
  window.sessionStorage.clear()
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
  const box = await screen.findByRole<HTMLTextAreaElement>('combobox', { name: '블록 입력' })
  return { box, user: userEvent.setup(), view }
}
const blocks = () => Array.from(document.querySelectorAll('.a02-prose > *')).map((el) => el.textContent ?? '')
const send = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
  await user.type(screen.getByRole('combobox', { name: '블록 입력' }), `${text}{Enter}`)
}
const lastPut = (d: ReturnType<typeof api>) => JSON.stringify(d.puts[d.puts.length - 1]?.document)
async function saved(d: ReturnType<typeof api>, user: ReturnType<typeof userEvent.setup>) {
  const before = d.puts.length
  await clickMenuItem(user, '지금 저장')
  await waitFor(() => expect(d.puts.length).toBeGreaterThan(before), { timeout: 5000 })
}

describe('chat-style composer', () => {
  it('shows numbered blocks, the hint line and a send button', async () => {
    api()
    const { box } = await open()
    expect(blocks()).toEqual(['안녕'])
    expect(screen.getAllByTestId('a02-block-number').map((n) => n.textContent)).toEqual(['1'])
    expect(screen.getByText(/명령 모두 보기/)).toBeInTheDocument()
    expect(box).toHaveAttribute('placeholder', '여기에 쓰고 Enter를 누르면 2번 블록이 됩니다')
    expect(screen.getByRole('button', { name: '블록 추가' })).toBeInTheDocument()
    expect(box).toBeEnabled()
    // The stream itself cannot be typed into.
    expect(document.querySelector('.a02-prose')).toHaveAttribute('contenteditable', 'false')
  })

  it('an empty post shows the guide and the first message replaces the empty paragraph', async () => {
    installDraftApi(loggedInApi())
    renderApp({ path: '/posts/new' })
    const box = await screen.findByRole('combobox', { name: '블록 입력' })
    expect(screen.getByTestId('a02-empty-guide')).toHaveTextContent('무엇을 쓸까요?')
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
    expect(screen.getAllByTestId('a02-block-number').map((n) => n.textContent)).toEqual(['1', '2'])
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
    expect(screen.getByText('1번 블록을 고치는 중')).toBeInTheDocument()
    await user.clear(box)
    await user.type(box, '고친 글{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['고친 글', '둘째']))
    expect(screen.queryByText(/고치는 중/)).toBeNull()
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
    expect(screen.queryByText(/고치는 중/)).toBeNull()
    expect(blocks()).toEqual(['안녕'])
  })

  it('ArrowUp in an empty composer edits the last block', async () => {
    api()
    const { box, user } = await open()
    await send(user, '마지막')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '{ArrowUp}')
    expect(box).toHaveValue('마지막')
    expect(screen.getByText('2번 블록을 고치는 중')).toBeInTheDocument()
  })

  it('/삭제 N deletes the block and offers undo', async () => {
    api()
    const { box, user } = await open()
    await send(user, '지울 글')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '/삭제 2{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕']))
    expect(screen.getByText(/2번 블록을 삭제했습니다/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '되돌리기' }))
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
    expect(screen.getByText('1번 블록 뒤에 추가')).toBeInTheDocument()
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
    expect(within(screen.getByRole('listbox', { name: '명령' })).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('/수식'), expect.stringContaining('/수정')])
    await user.keyboard('{ArrowDown}{Enter}')
    expect(box).toHaveValue('/수정 ')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.clear(box)
    await user.type(box, '/')
    await screen.findByRole('listbox')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('Alt shortcuts start the wrapper commands; Ctrl+Alt (AltGr) and Ctrl+Shift do not', async () => {
    api()
    const { box, user } = await open()
    await user.click(box)
    const cases: [KeyboardEventInit & { code: string }, string][] = [
      [{ key: 'p', code: 'KeyP', altKey: true }, '/py '],
      [{ key: 'c', code: 'KeyC', altKey: true }, '/code '],
      [{ key: '2', code: 'Digit2', altKey: true }, '/h2 '],
      [{ key: '3', code: 'Digit3', altKey: true }, '/h3 '],
      [{ key: 'm', code: 'KeyM', altKey: true }, '/수식 '],
    ]
    for (const [init, want] of cases) {
      fireEvent.keyDown(box, init)
      expect(box).toHaveValue(want)
      await user.clear(box)
    }
    fireEvent.keyDown(box, { key: '2', code: 'Digit2', altKey: true, ctrlKey: true })
    fireEvent.keyDown(box, { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(box).toHaveValue('')
  })

  it('shows the Alt shortcuts in the command list', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '/')
    const list = await screen.findByRole('listbox', { name: '명령' })
    expect(list.textContent).toContain('Alt+P')
    expect(list.textContent).not.toContain('Ctrl+Shift')
  })

  it('the input is a combobox wired to the command list', async () => {
    api()
    const { box, user } = await open()
    expect(box).toHaveAttribute('aria-expanded', 'false')
    expect(box).toHaveAttribute('aria-autocomplete', 'list')
    await user.type(box, '/')
    expect(box).toHaveAttribute('aria-expanded', 'true')
    const listbox = await screen.findByRole('listbox')
    expect(box.getAttribute('aria-controls')).toBe(listbox.id)
    expect(document.getElementById(box.getAttribute('aria-activedescendant') ?? '')).not.toBeNull()
  })

  it('the block numbers are hidden from screen readers', async () => {
    api()
    await open()
    for (const n of screen.getAllByTestId('a02-block-number')) expect(n).toHaveAttribute('aria-hidden', 'true')
  })

  it('Alt+ArrowUp picks the last block and focuses its 수정/삭제 buttons; Esc returns to the composer', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '{Alt>}{ArrowUp}{/Alt}')
    const edit = await screen.findByRole('button', { name: '1번 블록 수정' })
    await waitFor(() => expect(edit).toHaveFocus())
    expect(screen.getByRole('button', { name: '1번 블록 삭제' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(box).toHaveFocus()
    expect(screen.queryByRole('button', { name: '1번 블록 수정' })).toBeNull()
  })

  it('a message starting with / that is not a command is written as a paragraph', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '/etc/hosts 파일은 이름 풀이에 쓴다{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', '/etc/hosts 파일은 이름 풀이에 쓴다']))
    await saved(d, user)
    expect(lastPut(d)).toContain('/etc/hosts')
  })

  it('while editing, a leading / is never a command', async () => {
    api()
    const { box, user } = await open()
    await send(user, '둘째')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '{ArrowUp}')
    await user.clear(box)
    await user.type(box, '/삭제 1{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', '/삭제 1']))
  })

  it('/code keeps a multi-line body: only the command line can name the language', async () => {
    const d = api()
    const { box, user } = await open()
    await user.type(box, '/code{Shift>}{Enter}{/Shift}ts{Shift>}{Enter}{/Shift}const a = 1{Enter}')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await saved(d, user)
    const put = lastPut(d)
    expect(put).toContain('ts\\nconst a = 1')
    expect(put).not.toContain('"language":"ts"')
  })

  it('Esc twice: changed text is kept on the first Esc, an untouched edit cancels at once', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '{ArrowUp}')
    await user.keyboard('{Escape}')
    expect(box).toHaveValue('')
    expect(screen.queryByText(/고치는 중/)).toBeNull()
    await user.type(box, '{ArrowUp}')
    await user.type(box, ' 고침')
    await user.keyboard('{Escape}')
    expect(box).toHaveValue('안녕 고침')
    expect(screen.getByText(/고친 내용이 있습니다/)).toBeInTheDocument()
    expect(screen.getByText(/고치는 중/)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(box).toHaveValue('')
    expect(screen.queryByText(/고치는 중/)).toBeNull()
  })

  it('the edit target follows the block: deleting an earlier block re-maps N', async () => {
    api()
    const { box, user } = await open()
    await send(user, 'B')
    await send(user, 'C')
    await waitFor(() => expect(blocks()).toEqual(['안녕', 'B', 'C']))
    await user.type(box, '/수정 3{Enter}')
    expect(screen.getByText('3번 블록을 고치는 중')).toBeInTheDocument()
    await user.type(box, '{Alt>}{ArrowUp}{ArrowUp}{ArrowUp}{/Alt}')
    await user.click(await screen.findByRole('button', { name: '1번 블록 삭제' }))
    await waitFor(() => expect(blocks()).toEqual(['B', 'C']))
    expect(screen.getByText('2번 블록을 고치는 중')).toBeInTheDocument()
    expect(box).toHaveValue('C')
    await user.clear(box)
    await user.type(box, 'C2{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['B', 'C2']))
  })

  it('deleting the block under edit cancels the mode but keeps the typed text', async () => {
    api()
    const { box, user } = await open()
    await send(user, 'B')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '/수정 2{Enter}')
    await user.type(box, ' 고침')
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await user.click(await screen.findByRole('button', { name: '2번 블록 삭제' }))
    await waitFor(() => expect(blocks()).toEqual(['안녕']))
    expect(screen.queryByText(/고치는 중/)).toBeNull()
    expect(box).toHaveValue('B 고침')
    expect(screen.getByText(/취소했습니다/)).toBeInTheDocument()
  })

  it('undo from an empty composer says what was undone', async () => {
    api()
    const { box, user } = await open()
    await send(user, '곧 취소')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '{Control>}z{/Control}')
    await waitFor(() => expect(blocks()).toEqual(['안녕']))
    expect(await screen.findByText(/블록 변경을 되돌렸습니다|마지막 변경을 되돌렸습니다/)).toBeInTheDocument()
    await user.type(box, '{Control>}z{/Control}')
    expect(await screen.findByText('되돌릴 변경이 없습니다.')).toBeInTheDocument()
  })

  it('files dropped on the composer are uploaded as chips and the browser is told not to open them', async () => {
    const d = api({ 'POST /assets': { status: 202, body: { id: ASSET_ID, title: '그림', file_name: 'drop.png', kind: 'IMAGE', mime: 'image/png', size: 1, hash: 'h', width: 1, height: 1, state: 'PENDING', job_id: null } } })
    const { box } = await open()
    const wrap = box.closest('.a02-composer-wrap') as HTMLElement
    const file = new File(['x'], 'drop.png', { type: 'image/png' })
    const over = fireEvent.dragOver(wrap, { dataTransfer: { types: ['Files'], files: [file] } })
    expect(over).toBe(false)
    const dropped = fireEvent.drop(wrap, { dataTransfer: { types: ['Files'], files: [file] } })
    expect(dropped).toBe(false)
    await screen.findByText('drop.png')
    await waitFor(() => expect(d.api.count('POST /assets')).toBe(1))
  })

  it('the draft survives a conflict screen (composer stays mounted) and a remount', async () => {
    const d = api()
    const { box, user, view } = await open()
    await user.type(box, '쓰다 만 글')
    expect(box).toHaveValue('쓰다 만 글')
    view.unmount()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const again = await screen.findByRole<HTMLTextAreaElement>('combobox', { name: '블록 입력' })
    expect(again).toHaveValue('쓰다 만 글')
    expect(d.puts).toHaveLength(0)
    // Sending clears the stored draft.
    await userEvent.setup().type(again, '{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', '쓰다 만 글']))
    expect(window.sessionStorage.getItem(`a02:composer-draft:${POST_ID}`)).toBeNull()
  })

  it('an edit in progress is restored after a remount while the block is unchanged', async () => {
    api()
    const { box, user, view } = await open()
    await user.type(box, '{ArrowUp}')
    await user.type(box, ' 더')
    view.unmount()
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const again = await screen.findByRole<HTMLTextAreaElement>('combobox', { name: '블록 입력' })
    expect(again).toHaveValue('안녕 더')
    expect(await screen.findByText('1번 블록을 고치는 중')).toBeInTheDocument()
  })

  it('an unsent draft marks the screen as having unsaved changes (beforeunload)', async () => {
    api()
    const { box, user } = await open()
    const ev = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    await user.type(box, '미전송')
    const ev2 = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(ev2)
    expect(ev2.defaultPrevented).toBe(true)
  })

  it('a stale edit is cancelled when the editor is rebuilt (Markdown round trip) and the text is kept', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '{ArrowUp}')
    expect(screen.getByText(/고치는 중/)).toBeInTheDocument()
    await clickMenuItem(user, 'Markdown 원문')
    await user.type(await screen.findByLabelText('Markdown 원문'), ' 추가')
    await clickMenuItem(user, '블록 편집으로')
    await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>('combobox', { name: '블록 입력' })).toBeInTheDocument())
    const after = screen.getByRole<HTMLTextAreaElement>('combobox', { name: '블록 입력' })
    await waitFor(() => expect(screen.queryByText(/고치는 중/)).toBeNull())
    expect(after).toHaveValue('안녕')
    expect(screen.getByTestId('a02-notice').textContent).toMatch(/취소했습니다/)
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

  it('the tools under the input work like the commands and keep what was typed', async () => {
    api()
    const { box, user } = await open()
    const tools = within(screen.getByRole('group', { name: '새 블록 넣기' }))
    expect(tools.getAllByRole('button').map((b) => b.textContent)).toEqual(['소제목', '코드', '수식', '표', '도식'])
    await user.type(box, '무엇을 비교했나')
    await user.click(tools.getByRole('button', { name: '소제목' }))
    expect(box).toHaveValue('/h2 무엇을 비교했나')
    // Another tool replaces the command, not the text.
    await user.click(tools.getByRole('button', { name: '코드' }))
    expect(box).toHaveValue('/py 무엇을 비교했나')
    await user.click(tools.getByRole('button', { name: '표' }))
    expect(box.value).toMatch(/^무엇을 비교했나\n\n\| 제목 1/)
    await user.clear(box)
    // A path is text, not a command: nothing of it is dropped.
    await user.type(box, '/etc/hosts 설명')
    await user.click(tools.getByRole('button', { name: '소제목' }))
    expect(box).toHaveValue('/h2 /etc/hosts 설명')
  })

  it('moves a block from its ⋯ menu, offers undo, and disables the impossible direction', async () => {
    const d = api()
    const { box, user } = await open()
    await send(user, 'B')
    await waitFor(() => expect(blocks()).toEqual(['안녕', 'B']))
    await user.type(box, '{Alt>}{ArrowUp}{/Alt}')
    await user.click(await screen.findByRole('button', { name: '2번 블록 옮기기·끼워 넣기' }))
    expect(screen.getByRole('menuitem', { name: '아래로 옮기기' })).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByRole('menuitem', { name: '위로 옮기기' }))
    await waitFor(() => expect(blocks()).toEqual(['B', '안녕']))
    expect(screen.getByText('2번 블록을 1번 자리로 옮겼습니다.')).toBeInTheDocument()
    // The buttons stay with the block that moved.
    expect(screen.getByRole('button', { name: '1번 블록 수정' })).toBeInTheDocument()
    await saved(d, user)
    await user.click(screen.getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(blocks()).toEqual(['안녕', 'B']))
  })

  it('"이 뒤에 추가" puts the next message behind the block and keeps a draft; it refuses while a block is being edited', async () => {
    api()
    const { box, user } = await open()
    await send(user, 'B')
    await waitFor(() => expect(blocks()).toHaveLength(2))
    await user.type(box, '쓰던 글')
    await user.keyboard('{Alt>}{ArrowUp}{ArrowUp}{/Alt}')
    await user.click(await screen.findByRole('button', { name: '1번 블록 옮기기·끼워 넣기' }))
    await user.click(screen.getByRole('menuitem', { name: '이 뒤에 추가' }))
    expect(screen.getByText('1번 블록 뒤에 추가')).toBeInTheDocument()
    expect(box).toHaveValue('쓰던 글')
    await user.type(box, '{Enter}')
    await waitFor(() => expect(blocks()).toEqual(['안녕', '쓰던 글', 'B']))
    await user.type(box, '/수정 1{Enter}')
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    await user.click(await screen.findByRole('button', { name: '3번 블록 옮기기·끼워 넣기' }))
    await user.click(screen.getByRole('menuitem', { name: '이 뒤에 추가' }))
    expect(screen.getByTestId('a02-notice')).toHaveTextContent('고치는 중인 블록이 있습니다')
    expect(box).toHaveValue('안녕')
  })

  it('Esc in a block menu closes only the menu', async () => {
    api()
    const { box, user } = await open()
    await user.type(box, '{Alt>}{ArrowUp}{/Alt}')
    const more = await screen.findByRole('button', { name: '1번 블록 옮기기·끼워 넣기' })
    await user.click(more)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(more).toHaveFocus()
  })

  it('"단축키 보기" lists the shortcuts in a dialog', async () => {
    api()
    const { user } = await open()
    await user.click(screen.getByRole('button', { name: '단축키 보기' }))
    const dialog = screen.getByRole('dialog', { name: '단축키' })
    expect(dialog).toHaveTextContent('Alt+↑')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  describe('phone layout', () => {
    beforeEach(() => {
      vi.stubGlobal('ResizeObserver', class {
        observe() {}
        disconnect() {}
      })
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390)
    })
    afterEach(() => vi.restoreAllMocks())

    it('넣기 opens a sheet with every block kind by name; picking one starts it', async () => {
      api()
      const { box, user } = await open()
      expect(screen.queryByRole('group', { name: '새 블록 넣기' })).toBeNull()
      await user.click(screen.getByRole('button', { name: '넣기' }))
      const sheet = screen.getByRole('dialog', { name: '무엇을 넣을까요?' })
      expect(within(sheet).getByRole('button', { name: '이미지·파일' })).toBeInTheDocument()
      await user.click(within(sheet).getByRole('button', { name: /^소제목/ }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(box).toHaveValue('/h2 ')
      await waitFor(() => expect(box).toHaveFocus())
    })

    it('a block number is a button that opens the actions of that block', async () => {
      api()
      const { box, user } = await open()
      await send(user, 'B')
      await waitFor(() => expect(blocks()).toHaveLength(2))
      await user.click(screen.getByRole('button', { name: '2번 블록 고치기·옮기기·지우기' }))
      const sheet = screen.getByRole('dialog', { name: '2번 블록' })
      expect(within(sheet).getByRole('button', { name: '아래로 옮기기' })).toBeDisabled()
      await user.click(within(sheet).getByRole('button', { name: '위로 옮기기' }))
      await waitFor(() => expect(blocks()).toEqual(['B', '안녕']))
      await user.click(screen.getByRole('button', { name: '1번 블록 고치기·옮기기·지우기' }))
      await user.click(within(screen.getByRole('dialog', { name: '1번 블록' })).getByRole('button', { name: '수정' }))
      expect(box).toHaveValue('B')
      await waitFor(() => expect(box).toHaveFocus())
    })

    it('the bar shows the save state as a word and keeps 글 정보 in the ⋯ menu', async () => {
      api()
      const { user } = await open()
      expect(screen.getByTestId('a02-save-status')).toHaveTextContent('저장됨')
      expect(screen.queryByRole('button', { name: '글 정보' })).toBeNull()
      await clickMenuItem(user, '글 정보')
      expect(await screen.findByRole('complementary', { name: '글 정보' })).toBeInTheDocument()
    })
  })

  it('a read-only post disables the composer with a reason', async () => {
    api({}, { trashed: true })
    renderApp({ path: `/posts/${POST_ID}/edit` })
    const box = await screen.findByRole('combobox', { name: '블록 입력' })
    expect(box).toBeDisabled()
    expect(screen.getByRole('button', { name: '블록 추가' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '파일 첨부' })).toBeDisabled()
    expect(screen.getByText(/휴지통에 있는 글은 쓸 수 없습니다/)).toBeInTheDocument()
  })
})

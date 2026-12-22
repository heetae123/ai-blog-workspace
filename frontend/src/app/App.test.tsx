import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'
import { HealthPanel } from './HealthPanel'
import { installFakeApi, loggedInApi, renderApp } from '../test/harness'

const health = {
  status: 'OK',
  db: 'OK',
  environment: 'TEST',
  version: '0.1.0',
  checked_at: '2026-12-12T00:00:00Z',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('HealthPanel', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows OK state', async () => {
    fetchMock.mockResolvedValue(json(health))
    render(<HealthPanel />)
    expect(screen.getByText('확인 중…')).toBeInTheDocument()
    expect(await screen.findByText('정상')).toBeInTheDocument()
    expect(screen.getByText('테스트')).toBeInTheDocument()
    expect(screen.getByText('연결됨')).toBeInTheDocument()
    expect(screen.getByText(/2026\. 12\. 12\./)).toBeInTheDocument()
  })

  it('shows DEGRADED state', async () => {
    fetchMock.mockResolvedValue(json({ ...health, status: 'DEGRADED', db: 'FAILED' }, 503))
    render(<HealthPanel />)
    expect(await screen.findByText('일부 장애')).toBeInTheDocument()
    expect(
      screen.getByText('데이터베이스에 연결하지 못했습니다. 저장 기능을 사용할 수 없습니다.'),
    ).toBeInTheDocument()
    expect(screen.getByText('연결 실패')).toBeInTheDocument()
  })

  it('shows error then recovers on retry', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json({ code: 'INTERNAL', message: '서버 오류가 발생했습니다.', trace_id: 'tr-42', retryable: true }, 500),
      )
      .mockResolvedValueOnce(json(health))
    render(<HealthPanel />)
    expect(await screen.findByText('확인 실패')).toBeInTheDocument()
    expect(screen.getByText('서버 오류가 발생했습니다.')).toBeInTheDocument()
    expect(screen.getByText('추적 ID: tr-42')).toBeInTheDocument()
    expect(screen.queryByText('정상')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('정상')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('refetches from DEGRADED to OK via 다시 확인', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ ...health, status: 'DEGRADED', db: 'FAILED' }, 503))
      .mockResolvedValueOnce(json(health))
    render(<HealthPanel />)
    expect(await screen.findByText('일부 장애')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '다시 확인' }))
    expect(await screen.findByText('정상')).toBeInTheDocument()
    expect(screen.queryByText('일부 장애')).not.toBeInTheDocument()
  })
})

describe('App shell keeps /health reachable', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('A01-R03 /system/health stays reachable by path (no menu entry) and opens the server status panel inside the shell', async () => {
    installFakeApi(loggedInApi({ 'GET /health': { body: health } }))
    renderApp({ path: '/system/health' })
    expect(await screen.findByText('정상')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '서버 상태' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'AI Blog Workspace' })).toBeInTheDocument()
  })
})

describe('ErrorBoundary', () => {
  it('renders fallback when a child throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    function Boom(): never {
      throw new Error('boom')
    }
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByText('화면을 표시하지 못했습니다.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeInTheDocument()
    spy.mockRestore()
  })
})

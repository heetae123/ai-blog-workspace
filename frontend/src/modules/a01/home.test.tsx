import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeApi, loggedInApi, renderApp } from '../../test/harness'
import type { ModuleRegistration } from '../../app/registry/types'
import { a01 } from './register'
import { a10 } from '../a10/register'

const dashboardModule: ModuleRegistration = {
  id: 'a03',
  routes: [
    {
      id: 'a03.dashboard',
      path: '/dashboard',
      load: () => Promise.resolve({ default: () => <h1>시험용 대시보드</h1> }),
      layout: 'workspace',
      access: 'authenticated',
      roles: ['ADMIN', 'USER'],
      enabled: true,
    },
  ],
}

describe('A01 home', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('A01-R05 shows the registered dashboard page on / through the registry', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/', modules: [a01, a10, dashboardModule] })
    expect(await screen.findByRole('heading', { name: '시험용 대시보드' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '작업 공간' })).not.toBeInTheDocument()
  })

  it('A01-R05 falls back to the start screen when no dashboard is registered', async () => {
    installFakeApi(loggedInApi())
    renderApp({ path: '/', modules: [a01, a10] })
    expect(await screen.findByRole('heading', { name: '작업 공간' })).toBeInTheDocument()
  })
})

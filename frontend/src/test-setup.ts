import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

// Vitest globals are off, so RTL does not auto-register cleanup.
afterEach(() => cleanup())

// findBy*/waitFor default to 1 s, which lazy routes + React Query can exceed when the whole suite
// runs on a busy machine or CI runner. A wrong UI still fails, only later.
configure({ asyncUtilTimeout: 5000 })

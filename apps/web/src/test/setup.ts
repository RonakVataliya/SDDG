import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { resetDb } from '@/mocks/db'
import { server } from '@/mocks/node'

// Polyfill for Vitest 5 makeCompatBlob in Node 25 / jsdom environments where implSymbol is undefined
if (typeof Blob !== 'undefined') {
  Object.defineProperty(Blob.prototype, 'undefined', {
    get() {
      const g = globalThis as unknown as { Buffer?: { from: (s: string) => unknown } }
      return { _buffer: (this as { _buffer?: unknown })._buffer ?? (g.Buffer ? g.Buffer.from('') : new Uint8Array(0)) }
    },
    configurable: true,
  })
}

// The mock API answers after short timed delays, and the whole suite runs many files in parallel. The default
// 1 s wait for findBy/waitFor is too tight on a busy machine, so every test waits up to 5 s for the UI to settle.
configure({ asyncUtilTimeout: 5000 })

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
// The top bar's menu starts folded for a new device; most tests use what is in it, so they start with it open
// (app-layout.test.tsx covers the folded menu).
beforeEach(() => localStorage.setItem('sddg.menu', 'open'))
afterEach(() => {
  cleanup()
  server.resetHandlers()
  resetDb()
  localStorage.clear()
})
afterAll(() => server.close())

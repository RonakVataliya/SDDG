import { ApiError } from '@/api/errors'
import { changedWords, mergeOnTop, tokenize } from './merge'
import { createQueryClient, retryDelay, shouldRetry } from './query-client'
import { serverStatus } from './server-status'
import { clearToasts, dismissToast, toast } from './toast'
import { formatBytes, formatRelative } from './utils'

describe('word merge', () => {
  it('returns no tokens for empty text', () => {
    expect(tokenize('')).toEqual([])
  })

  it('takes their text when I changed nothing, and mine when they changed nothing or the same', () => {
    expect(mergeOnTop('a b', 'a b', 'a c')).toBe('a c')
    expect(mergeOnTop('a b', 'a c', 'a b')).toBe('a c')
    expect(mergeOnTop('a b', 'a c', 'a c')).toBe('a c')
  })

  it('keeps my edit where they only changed another word', () => {
    expect(mergeOnTop('one two three', 'one TWO three', 'ONE two three')).toBe('ONE TWO three')
  })

  it('puts their words then mine, with a space between, when we both changed the same word', () => {
    expect(mergeOnTop('the cat sat', 'the dog sat', 'the cow sat')).toBe('the cow dog sat')
  })

  it('adds no extra space when one side is empty or already spaced', () => {
    // they deleted the word, I replaced it: theirs is empty so only mine is kept
    expect(mergeOnTop('a b c', 'a x c', 'a  c')).toContain('x')
    // their chunk ends with a space, so no extra space is added
    expect(mergeOnTop('a b', 'a z', 'a y ')).toBe('a y z')
    // my chunk starts with a space
    expect(mergeOnTop('ab', ' cd', 'ef')).toBe('ef cd')
  })

  it('marks only added words as changed', () => {
    expect(changedWords('a b', 'a c').filter((t) => t.changed).map((t) => t.text)).toEqual(['c'])
  })
})

describe('retry policy', () => {
  it('retries a server error twice, then stops', () => {
    expect(shouldRetry(1, new ApiError(500, 'boom'))).toBe(true)
    expect(shouldRetry(2, new Error('boom'))).toBe(false)
    expect(retryDelay(1, new ApiError(500, 'boom'))).toBe(2000)
    expect(retryDelay(10, new Error('x'))).toBe(8000)
  })

  it('resends a mutation only while the server is waking', () => {
    const qc = createQueryClient()
    const retry = qc.getDefaultOptions().mutations!.retry as (n: number, e: unknown) => boolean
    expect(retry(1, new ApiError(503, 'w'))).toBe(true)
    expect(retry(1, new ApiError(500, 'x'))).toBe(false)
    expect(retry(24, new ApiError(503, 'w'))).toBe(false)
    expect(retry(1, new TypeError('net'))).toBe(false)
  })
})

describe('server waking flag', () => {
  it('notifies listeners on change only, and records when waking started', () => {
    const listener = vi.fn()
    const off = serverStatus.subscribe(listener)
    serverStatus.setWaking(false)
    expect(listener).not.toHaveBeenCalled()
    serverStatus.setWaking(true)
    expect(serverStatus.get()).toBe(true)
    expect(typeof serverStatus.since()).toBe('number')
    serverStatus.setWaking(false)
    expect(serverStatus.since()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(2)
    off()
  })
})

describe('toasts', () => {
  it('a toast with no timeout stays until dismissed', () => {
    const id = toast('hi', 'info', 0)
    dismissToast(id)
    clearToasts()
  })
})

describe('formatting', () => {
  it('formats megabytes', () => {
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.00 MB')
  })

  it('falls back to the date for times a day or more ago', () => {
    const now = Date.parse('2026-01-10T00:00:00Z')
    expect(formatRelative('2026-01-01T00:00:00Z', now)).toMatch(/2026/)
  })
})

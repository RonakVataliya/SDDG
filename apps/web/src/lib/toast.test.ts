import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearToasts, dismissToast, toast, useToasts } from './toast'

afterEach(() => {
  clearToasts()
  vi.useRealTimers()
})

describe('toast store', () => {
  it('shows a toast to subscribers and removes it by itself after the given time', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useToasts())
    act(() => {
      toast('Saved.', 'info', 1000)
    })
    expect(result.current).toMatchObject([{ message: 'Saved.', tone: 'info' }])
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(result.current).toEqual([])
  })

  it('keeps a toast with no timeout until it is dismissed', () => {
    const { result } = renderHook(() => useToasts())
    let id = 0
    act(() => {
      id = toast('Stays.', 'error', 0)
    })
    expect(result.current).toHaveLength(1)
    act(() => dismissToast(id))
    expect(result.current).toEqual([])
  })

  it('stops notifying a component once it unmounts', () => {
    const { result, unmount } = renderHook(() => useToasts())
    unmount()
    act(() => {
      toast('After unmount.')
    })
    // The unmounted hook keeps its last value: it was unsubscribed, so it did not re-render
    expect(result.current).toEqual([])
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { auth } from '@/features/auth/auth'
import { serverStatus } from '@/lib/server-status'
import { server } from '@/mocks/node'
import { api, unwrap } from './client'
import { ApiError, errorMessage } from './errors'
import {
  keys,
  useCreateCase,
  useCreateStory,
  useFlagAction,
  useMarkAllRead,
  useRemoveMember,
  useSaveLayout,
  useStylePreview,
  useTestDesign,
  useUpdateCriterion,
  useUpdateStatement,
} from './queries'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const API = 'http://localhost/api/v1'

afterEach(() => {
  vi.restoreAllMocks()
  serverStatus.setWaking(false)
})

describe('API client', () => {
  it('sends no Authorization header when nobody is signed in', async () => {
    let header: string | null = 'unset'
    server.use(http.get(`${API}/me`, ({ request }) => {
      header = request.headers.get('Authorization')
      return HttpResponse.json({ id: 'x', email: 'x', is_admin: false })
    }))
    await api.GET('/me')
    expect(header).toBeNull()
  })

  it('signs the user out when the server rejects their token', async () => {
    const out = vi.spyOn(auth, 'handleUnauthorized').mockResolvedValue()
    server.use(http.get(`${API}/me`, () => HttpResponse.json({ detail: 'expired' }, { status: 401 })))
    await api.GET('/me')
    expect(out).toHaveBeenCalled()
  })

  it('marks the server as waking when a request gets no answer, and clears it on the next answer', async () => {
    server.use(http.get(`${API}/me`, () => HttpResponse.error()))
    await expect(api.GET('/me')).rejects.toBeInstanceOf(TypeError)
    expect(serverStatus.get()).toBe(true)
    server.use(http.get(`${API}/me`, () => HttpResponse.json({ id: 'x', email: 'x', is_admin: false })))
    await api.GET('/me')
    expect(serverStatus.get()).toBe(false)
  })

  it('turns a non-Error failure into a network error', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue('socket hang up')
    await expect(api.GET('/me')).rejects.toThrow('Network error')
    expect(serverStatus.get()).toBe(true)
  })
})

describe('unwrap', () => {
  const failed = (status: number, error?: unknown) => unwrap(Promise.resolve({ error, response: new Response(null, { status }) }))

  it('uses the server message when there is one', async () => {
    await expect(failed(409, { detail: 'Name taken', code: 'duplicate_name' })).rejects.toMatchObject({
      status: 409, message: 'Name taken', code: 'duplicate_name',
    })
  })

  it('falls back to a message that fits the status', async () => {
    await expect(failed(404)).rejects.toThrow('Not found, or you do not have access to it.')
    await expect(failed(401)).rejects.toThrow('Your session has ended. Log in again.')
    await expect(failed(503)).rejects.toThrow('The server is starting.')
    await expect(failed(422, { detail: [{ msg: 'bad' }] })).rejects.toThrow('Request failed (422).')
  })
})

describe('error messages', () => {
  it('explains a waking server, otherwise uses the error text or the fallback', () => {
    expect(errorMessage(new ApiError(503, 'x'))).toMatch(/may still be starting/)
    expect(errorMessage(new Error(''))).toBe('Something went wrong. Try again.')
    expect(errorMessage('weird', 'Fallback')).toBe('Fallback')
  })
})

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const invalidated = vi.spyOn(qc, 'invalidateQueries')
  return { qc, wrapper, invalidated }
}
const keysOf = (spy: ReturnType<typeof setup>['invalidated']) => spy.mock.calls.map((c) => c[0]?.queryKey)

describe('query hooks', () => {
  beforeEach(() => {
    localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  })

  it('leaving a project drops it from the cache and refreshes the list', async () => {
    server.use(http.delete(`${API}/projects/:p/members/:m`, () => new HttpResponse(null, { status: 204 })))
    const { qc, wrapper, invalidated } = setup()
    qc.setQueryData(keys.project('pr_1'), { id: 'pr_1' })
    const { result } = renderHook(() => useRemoveMember('pr_1'), { wrapper })
    await act(() => result.current.mutateAsync({ userId: 'me', leaving: true }))
    expect(qc.getQueryData(keys.project('pr_1'))).toBeUndefined()
    expect(keysOf(invalidated)).toContainEqual(keys.projects)
  })

  it('a failed statement edit that is not a conflict leaves the list alone', async () => {
    server.use(http.patch(`${API}/projects/:p/statements/:s`, () => HttpResponse.json({ detail: 'Too long' }, { status: 422 })))
    const { wrapper, invalidated } = setup()
    const { result } = renderHook(() => useUpdateStatement('pr_1'), { wrapper })
    await expect(act(() => result.current.mutateAsync({ id: 'st_1', text: 'x' }))).rejects.toThrow('Too long')
    expect(invalidated).not.toHaveBeenCalled()
  })

  it('resolves and reopens flags', async () => {
    const hits: string[] = []
    server.use(
      http.post(`${API}/projects/:p/flags/:f/:action`, ({ params }) => {
        hits.push(params.action as string)
        return HttpResponse.json({ id: params.f })
      }),
    )
    const { wrapper } = setup()
    const { result } = renderHook(() => useFlagAction('pr_1'), { wrapper })
    await act(() => result.current.mutateAsync({ flagId: 'fl_1', kind: 'resolve' }))
    await act(() => result.current.mutateAsync({ flagId: 'fl_1', kind: 'reopen' }))
    expect(hits).toEqual(['resolve', 'reopen'])
  })

  it('previews a style as an image', async () => {
    server.use(http.post(`${API}/diagrams/:d/preview`, () => new HttpResponse(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })))
    const { wrapper } = setup()
    const { result } = renderHook(() => useStylePreview('dg_1', { theme: 'mono' } as never), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data?.size).toBe(4)
  })

  it('asks for no test design until a requirement is picked', () => {
    const { qc, wrapper } = setup()
    const { result } = renderHook(() => useTestDesign('pr_1', null), { wrapper })
    expect(result.current.fetchStatus).toBe('idle')
    expect(qc.getQueryCache().find({ queryKey: keys.testDesign('pr_1', 'none') })).toBeDefined()
  })

  it('saving an acceptance criterion refreshes that requirement’s test design', async () => {
    server.use(http.patch(`${API}/projects/:p/tests/criteria/:c`, () => HttpResponse.json({ id: 'c1' })))
    const { wrapper, invalidated } = setup()
    const { result } = renderHook(() => useUpdateCriterion('pr_1', 'st_1'), { wrapper })
    await act(() => result.current.mutateAsync({ criterionId: 'c1', given: 'g', when: 'w', then: 't' }))
    expect(keysOf(invalidated)).toContainEqual(keys.testDesign('pr_1', 'st_1'))
  })

  it('adding a test case by hand refreshes the tests', async () => {
    server.use(http.post(`${API}/projects/:p/tests/cases`, () => HttpResponse.json({ id: 'tc_1' }, { status: 201 })))
    const { wrapper, invalidated } = setup()
    const { result } = renderHook(() => useCreateCase('pr_1'), { wrapper })
    await act(() => result.current.mutateAsync({ statement_id: 'st_1', title: 'Manual' } as never))
    expect(keysOf(invalidated)).toContainEqual(keys.tests('pr_1'))
  })

  it('marking every notification read refreshes the bell', async () => {
    server.use(http.post(`${API}/notifications/read-all`, () => new HttpResponse(null, { status: 204 })))
    const { wrapper, invalidated } = setup()
    const { result } = renderHook(() => useMarkAllRead(), { wrapper })
    await act(() => result.current.mutateAsync())
    expect(keysOf(invalidated)).toContainEqual(keys.notifications)
  })

  it('adding a story refreshes the backlog', async () => {
    server.use(http.post(`${API}/projects/:p/stories`, () => HttpResponse.json({ id: 'us_1' }, { status: 201 })))
    const { wrapper, invalidated } = setup()
    const { result } = renderHook(() => useCreateStory('pr_1'), { wrapper })
    await act(() => result.current.mutateAsync({ role: 'r', goal: 'g', reason: 'x', statement_ids: ['st_1'] } as never))
    expect(keysOf(invalidated)).toContainEqual(keys.stories('pr_1'))
  })

  it('saving moved elements caches the new version and refreshes the diagram list', async () => {
    server.use(http.post(`${API}/diagrams/:d/layout`, () => HttpResponse.json({ id: 'dg_2', project_id: 'pr_1' }, { status: 201 })))
    const { qc, wrapper, invalidated } = setup()
    const { result } = renderHook(() => useSaveLayout('pr_1'), { wrapper })
    await act(() => result.current.mutateAsync({ diagramId: 'dg_1', positions: { a: [1, 2] } as never }))
    expect(qc.getQueryData(keys.diagram('dg_2'))).toMatchObject({ id: 'dg_2' })
    expect(keysOf(invalidated)).toEqual(expect.arrayContaining([keys.diagrams('pr_1'), keys.project('pr_1')]))
  })
})

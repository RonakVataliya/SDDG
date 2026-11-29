import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import type { Project, Schemas } from '@/api/client'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

type Comment = Schemas['Comment']
import { server } from '@/mocks/node'
import { CommentsButton, nameOf } from './comments-panel'

beforeAll(() => {
  // jsdom has no ResizeObserver (the Radix Checkbox measures itself).
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const comment = (over: Partial<Comment>): Comment => ({
  id: 'c1', target_type: 'project', target_id: 'pr_1', target_label: 'Project', body: 'Hello', is_issue_report: false,
  status: 'open', author: { id: 'u2', email: 'priya@sddg.test' }, resolved_by: null, resolved_at: null,
  created_at: new Date().toISOString(), ...over,
})

function setup(comments: Comment[] | null, members: unknown[] = []) {
  server.use(
    http.get('*/projects/:p/comments', () =>
      comments ? HttpResponse.json(comments) : HttpResponse.json({ detail: 'Comments offline' }, { status: 500 }),
    ),
    http.get('*/projects/:p/members', () => HttpResponse.json(members)),
  )
  const project = { id: 'pr_1', name: 'Library', role: 'editor' } as Project
  const router = createMemoryRouter([
    {
      element: <Outlet context={{ project }} />,
      children: [{ path: '/', element: <CommentsButton projectId="pr_1" target={{ type: 'project', id: 'pr_1', label: 'Project' }} /> }],
    },
  ])
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

async function open() {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /Comments on Project/ }))
  return { user, panel: await screen.findByRole('dialog', { name: 'Comments Project' }) }
}

describe('author names', () => {
  it('falls back to "Someone" with no usable email', () => {
    expect(nameOf(null)).toBe('Someone')
    expect(nameOf('@sddg.test')).toBe('Someone')
    expect(nameOf('priya@sddg.test')).toBe('Priya')
  })
})

describe('comments panel without requirement text', () => {
  it('describes the panel for screen readers, and shows a thread load error', async () => {
    setup(null)
    const { panel } = await open()
    expect(within(panel).getByText('Comments on Project')).toHaveClass('sr-only')
    expect(await within(panel).findByText('Comments offline')).toBeInTheDocument()
  })

  it('shows who resolved a thread, or "someone"', async () => {
    setup([
      comment({ id: 'a', status: 'resolved', resolved_by: 'Dev', body: 'One' }),
      comment({ id: 'b', status: 'resolved', body: 'Two' }),
    ])
    const { panel } = await open()
    expect(await within(panel).findByText(/Resolved by Dev/)).toBeInTheDocument()
    expect(within(panel).getByText(/Resolved by someone/)).toBeInTheDocument()
  })

  it('explains a failed resolve', async () => {
    setup([comment({})])
    server.use(http.post('*/projects/:p/comments/:c/resolve', () => HttpResponse.json({ detail: 'Already resolved.' }, { status: 409 })))
    const { user, panel } = await open()
    await user.click(await within(panel).findByRole('button', { name: 'Resolve' }))
    expect(await within(panel).findByText('Already resolved.')).toBeInTheDocument()
  })
})

describe('comment form', () => {
  it('will not post an empty or over-long comment', async () => {
    setup([])
    const posted = vi.fn()
    server.use(http.post('*/projects/:p/comments', () => {
      posted()
      return HttpResponse.json(comment({}), { status: 201 })
    }))
    const { panel } = await open()
    const box = within(panel).getByLabelText('Comment')
    fireEvent.submit(box.closest('form')!)
    fireEvent.change(box, { target: { value: 'x'.repeat(2001) } })
    expect(within(panel).getByText('A comment can be at most 2000 characters.')).toBeInTheDocument()
    fireEvent.submit(box.closest('form')!)
    expect(posted).not.toHaveBeenCalled()
  })

  it('sends an issue report when the box is ticked, and marks it in the thread', async () => {
    let body: Record<string, unknown> = {}
    setup([comment({ id: 'old', is_issue_report: true, body: 'Earlier report' })])
    server.use(http.post('*/projects/:p/comments', async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>
      return HttpResponse.json(comment({ id: 'new' }), { status: 201 })
    }))
    const { user, panel } = await open()
    expect(await within(panel).findByText('Issue report')).toBeInTheDocument()
    await user.type(within(panel).getByLabelText('Comment'), 'Wrong limit')
    await user.click(within(panel).getByRole('checkbox', { name: 'Send as an issue report' }))
    await user.click(within(panel).getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(body).toMatchObject({ body: 'Wrong limit', is_issue_report: true }))
    await waitFor(() => expect(within(panel).getByLabelText('Comment')).toHaveValue(''))
    expect(within(panel).getByRole('checkbox', { name: 'Send as an issue report' })).not.toBeChecked()
  })

  it('keeps the text and shows the error when posting fails', async () => {
    setup([])
    server.use(http.post('*/projects/:p/comments', () => HttpResponse.json({ detail: 'Project is archived.' }, { status: 409 })))
    const { user, panel } = await open()
    await user.type(within(panel).getByLabelText('Comment'), 'Please check')
    await user.click(within(panel).getByRole('button', { name: 'Post' }))
    expect(await within(panel).findByText('Project is archived.')).toBeInTheDocument()
    expect(within(panel).getByLabelText('Comment')).toHaveValue('Please check')
  })

  it('if the caret position is unknown, a picked mention replaces the @word at the end', async () => {
    setup([], [{ user_id: 'u2', email: 'priya@sddg.test', role: 'editor', joined_at: null, is_creator: false, is_you: false }])
    const { user, panel } = await open()
    const box = within(panel).getByLabelText('Comment') as HTMLTextAreaElement
    await user.type(box, 'Ask @pr')
    const option = await within(panel).findByRole('option', { name: /Priya/ })
    Object.defineProperty(box, 'selectionStart', { configurable: true, get: () => null })
    fireEvent.click(option)
    expect(box).toHaveValue('Ask @Priya ')
  })
})

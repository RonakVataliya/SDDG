import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter, RouterProvider } from 'react-router'
import type { ServerNotification } from '@/api/client'
import { server } from '@/mocks/node'
import { NotificationBell } from './notification-bell'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const note = (over: Partial<ServerNotification>): ServerNotification => ({
  id: 'n', type: 'mention', payload: {}, read_at: null, created_at: new Date().toISOString(),
  project: { id: 'pr_1', name: 'Library' }, from_user: { id: 'u', email: 'priya.shah@sddg.test' }, invitation: null, ...over,
})
const inv = (over: Partial<NonNullable<ServerNotification['invitation']>>) => ({
  id: 'inv_1', role: 'editor' as const, email: 'meera@sddg.test', status: 'open' as const, expires_at: new Date().toISOString(), ...over,
})

function setup(items: ServerNotification[], count = items.filter((n) => !n.read_at).length) {
  const calls: string[] = []
  server.use(
    http.get('*/notifications/unread-count', () => HttpResponse.json({ count })),
    http.get('*/notifications', () => HttpResponse.json({ unread_count: count, items })),
    http.post('*/notifications/read-all', () => {
      calls.push('read-all')
      return new HttpResponse(null, { status: 204 })
    }),
    http.post('*/notifications/:id/read', ({ params }) => {
      calls.push(`read ${params.id}`)
      return HttpResponse.json({})
    }),
  )
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const router = createMemoryRouter([{ path: '*', element: <NotificationBell /> }], { initialEntries: ['/projects'] })
  render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { calls, router }
}

async function openBell(name: string | RegExp = /Notifications/) {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name }))
  return { user, menu: await screen.findByRole('menu') }
}

describe('notification lines and links', () => {
  it('words each kind of notification and links to the right place', async () => {
    setup([
      note({ id: 'a1', type: 'admin_invited', project: null, invitation: inv({ role: 'owner' }) }),
      note({ id: 'a2', type: 'admin_invited', from_user: null, invitation: null }),
      note({ id: 'm1', payload: { project_id: 'pr_1', target: 'Use Case v3', target_type: 'diagram' } }),
      note({ id: 'm2', payload: { project_id: 'pr_1', target_type: 'statement' } }),
      note({ id: 'g1', type: 'generation_ready', payload: { project_id: 'pr_1' }, read_at: new Date().toISOString() }),
      note({ id: 'i1', type: 'invitation', invitation: inv({ role: 'viewer', status: 'accepted' }), read_at: new Date().toISOString() }),
      note({ id: 'i2', type: 'invitation', invitation: inv({ status: 'expired' }), read_at: new Date().toISOString() }),
    ])
    const { menu } = await openBell('Notifications, 4 unread')
    const m = within(menu)
    expect(await m.findByText('Priya Shah (administrator) invited meera@sddg.test to a project')).toBeInTheDocument()
    expect(m.getByText('Owner')).toBeInTheDocument()
    expect(m.getByText('Someone (administrator) invited someone to Library')).toBeInTheDocument()
    expect(m.getByText('Priya Shah mentioned you on Use Case v3 in Library')).toBeInTheDocument()
    expect(m.getByText('Priya Shah mentioned you in Library')).toBeInTheDocument()
    expect(m.getByText('Your diagram is ready in Library')).toBeInTheDocument()
    expect(m.getByText('Viewer')).toBeInTheDocument()
    expect(m.getByText('· Accepted')).toBeInTheDocument()
    expect(m.getByText('· Expired')).toBeInTheDocument()

    const links = m.getAllByRole('link')
    expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Open project', '/projects/pr_1'],
      ['View requirement', '/projects/pr_1/review'],
      ['Open project', '/projects/pr_1/generate'],
    ])
  })

  it('following a link from a read notification does not mark it again, and closes the list', async () => {
    const { calls, router } = setup([note({ id: 'g1', type: 'generation_ready', payload: { project_id: 'pr_1' }, read_at: new Date().toISOString() })])
    const { user, menu } = await openBell('Notifications')
    await user.click(await within(menu).findByRole('link', { name: 'Open project' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/generate'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(calls).toEqual([])
  })
})

describe('notification actions', () => {
  it('marks one notification read, or all of them', async () => {
    const { calls } = setup([note({ id: 'm1' })])
    const { user, menu } = await openBell('Notifications, 1 unread')
    await user.click(await within(menu).findByRole('button', { name: 'Mark as read' }))
    await user.click(within(menu).getByRole('button', { name: 'Mark all read' }))
    await waitFor(() => expect(calls).toEqual(['read m1', 'read-all']))
  })

  it('caps the badge at 9+', async () => {
    setup([], 12)
    expect(await screen.findByRole('button', { name: 'Notifications, 12 unread' })).toHaveTextContent('9+')
  })

  it('keeps the list open with the reason when an invitation cannot be accepted', async () => {
    setup([note({ id: 'i1', type: 'invitation', invitation: inv({ role: 'editor' }) })])
    server.use(http.post('*/invitations/:id/accept', () => HttpResponse.json({ detail: 'This invitation has expired.' }, { status: 410 })))
    const { user, menu } = await openBell('Notifications, 1 unread')
    expect(within(menu).getByText('Editor')).toBeInTheDocument()
    await user.click(await within(menu).findByRole('button', { name: 'Accept' }))
    expect(await within(menu).findByRole('alert')).toHaveTextContent('This invitation has expired.')
  })

  it('says when the list cannot load', async () => {
    setup([])
    server.use(http.get('*/notifications', () => HttpResponse.json({ detail: 'Inbox offline' }, { status: 500 })))
    const { menu } = await openBell('Notifications')
    expect(await within(menu).findByRole('alert')).toHaveTextContent('Inbox offline')
  })
})

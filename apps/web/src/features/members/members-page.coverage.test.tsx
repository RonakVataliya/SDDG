import { configure, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { Member } from '@/api/client'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const member = (over: Partial<Member>): Member => ({
  user_id: 'u', email: null, role: 'viewer', joined_at: null, is_creator: false, is_you: false, ...over,
})
const team = [
  member({ user_id: 'me', email: 'dev@sddg.test', role: 'owner', is_creator: true, is_you: true }),
  member({ user_id: 'svc-42' }),
]

describe('members page: people without an email, leaving, and errors', () => {
  it('shows the id of a member with no email, and a dash when the join date is unknown', async () => {
    seedProject()
    server.use(http.get('*/projects/:p/members', () => HttpResponse.json(team)))
    renderApp('/projects/pr_1/members')
    const row = await screen.findByRole('row', { name: /svc-42/ })
    expect(within(row).getByLabelText('Role for svc-42')).toHaveValue('viewer')
    expect(within(row).getByText('—')).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Remove svc-42' })).toBeInTheDocument()
  })

  it('removing someone can be cancelled with Escape, and a failure is explained', async () => {
    seedProject()
    server.use(
      http.get('*/projects/:p/members', () => HttpResponse.json(team)),
      http.delete('*/projects/:p/members/:m', () => HttpResponse.json({ detail: 'Not allowed.' }, { status: 403 })),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/members')
    await user.click(await screen.findByRole('button', { name: 'Remove svc-42' }))
    expect(screen.getByRole('heading', { name: 'Remove svc-42?' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remove svc-42' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText("Couldn't remove")).toBeInTheDocument()
    expect(screen.getByText('Not allowed.')).toBeInTheDocument()
  })

  it('leaving asks first, explains a refusal, and on success returns to the projects list', async () => {
    seedProject()
    let refuse = true
    server.use(
      http.get('*/projects/:p/members', () => HttpResponse.json(team)),
      http.delete('*/projects/:p/members/:m', () =>
        refuse ? HttpResponse.json({ detail: 'You are the last Owner.' }, { status: 409 }) : new HttpResponse(null, { status: 204 }),
      ),
    )
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/members')
    await user.click(await screen.findByRole('button', { name: 'Leave project' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Leave Library system?' })).toBeInTheDocument()
    expect(within(dialog).getByText(/You lose access straight away/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Leave project' }))
    expect(await within(dialog).findByText("Couldn't leave")).toBeInTheDocument()

    refuse = false
    await user.click(within(dialog).getByRole('button', { name: 'Leave project' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  })

  it('says when the members cannot load', async () => {
    seedProject()
    server.use(http.get('*/projects/:p/members', () => HttpResponse.json({ detail: 'Members service down' }, { status: 500 })))
    renderApp('/projects/pr_1/members')
    expect(await screen.findByText("Couldn't load the members")).toBeInTheDocument()
    expect(screen.getByText('Members service down')).toBeInTheDocument()
  })
})

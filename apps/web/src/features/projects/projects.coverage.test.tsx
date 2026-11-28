import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { Project } from '@/api/client'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const at = new Date().toISOString()
const project = (over: Partial<Project>): Project =>
  ({
    id: 'p', name: 'P', role: 'owner', created_at: at, updated_at: at, statement_count: 1, diagram_count: 0,
    confirmed: false, confirmed_at: null, extraction: null, open_flag_count: 0, archived_at: null, client_name: null, ...over,
  }) as Project

describe('projects list', () => {
  it('shows open flag counts and failed extractions, and filters by stage', async () => {
    server.use(http.get('*/projects', () => HttpResponse.json([
      project({ id: 'a', name: 'Flagged', open_flag_count: 2 }),
      project({ id: 'b', name: 'Broken', statement_count: 0, extraction: { status: 'failed' } as Project['extraction'] }),
    ])))
    const user = userEvent.setup()
    renderApp('/projects')
    const flagged = (await screen.findByText('Flagged')).closest('a')!
    expect(within(flagged).getByText('· 2 open flags')).toBeInTheDocument()
    const broken = screen.getByText('Broken').closest('a')!
    expect(within(broken).getByText('Failed')).toBeInTheDocument()
    expect(within(broken).getByText('Finding requirements failed')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /In progress/ }))
    expect(screen.queryByText('Flagged')).not.toBeInTheDocument()
    expect(screen.getByText('Broken')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Needs review/ }))
    expect(screen.getByText('Flagged')).toBeInTheDocument()
  })

  it('offers to try again when the list cannot load', async () => {
    let fail = true
    server.use(http.get('*/projects', () => (fail ? HttpResponse.json({ detail: 'DB asleep' }, { status: 500 }) : HttpResponse.json([]))))
    const user = userEvent.setup()
    renderApp('/projects')
    expect(await screen.findByText("Couldn't load your projects")).toBeInTheDocument()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No projects yet')).toBeInTheDocument()
  })
})

describe('new project dialog', () => {
  async function openDialog() {
    seedProject()
    const user = userEvent.setup()
    renderApp('/projects')
    await user.click((await screen.findAllByRole('button', { name: /new project/i }))[0])
    return { user, dialog: screen.getByRole('dialog') }
  }

  it('flags a name over 100 characters and will not submit it', async () => {
    const { dialog } = await openDialog()
    const name = within(dialog).getByLabelText('Project name')
    fireEvent.change(name, { target: { value: 'x'.repeat(101) } })
    expect(within(dialog).getByText('101/100 characters')).toHaveClass('text-danger')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    fireEvent.submit(name.closest('form')!)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('sends the client details, and clears a server error when the contact is edited', async () => {
    let body: Record<string, unknown> = {}
    server.use(http.post('*/projects', async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({ detail: 'Contact email is not valid.' }, { status: 422 }) // the server is stricter than the browser
    }))
    const { user, dialog } = await openDialog()
    await user.type(within(dialog).getByLabelText('Project name'), 'Shop')
    await user.type(within(dialog).getByLabelText(/Client name/), 'Acme Retail')
    await user.type(within(dialog).getByLabelText(/Client contact email/), 'sales@acme.test')
    await user.click(within(dialog).getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(body).toEqual({ name: 'Shop', client_name: 'Acme Retail', contact_email: 'sales@acme.test' }))
    expect(await within(dialog).findByText('Contact email is not valid.')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(/Client contact email/), 'x')
    expect(within(dialog).queryByText('Contact email is not valid.')).not.toBeInTheDocument()
  })

  it('Cancel closes; Escape closes and clears what was typed', async () => {
    const { user, dialog } = await openDialog()
    await user.type(within(dialog).getByLabelText('Project name'), 'Draft')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /new project/i })[0])
    await user.type(screen.getByLabelText('Project name'), ' more')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: /new project/i })[0])
    expect(screen.getByLabelText('Project name')).toHaveValue('')
  })
})

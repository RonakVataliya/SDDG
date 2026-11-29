import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { getDb, save } from '@/mocks/db'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const refuse = (detail: string) => () => HttpResponse.json({ detail }, { status: 409 })

describe('project settings: failures and no-ops', () => {
  it('does nothing when the name is unchanged, and explains a refused rename', async () => {
    seedProject()
    const sent = vi.fn()
    server.use(http.patch('*/projects/:p', () => {
      sent()
      return refuse('You already have a project with this name.')()
    }))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/settings')
    const name = await screen.findByLabelText('Project name')
    fireEvent.submit(name.closest('form')!)
    expect(sent).not.toHaveBeenCalled()

    await user.type(name, ' 2')
    await user.click(screen.getByRole('button', { name: 'Rename' }))
    expect(await screen.findByText('You already have a project with this name.')).toBeInTheDocument()
  })

  it('explains a refused client save and a refused archive', async () => {
    seedProject()
    server.use(
      http.patch('*/projects/:p/client', refuse('Contact e-mail is not valid.')),
      http.post('*/projects/:p/archive', refuse('Cannot archive while a job runs.')),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/settings')
    await user.click(await screen.findByRole('button', { name: 'Save client' }))
    expect(await screen.findByText('Contact e-mail is not valid.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Archive project' }))
    expect(await screen.findByText('Cannot archive while a job runs.')).toBeInTheDocument()
  })

  it('an archived project with no recorded archiver just shows the date', async () => {
    seedProject()
    getDb().projects[0].archived_at = new Date().toISOString()
    getDb().projects[0].archived_by = null
    save()
    renderApp('/projects/pr_1/settings')
    expect(await screen.findByText(/^Archived .+\d{4}\.$/)).toBeInTheDocument()
  })

  it('delete: a wrong name is not sent, Escape and Cancel close and clear, and a refusal is explained', async () => {
    seedProject()
    server.use(http.delete('*/projects/:p', refuse('Only an Owner can delete the project.')))
    const user = userEvent.setup()
    renderApp('/projects/pr_1/settings')
    await user.click(await screen.findByRole('button', { name: 'Delete project…' }))
    let dialog = screen.getByRole('dialog')
    const field = within(dialog).getByLabelText('Type the project name to confirm')
    await user.type(field, 'Wrong')
    fireEvent.submit(field.closest('form')!)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Delete project…' }))
    dialog = screen.getByRole('dialog')
    expect(within(dialog).getByLabelText('Type the project name to confirm')).toHaveValue('')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete project…' }))
    dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('Type the project name to confirm'), 'Library system')
    await user.click(within(dialog).getByRole('button', { name: 'Delete project' }))
    expect(await within(dialog).findByText('Only an Owner can delete the project.')).toBeInTheDocument()
  })
})

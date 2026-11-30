/** The top bar: the project's name and areas in one row; the account, appearance and notifications folded behind one
 *  button (remembered per device); and the Diagrams area that opens the viewer. */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedDiagram, seedProject } from '@/test/seed'
import { MENU_KEY } from './app-layout'

describe('the top bar menu', () => {
  it('starts folded on a new device, says when there is something unread, and remembers being opened', async () => {
    localStorage.removeItem(MENU_KEY)
    server.use(http.get('http://localhost/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 2 })))
    const user = userEvent.setup()
    renderApp('/projects')
    const show = await screen.findByRole('button', { name: 'Show menu, 2 unread notifications' })
    expect(show).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /Account/ })).not.toBeInTheDocument()

    await user.click(show)
    const hide = screen.getByRole('button', { name: 'Hide menu' })
    expect(hide).toHaveAttribute('aria-controls', 'app-menu')
    expect(screen.getByRole('button', { name: /Account/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Notifications, 2 unread' })).toBeInTheDocument()
    expect(localStorage.getItem(MENU_KEY)).toBe('open')

    await user.click(hide)
    expect(localStorage.getItem(MENU_KEY)).toBe('closed')
    expect(await screen.findByRole('button', { name: 'Show menu, 2 unread notifications' })).toBeInTheDocument()
  })

  it('says just "Show menu" with nothing unread', async () => {
    localStorage.removeItem(MENU_KEY)
    server.use(http.get('http://localhost/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 })))
    renderApp('/projects')
    expect(await screen.findByRole('button', { name: 'Show menu' })).toBeInTheDocument()
  })
})

describe('the project bar', () => {
  it('shows the project with its areas; Diagrams is locked until there is one', async () => {
    seedProject({ confirmed: true })
    renderApp('/projects/pr_1/generate')
    expect(await screen.findByRole('heading', { level: 1, name: 'Library system' })).toBeInTheDocument()
    const areas = screen.getByRole('navigation', { name: 'Project areas' })
    expect(within(areas).getByText('Diagrams').closest('[aria-disabled]')).toHaveAttribute('title', 'No diagrams yet')
    expect(within(areas).getByRole('link', { name: 'Backlog' })).toHaveAttribute('href', '/projects/pr_1/backlog')
  })

  it('Diagrams opens the newest diagram in the viewer', async () => {
    seedDiagram()
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/generate')
    await user.click(await within(await screen.findByRole('navigation', { name: 'Project areas' })).findByRole('link', { name: 'Diagrams' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/diagrams/dg_1'))
  })

  it('/diagrams with none yet goes to Analysis', async () => {
    seedProject({ confirmed: true })
    const { router } = renderApp('/projects/pr_1/diagrams')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/pr_1/generate'))
  })
})

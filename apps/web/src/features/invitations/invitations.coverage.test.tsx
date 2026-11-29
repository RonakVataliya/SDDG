import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import type { Invitation } from '@/api/client'
import { Toaster } from '@/components/ui/toaster'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { InviteDialog } from './invite-dialog'
import { PendingInvitations } from './pending-invitations'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const DAY = 86_400_000
const invitation = (over: Partial<Invitation>): Invitation => ({
  id: 'inv_1', project_id: 'pr_1', email: 'meera@sddg.test', role: 'editor',
  invited_by: { id: 'u', email: 'ronak.vataliya@sddg.test' }, created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 7 * DAY).toISOString(), token: 'tok_1', ...over,
})

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      {children}
      <Toaster />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('invitation link page', () => {
  it('without a token goes back to the projects list', async () => {
    const { router } = renderApp('/invite')
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  })
})

describe('invite dialog', () => {
  function open() {
    wrap(<InviteDialog projectId="pr_1" projectName="Library" trigger={<button type="button">Invite</button>} />)
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    return screen.getByRole('dialog')
  }

  it('does not send a blank address', () => {
    const sent = vi.fn()
    server.use(http.post('*/projects/:p/invitations', () => {
      sent()
      return HttpResponse.json({})
    }))
    const dialog = open()
    fireEvent.change(within(dialog).getByLabelText('Email address'), { target: { value: '   ' } })
    fireEvent.submit(within(dialog).getByLabelText('Email address').closest('form')!)
    expect(sent).not.toHaveBeenCalled()
  })

  it('sends once even if submitted twice, and clears the error as the address is edited', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let calls = 0
    server.use(http.post('*/projects/:p/invitations', async () => {
      calls++
      await gate
      return HttpResponse.json({ detail: 'Already a member.' }, { status: 409 })
    }))
    const dialog = open()
    const email = within(dialog).getByLabelText('Email address')
    fireEvent.change(email, { target: { value: 'meera@sddg.test' } })
    const form = email.closest('form')!
    fireEvent.submit(form)
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Send invite/ })).toBeDisabled())
    fireEvent.submit(form)
    release()
    expect(await within(dialog).findByText('Already a member.')).toBeInTheDocument()
    expect(calls).toBe(1)
    fireEvent.change(email, { target: { value: 'meera2@sddg.test' } })
    expect(within(dialog).queryByText('Already a member.')).not.toBeInTheDocument()
    expect(email).not.toHaveAttribute('aria-invalid')
  })

  it('Cancel closes and clears the form', async () => {
    const user = userEvent.setup()
    const dialog = open()
    await user.type(within(dialog).getByLabelText('Email address'), 'x@y.z')
    await user.click(within(dialog).getByRole('radio', { name: 'Owner' }))
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Invite' }))
    expect(within(screen.getByRole('dialog')).getByLabelText('Email address')).toHaveValue('')
    expect(within(screen.getByRole('dialog')).getByRole('radio', { name: 'Viewer' })).toHaveAttribute('aria-checked', 'true')
  })
})

describe('pending invitations', () => {
  const list = (items: Invitation[]) => server.use(http.get('*/projects/:p/invitations', () => HttpResponse.json(items)))

  it('shows how long each invitation has left and its role', async () => {
    list([
      invitation({ id: 'a', role: 'owner', expires_at: new Date(Date.now() + DAY - 60_000).toISOString() }),
      invitation({ id: 'b', role: 'viewer', email: 'k@sddg.test', expires_at: new Date(Date.now() - 1000).toISOString() }),
    ])
    wrap(<PendingInvitations projectId="pr_1" canManage={false} />)
    expect(await screen.findByText('Expires in 1 day')).toBeInTheDocument()
    expect(screen.getByText('Expires today')).toBeInTheDocument()
    expect(screen.getByText('Owner')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument()
  })

  it('says when the invitations cannot load', async () => {
    server.use(http.get('*/projects/:p/invitations', () => HttpResponse.json({ detail: 'Nope' }, { status: 500 })))
    wrap(<PendingInvitations projectId="pr_1" canManage />)
    expect(await screen.findByText("Couldn't load the invitations")).toBeInTheDocument()
  })

  it('copies an invitation link, shows Copied for two seconds, and keeps a later copy marked', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    list([invitation({ id: 'a', token: 'tok a' }), invitation({ id: 'b', email: 'k@sddg.test', token: 'tok_b' })])
    wrap(<PendingInvitations projectId="pr_1" canManage />)
    const [first, second] = await screen.findAllByRole('button', { name: /Copy link/ })

    vi.useFakeTimers()
    await act(async () => fireEvent.click(first))
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/invite?token=tok%20a`)
    expect(first).toHaveTextContent('Copied')
    await act(async () => vi.advanceTimersByTime(1000))
    await act(async () => fireEvent.click(second))
    expect(first).toHaveTextContent('Copy link')
    expect(second).toHaveTextContent('Copied')
    // The first copy's timer runs out while the second is still shown: the second stays marked.
    await act(async () => vi.advanceTimersByTime(1000))
    expect(second).toHaveTextContent('Copied')
    await act(async () => vi.advanceTimersByTime(1000))
    expect(second).toHaveTextContent('Copy link')
  })

  it('explains when the browser refuses to copy', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) } })
    list([invitation({})])
    wrap(<PendingInvitations projectId="pr_1" canManage />)
    fireEvent.click(await screen.findByRole('button', { name: /Copy link/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not copy the link. Copy it from the address bar instead.')
  })

  it('shows why a revoke failed', async () => {
    list([invitation({})])
    server.use(http.delete('*/projects/:p/invitations/:id', () => HttpResponse.json({ detail: 'Already accepted.' }, { status: 409 })))
    wrap(<PendingInvitations projectId="pr_1" canManage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText('Already accepted.')).toBeInTheDocument()
  })
})

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'
import { ConsentDialog } from './consent-dialog'
import { aiSection, sections } from './policy'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const consentLine = /You agreed to this section/

describe('privacy policy page', () => {
  it('can be read without logging in, with every section listed', async () => {
    renderApp('/privacy', { signedIn: false })
    expect(await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(sections.length)
    expect(screen.getByRole('link', { name: new RegExp(aiSection.heading) })).toHaveAttribute('href', `#${aiSection.id}`)
    expect(screen.queryByText(consentLine)).not.toBeInTheDocument()
  })

  it('tells a signed-in user when they agreed to the AI section', async () => {
    seedProject({ consent: true })
    renderApp('/privacy')
    expect(await screen.findByText(consentLine)).toBeInTheDocument()
  })

  it('says nothing about consent if the user has not agreed, or no date is recorded', async () => {
    renderApp('/privacy')
    expect(await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(consentLine)).not.toBeInTheDocument())
  })

  it('shows no consent line when the record has no date', async () => {
    let asked = false
    server.use(http.get('*/me/consent', () => {
      asked = true
      return HttpResponse.json({ consented: true, policy_version: 'x', consented_at: null, current_policy_version: 'x' })
    }))
    renderApp('/privacy')
    await waitFor(() => expect(asked).toBe(true))
    expect(screen.queryByText(consentLine)).not.toBeInTheDocument()
  })
})

describe('AI consent dialog', () => {
  function Harness({ onConsented, renewal = true }: { onConsented: () => void; renewal?: boolean }) {
    const [open, setOpen] = useState(true)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>reopen</button>
        <ConsentDialog open={open} onOpenChange={setOpen} onConsented={onConsented} renewal={renewal} />
      </>
    )
  }
  function setup(renewal = true) {
    const onConsented = vi.fn()
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Harness onConsented={onConsented} renewal={renewal} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return { onConsented, user: userEvent.setup() }
  }

  it('closing it with Escape forgets the tick', async () => {
    const { user } = setup()
    expect(screen.getByRole('heading', { name: 'Our AI processing terms changed' })).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox'))
    expect(screen.getByRole('checkbox')).toBeChecked()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'reopen' }))
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('shows why consent could not be saved, and does not go on', async () => {
    server.use(http.post('*/me/consent', () => HttpResponse.json({ detail: 'Policy version is out of date.' }, { status: 409 })))
    const { user, onConsented } = setup()
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Agree and extract' }))
    expect(await screen.findByText("Couldn't record your consent")).toBeInTheDocument()
    expect(screen.getByText('Policy version is out of date.')).toBeInTheDocument()
    expect(onConsented).not.toHaveBeenCalled()
  })

  it('first-time wording, and "Don\'t send" closes without saving', async () => {
    const { user, onConsented } = setup(false)
    expect(screen.getByRole('heading', { name: 'Before we send your text to the AI' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Don.t send/ }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onConsented).not.toHaveBeenCalled()
  })

  it('records consent, closes, and goes on', async () => {
    localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
    const { user, onConsented } = setup()
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Agree and extract' }))
    await waitFor(() => expect(onConsented).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

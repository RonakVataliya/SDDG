import { configure, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { AdminSettings, AdminUser, Schemas } from '@/api/client'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

type AdminFeedback = Schemas['AdminFeedback']
import { makeAdmin, MOCK_SETTINGS, MOCK_USAGE, resetAdminMock } from '@/mocks/admin'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'

beforeEach(() => makeAdmin('dev@sddg.test'))
afterEach(resetAdminMock)

const boom = (detail: string) => () => HttpResponse.json({ detail }, { status: 500 })
const ok = (body: object) => () => HttpResponse.json(body)

describe('admin console shell', () => {
  it('says when access cannot be checked', async () => {
    server.use(http.get('*/me', boom('Auth service down')))
    renderApp('/admin/users')
    expect(await screen.findByText("Couldn't check your access")).toBeInTheDocument()
    expect(screen.getByText('Auth service down')).toBeInTheDocument()
  })
})

describe('admin pages that cannot load', () => {
  it.each([
    ['users', '*/admin/users', "Couldn't load users"],
    ['usage', '*/admin/usage', "Couldn't load usage"],
    ['errors', '*/admin/errors', "Couldn't load errors"],
    ['feedback', '*/admin/feedback', "Couldn't load feedback"],
    ['settings', '*/admin/settings', "Couldn't load settings"],
  ])('%s shows its own error', async (page, url, title) => {
    server.use(http.get(url, boom('Storage offline')))
    renderApp(`/admin/${page}`)
    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(screen.getByText('Storage offline')).toBeInTheDocument()
  })
})

describe('admin users', () => {
  const user = (over: Partial<AdminUser>): AdminUser => ({
    id: 'u1', email: 'solo@acme.test', is_admin: false, projects: 1, last_seen_at: null, status: 'active', ...over,
  })

  it('reactivating says the person can sign in again; deactivating someone with one project says it is kept', async () => {
    server.use(
      http.get('*/admin/users', ok({ users: [user({}), user({ id: 'u2', email: 'gone@acme.test', status: 'deactivated' })], total: 2, page: 1, page_size: 25 })),
      http.post('*/admin/users/:id/:action', ({ params }) => HttpResponse.json(user({ id: params.id as string }))),
    )
    const u = userEvent.setup()
    renderApp('/admin/users')
    await u.click(await screen.findByRole('button', { name: 'Actions for gone@acme.test' }))
    await u.click(screen.getByRole('menuitem', { name: 'Reactivate' }))
    expect(await screen.findByText('Gone can sign in again.')).toBeInTheDocument()

    await u.click(screen.getByRole('button', { name: 'Actions for solo@acme.test' }))
    await u.click(screen.getByRole('menuitem', { name: 'Deactivate' }))
    expect(await screen.findByText('Access revoked. Their 1 project is kept.')).toBeInTheDocument()
  })

  it('says when no user matches the search, and goes back a page', async () => {
    const u = userEvent.setup()
    renderApp('/admin/users')
    expect(await screen.findByText('1–25 of 30')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('26–30 of 30')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('1–25 of 30')).toBeInTheDocument()

    await u.type(screen.getByLabelText('Search users'), 'nobody-like-this')
    expect(await screen.findByText('No users match.')).toBeInTheDocument()
  })
})

describe('admin errors', () => {
  it('goes back a page', async () => {
    const u = userEvent.setup()
    renderApp('/admin/errors')
    await u.click(await screen.findByRole('button', { name: 'Next' }))
    expect(await screen.findByText('26–30 of 30')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('1–25 of 30')).toBeInTheDocument()
  })
})

describe('admin feedback', () => {
  const report = (over: Partial<AdminFeedback>): AdminFeedback => ({
    id: 'f1', report: 'Text is wrong', on: null, target_type: 'project', target_id: 'pr_1', project_id: 'pr_1',
    project_name: 'Library', from: 'priya@sddg.test', status: 'open', resolved_by: null, at: new Date().toISOString(), ...over,
  } as AdminFeedback)

  it('closes a report with no target, explains a failed close, and pages through', async () => {
    server.use(
      http.get('*/admin/feedback', ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 1)
        return HttpResponse.json({ reports: [report({ id: `f${page}`, report: `Report ${page}` }), report({ id: 'r', status: 'resolved', report: 'Old' })], total: 30, page, page_size: 25 })
      }),
      http.post('*/admin/feedback/:id/resolve', () => HttpResponse.json({ detail: 'Already closed.' }, { status: 409 })),
    )
    const u = userEvent.setup()
    renderApp('/admin/feedback')
    expect(await screen.findByText('Report 1')).toBeInTheDocument()
    expect(within(screen.getByText('Old').closest('tr')!).getByText('Resolved')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Close the report on this' }))
    expect(await screen.findByText("Couldn't close the report")).toBeInTheDocument()

    await u.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('Report 2')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('Report 1')).toBeInTheDocument()
  })

  it('has its own empty message for each status filter', async () => {
    server.use(http.get('*/admin/feedback', ok({ reports: [], total: 0, page: 1, page_size: 25 })))
    const u = userEvent.setup()
    renderApp('/admin/feedback')
    expect(await screen.findByText('No open reports.')).toBeInTheDocument()
    await u.selectOptions(screen.getByLabelText('Status'), 'resolved')
    expect(await screen.findByText('No resolved reports.')).toBeInTheDocument()
    await u.selectOptions(screen.getByLabelText('Status'), '')
    expect(await screen.findByText('No reports yet.')).toBeInTheDocument()
  })
})

describe('admin settings', () => {
  const settings = (over: Partial<AdminSettings>, ai: Partial<AdminSettings['ai']> = {}): AdminSettings => ({
    ...MOCK_SETTINGS, ...over, ai: { ...MOCK_SETTINGS.ai, ...ai },
  })

  it('shows no configured provider and a key that is not set', async () => {
    server.use(http.get('*/admin/settings', ok(settings({ ai_key_set: false, lock_minutes: null }, { providers: [] }))))
    renderApp('/admin/settings')
    expect(await screen.findByText('None configured')).toBeInTheDocument()
    expect(screen.getByText('not set')).toBeInTheDocument()
    expect(screen.getByText('5')).toBeInTheDocument()
  })

  it('shows a single provider without fallbacks', async () => {
    server.use(http.get('*/admin/settings', ok(settings({}, { providers: [{ name: 'groq', model: 'm1', available: true }] }))))
    renderApp('/admin/settings')
    expect(await screen.findByText('Groq - m1')).toBeInTheDocument()
  })
})

describe('admin usage', () => {
  it('leaves the duration blank when an event has none', async () => {
    server.use(http.get('*/admin/usage', ok({ ...MOCK_USAGE, events: [{ type: 'error', description: 'job failed', duration_seconds: null, at: new Date().toISOString() }] })))
    renderApp('/admin/usage')
    const row = (await screen.findByText('job failed')).closest('tr')!
    expect(row.querySelectorAll('td')[2]).toBeEmptyDOMElement()
  })
})

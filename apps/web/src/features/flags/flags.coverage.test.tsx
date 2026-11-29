import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import type { Flag, RequirementStatement } from '@/api/client'
import { server } from '@/mocks/node'
import { FlagPill, FlagsDrawer } from './flags'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const flag = (over: Partial<Flag>): Flag => ({
  id: 'fl', statement_id: 'st_1', statement_ref: 'R-001', type: 'ambiguous', reason: 'Vague.', trigger_text: null,
  related_statement_id: null, question: null, answer: null, has_suggestion: false, suggestion: 'No suggestion available.',
  status: 'open', resolved_by: null, resolved_at: null, ...over,
})
const statements: RequirementStatement[] = [
  { id: 'st_1', ref: 'R-001', text: 'Members may borrow 5 books.', label: null, source: { document: 'x', page: null, paragraph: 1 } },
  { id: 'st_2', ref: 'R-002', text: 'Members may borrow 3 books.', label: null, source: { document: 'x', page: null, paragraph: 2 } },
]

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

function serve(flags: Flag[]) {
  const actions: string[] = []
  server.use(
    http.get('*/projects/:p/flags', () => HttpResponse.json(flags)),
    http.post('*/projects/:p/flags/:f/:action', ({ params }) => {
      actions.push(`${params.action} ${params.f}`)
      return HttpResponse.json(flags.find((f) => f.id === params.f))
    }),
  )
  return actions
}

function drawer(canEdit = true, focus: string | null = null) {
  return render(wrap(<FlagsDrawer projectId="pr_1" open onOpenChange={() => {}} statements={statements} canEdit={canEdit} focusStatementId={focus} />))
}

describe('flag pill', () => {
  it('without a click handler it is a plain badge with the extra count', () => {
    render(<FlagPill summary={{ statement_id: 'st_1', statement_ref: 'R-001', total: 3, open: 2, types: ['conflict'] }} />)
    expect(screen.getByText(/Conflict/)).toHaveTextContent('Conflict +1')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('flags drawer', () => {
  it('shows a conflict beside the requirement it clashes with, and other flags collapsed until opened', async () => {
    serve([
      flag({ id: 'f1', type: 'conflict', statement_id: 'st_1', related_statement_id: 'st_2', trigger_text: '5 books', reason: 'Limits differ.' }),
      flag({ id: 'f2', statement_id: 'st_gone', statement_ref: 'R-009', reason: 'Unclear actor.' }),
    ])
    const user = userEvent.setup()
    drawer()
    expect(await screen.findByLabelText('conflicts with')).toBeInTheDocument()
    expect(screen.getByText('Members may borrow 3 books.')).toBeInTheDocument()
    expect(screen.getByText('5 books')).toHaveClass('wavy-danger')

    await user.click(screen.getByRole('button', { name: /Unclear actor/ }))
    expect(screen.queryByLabelText('conflicts with')).not.toBeInTheDocument()
    expect(screen.getByText(/No automatic fix for this one/)).toBeInTheDocument()
  })

  it('a conflict whose other requirement is gone is quoted on its own; applying its fix says it may close the pair', async () => {
    const actions = serve([
      flag({ id: 'f1', type: 'conflict', related_statement_id: 'st_missing', has_suggestion: true, suggestion: 'Members may borrow 4 books.', statement_text: 'Own text.' }),
    ])
    const user = userEvent.setup()
    drawer()
    expect(await screen.findByText('Own text.', { selector: 'blockquote' })).toBeInTheDocument()
    expect(screen.getByText(/and can close the matching conflict flag/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Apply fix' }))
    await waitFor(() => expect(actions).toEqual(['apply-fix f1']))
  })

  it('marks a flag resolved without changes, and shows the error if that fails', async () => {
    const actions = serve([flag({ id: 'f1' })])
    const user = userEvent.setup()
    drawer()
    await user.click(await screen.findByRole('button', { name: 'Mark resolved without changes' }))
    await waitFor(() => expect(actions).toEqual(['resolve f1']))

    server.use(http.post('*/projects/:p/flags/:f/resolve', () => HttpResponse.json({ detail: 'Flag already resolved.' }, { status: 409 })))
    await user.click(screen.getByRole('button', { name: 'Mark resolved without changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Flag already resolved.')
  })

  it('lists resolved flags with their answer and who resolved them, and an editor can reopen one', async () => {
    const actions = serve([
      flag({ id: 'r1', status: 'resolved', answer: 'Within 2 seconds.', resolved_by: 'Priya', resolved_at: new Date().toISOString() }),
      flag({ id: 'r2', status: 'resolved', reason: 'Dismissed one.' }),
    ])
    const user = userEvent.setup()
    drawer()
    expect(await screen.findByText('No open flags. Nice and clear.')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /resolved/i }))
    expect(screen.getByText('Within 2 seconds.')).toBeInTheDocument()
    expect(screen.getByText('Priya · just now')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reopen' }))
    await waitFor(() => expect(actions).toEqual(['reopen r1']))

    await user.click(screen.getByRole('button', { name: /Dismissed one/ }))
    // No resolver or time is known for this one: the badge and the plain word "Resolved" stand in.
    expect(screen.getAllByText('Resolved')).toHaveLength(2)
    expect(screen.queryByText(/Priya/)).not.toBeInTheDocument()
    // The first one is collapsed now, and shows its answer in the row.
    expect(screen.getByRole('button', { name: /Answer: Within 2 seconds/ })).toBeInTheDocument()
  })

  it('remembers the opened flag only while it is in the current tab', async () => {
    serve([flag({ id: 'o1', reason: 'First.' }), flag({ id: 'o2', reason: 'Second.' }), flag({ id: 'r1', status: 'resolved', reason: 'Done one.' })])
    const user = userEvent.setup()
    drawer()
    await user.click(await screen.findByRole('button', { name: /Second\./ }))
    await user.click(screen.getByRole('tab', { name: /resolved/i }))
    expect(screen.getByText('Done one.', { exact: false })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Done one/ })).not.toBeInTheDocument()
  })

  it('says when nothing is resolved yet', async () => {
    serve([])
    const user = userEvent.setup()
    drawer()
    await user.click(await screen.findByRole('tab', { name: /resolved/i }))
    expect(await screen.findByText('Nothing resolved yet.')).toBeInTheDocument()
  })

  it('a viewer sees the suggested rewrite but cannot act, and cannot reopen resolved flags', async () => {
    serve([
      flag({ id: 'o1', has_suggestion: true, suggestion: 'Members may borrow up to 5 books at once.' }),
      flag({ id: 'r1', status: 'resolved' }),
    ])
    const user = userEvent.setup()
    drawer(false)
    const card = await screen.findByText('Only editors can answer or resolve flags.')
    expect(within(card.parentElement!).getByText('Members may borrow up to 5 books at once.')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /resolved/i }))
    expect(screen.queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument()
  })
})

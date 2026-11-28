import { configure, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ActivityEvent } from '@/api/client'
import { server } from '@/mocks/node'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'
import { sentence } from './activity-page'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const ev = (action: string, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id: 'a', action, group: null, actor_id: 'u', actor_email: 'priya@sddg.test', subject_email: null, target: null, detail: null,
  at: new Date().toISOString(), ...extra,
})

describe('activity sentences', () => {
  it.each([
    [ev('member.invited', { subject_email: 'm@x.io' }), 'Priya invited m@x.io as a member'],
    [ev('member.invited', { detail: { role: '' } }), 'Priya invited someone as a member'],
    [ev('member.joined', { detail: { role: 7 } }), 'Priya accepted the invitation and joined as a member'],
    [ev('role.changed', { detail: { from: 'editor', to: 'viewer' } }), "Priya changed someone's role: Editor → Viewer"],
    [ev('member.removed', { subject_email: 'k@x.io' }), 'Priya removed k@x.io from the project'],
    [ev('member.left'), 'Priya left the project'],
    [ev('statement.edited'), 'Priya edited a requirement'],
    [ev('statement.conflict_saved', { target: 'R-002' }), 'Priya saved R-002 after an edit conflict'],
    [ev('statement.conflict_saved'), 'Priya saved a requirement after an edit conflict'],
    [ev('statement.added', { target: 'R-003' }), 'Priya added R-003'],
    [ev('statement.added'), 'Priya added a requirement'],
    [ev('statement.deleted', { target: 'R-004' }), 'Priya deleted R-004'],
    [ev('statement.deleted'), 'Priya deleted a requirement'],
    [ev('comment.created'), 'Priya commented on an item'],
    [ev('comment.resolved', { target: 'R-001' }), 'Priya resolved the comment thread on R-001'],
    [ev('comment.resolved'), 'Priya resolved the comment thread on an item'],
    [ev('diagram.saved', { target: 'Class v2', detail: { reason: 'naming' } }), 'Priya saved Class v2 (naming consistency)'],
    [ev('diagram.saved'), 'Priya saved a diagram'],
    [ev('diagram.regenerated', { detail: { reason: 'manual' } }), 'Priya regenerated a diagram'],
    [ev('project.renamed', { target: 'Library' }), 'Priya: project.renamed Library'],
    [ev('project.archived', { actor_email: null }), 'Someone: project.archived'],
  ])('%#: %s', (e, text) => {
    expect(sentence(e)).toBe(text)
  })
})

const page = (n: number, events: ActivityEvent[], total: number) =>
  HttpResponse.json({ events, actors: [{ id: 'svc:importer', email: null }], total, page: n, page_size: 25 })

describe('activity page', () => {
  it('pages through a long log, and shows rows with no actor or group', async () => {
    seedProject()
    server.use(
      http.get('*/projects/:id/activity', ({ request }) => {
        const n = Number(new URL(request.url).searchParams.get('page') ?? 1)
        return n === 1
          ? page(1, [ev('statement.added', { id: 'a1', target: 'R-001', group: 'requirements' })], 30)
          : page(2, [ev('project.archived', { id: 'a2', actor_email: null })], 30)
      }),
    )
    const user = userEvent.setup()
    renderApp('/projects/pr_1/activity')
    expect(await screen.findByText('1–25 of 30')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'svc:importer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('26–30 of 30')).toBeInTheDocument()
    expect(screen.getByText('Someone: project.archived')).toBeInTheDocument()
    expect(screen.getByText('?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('1–25 of 30')).toBeInTheDocument()
  })

  it('shows the server error when the log cannot load', async () => {
    seedProject()
    server.use(http.get('*/projects/:id/activity', () => HttpResponse.json({ detail: 'Log store offline' }, { status: 500 })))
    renderApp('/projects/pr_1/activity')
    expect(await screen.findByText("Couldn't load the activity")).toBeInTheDocument()
    expect(screen.getByText('Log store offline')).toBeInTheDocument()
  })
})

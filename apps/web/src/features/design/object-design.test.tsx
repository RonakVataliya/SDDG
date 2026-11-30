/** The Design stage of the workflow (Lectures 24-25) against the mock API: the five-stage strip, the system design
 *  additions (architectural style, goal trade-offs) and the Object design section. */
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import { env } from '@/lib/env'
import { getDb, save } from '@/mocks/db'
import { renderApp } from '@/test/render'
import { seedProject } from '@/test/seed'

const headers = { Authorization: 'Bearer mock-token:dev@sddg.test', 'Content-Type': 'application/json' }
const call = (method: string, path: string, body?: unknown) =>
  fetch(`${env.apiUrl.replace(/\/$/, '')}/projects/pr_1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
const sections = async () => ((await (await call('GET', '/design')).json()) as { sections: { kind: string; content: Record<string, unknown> }[] }).sections

const SUBSYSTEMS = [
  { id: 'ui', name: 'Web UI', description: '', layer: 1, services: [], classes: [], depends_on: ['loans'], statement_ids: ['st_1'] },
  { id: 'loans', name: 'Loans', description: '', layer: 2, services: [{ name: 'LoanService', operations: ['lend', 'return'] }], classes: [], depends_on: [], statement_ids: ['st_1'] },
]

/** pr_1 confirmed, goals confirmed; the decomposition saved, and confirmed unless asked. */
async function seedSystemDesign({ decomposition = true } = {}) {
  seedProject({ confirmed: true, consent: true })
  expect((await call('PUT', '/design/goals', { content: { goals: [{ name: 'Low cost', reason: '', statement_ids: ['st_1'] }] } })).status).toBe(200)
  expect((await call('POST', '/design/goals/confirm')).status).toBe(200)
  if (!decomposition) return
  expect((await call('PUT', '/design/decomposition', { content: { architecture: 'closed', subsystems: SUBSYSTEMS } })).status).toBe(200)
  expect((await call('POST', '/design/decomposition/confirm')).status).toBe(200)
}

const steps = () => screen.findByRole('navigation', { name: 'Project steps' })
const stage = (rail: HTMLElement, name: string) => within(rail).getByText(name).closest<HTMLElement>('a, [aria-disabled]')!

describe('Design workflow', () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  it('shows five stages; later ones unlock as earlier ones are done, and the current one is marked', async () => {
    seedProject()
    const first = renderApp('/projects/pr_1/input')
    const rail = await steps()
    expect(within(rail).getAllByRole('listitem').map((li) => li.textContent).filter(Boolean)).toEqual([
      '01Requirements', 'Analysis', 'Design', '04Test cases', '05Hand over',
    ])
    expect(stage(rail, 'Requirements')).toHaveAttribute('aria-current', 'page')
    expect(stage(rail, 'Requirements')).toHaveAttribute('href', '/projects/pr_1/input')
    expect(screen.getByRole('link', { name: /Review requirements/ })).toHaveAttribute('href', '/projects/pr_1/review') // the stage's own steps
    for (const locked of ['Analysis', 'Design']) expect(stage(rail, locked)).toHaveAttribute('aria-disabled')
    const areas = screen.getByRole('navigation', { name: 'Project areas' })
    expect(within(areas).queryByRole('link', { name: 'Tests' })).not.toBeInTheDocument()
    expect(within(areas).getByRole('link', { name: 'Backlog' })).toBeInTheDocument()
    first.unmount()
  })

  it('marks Design done once object design is confirmed; the old Object design address opens its tab', async () => {
    await seedSystemDesign()
    const { router } = renderApp('/projects/pr_1/object-design')
    const rail = await steps()
    await waitFor(() => expect(router.state.location.search).toBe('?tab=object_design'))
    expect(router.state.location.pathname).toBe('/projects/pr_1/design')
    expect(stage(rail, 'Design')).toHaveAttribute('aria-current', 'page')
    expect(stage(rail, 'Design')).toHaveAttribute('href', '/projects/pr_1/design')
    expect(within(stage(rail, 'Requirements')).getByLabelText('Done')).toBeInTheDocument()
    expect(within(stage(rail, 'Design')).queryByLabelText('Done')).not.toBeInTheDocument() // object design not confirmed
  })

  it('records the architectural style and the goal trade-offs', async () => {
    await seedSystemDesign({ decomposition: false })
    const user = userEvent.setup()
    const page = renderApp('/projects/pr_1/design')
    expect(await screen.findByRole('heading', { name: 'Design' })).toBeInTheDocument()
    await user.selectOptions(await screen.findByLabelText('Cost vs. Robustness'), 'Cost')
    await user.type(screen.getByLabelText('Why'), 'A school budget')
    await user.selectOptions(screen.getByLabelText('Rapid development vs. Functionality'), 'Rapid development')
    await user.selectOptions(screen.getByLabelText('Rapid development vs. Functionality'), '')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await sections())[0].content.trade_offs).toEqual([{ pair: 'Cost vs. Robustness', chosen: 'Cost', reason: 'A school budget' }]))
    await user.selectOptions(screen.getByLabelText('Cost vs. Robustness'), 'Robustness') // changing the side keeps the reason
    expect(screen.getByLabelText('Why')).toHaveValue('A school budget')
    page.unmount()

    expect((await call('POST', '/design/goals/confirm')).status).toBe(200) // saving the goals made them a draft again
    expect((await call('PUT', '/design/decomposition', { content: { architecture: 'closed', subsystems: SUBSYSTEMS } })).status).toBe(200)
    renderApp('/projects/pr_1/design?tab=decomposition')
    expect(await screen.findByText('Architectural style: Three-tier.')).toBeInTheDocument() // saved without a style
    expect(screen.queryByLabelText('Architectural style')).not.toBeInTheDocument()
  })

  it('locks Object design until the decomposition is confirmed', async () => {
    await seedSystemDesign({ decomposition: false })
    renderApp('/projects/pr_1/object-design')
    expect(await screen.findByText('Object design is locked')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Object design/ })).toBeDisabled()
  })

  it('drafts the deployment with AI from the confirmed subsystems', async () => {
    await seedSystemDesign()
    const user = userEvent.setup()
    renderApp('/projects/pr_1/object-design')
    await user.click(await screen.findByRole('button', { name: 'Draft with AI' }))
    await waitFor(async () => expect((await sections())[2].content).toEqual({
      nodes: [
        { id: 'browser', name: "User's web browser", kind: 'execution_environment', subsystem_ids: ['ui'] },
        { id: 'app-server', name: 'Application server', kind: 'device', subsystem_ids: ['loans'] },
      ],
      links: [{ source: 'browser', target: 'app-server', label: 'HTTPS' }],
      reuse: [],
    }), { timeout: 4000 })
    await waitFor(() => expect(screen.getByLabelText('Node name', { selector: '#node-name-app-server' })).toHaveValue('Application server'), { timeout: 4000 })
    expect(getDb().jobs.filter((j) => j.kind === 'design_object_design')).toHaveLength(1)
  })

  it('drafts a database tier with a reuse note when there are three layers', async () => {
    seedProject({ confirmed: true, consent: true })
    await call('PUT', '/design/goals', { content: { goals: [{ name: 'Low cost', reason: '', statement_ids: ['st_1'] }] } })
    await call('POST', '/design/goals/confirm')
    await call('PUT', '/design/decomposition', { content: { architecture: 'closed', subsystems: [
      ...SUBSYSTEMS, { id: 'store', name: 'Storage', description: '', layer: 3, services: [], classes: [], depends_on: [], statement_ids: ['st_1'] }] } })
    await call('POST', '/design/decomposition/confirm')
    expect((await call('POST', '/design/object_design/draft-jobs')).status).toBe(202)
    await waitFor(async () => expect((await sections())[2].content).toMatchObject({
      links: [{ source: 'browser', target: 'app-server', label: 'HTTPS' }, { source: 'app-server', target: 'db-server', label: 'SQL over TLS' }],
      reuse: [{ subsystem_id: 'store', component: 'PostgreSQL', pattern: '', mechanism: 'delegation' }],
    }), { timeout: 4000 })
  })

  it('specifies interfaces, deploys the subsystems on nodes, notes reuse, and draws both diagrams on confirm', async () => {
    await seedSystemDesign()
    const user = userEvent.setup()
    const { router } = renderApp('/projects/pr_1/object-design')
    expect(await screen.findByRole('tab', { name: 'Object design' })).toBeInTheDocument()

    const spec = await screen.findByRole('region', { name: 'Interface specification' })
    await waitFor(() => expect(within(spec).getAllByText('Loans')).toHaveLength(2)) // its card, and Web UI requires it
    expect(within(spec).getByText(': lend, return')).toBeInTheDocument()
    expect(within(spec).getByText('No services')).toBeInTheDocument()
    expect(within(spec).getAllByText('Nothing')).toHaveLength(1) // Loans requires nothing; Web UI requires Loans
    expect(screen.getByText('No nodes yet. Add the devices and execution environments the subsystems run on.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('New node'), 'Librarian PC')
    await user.click(screen.getByRole('button', { name: 'Add node' }))
    await user.type(screen.getByLabelText('New node'), 'App server')
    await user.click(screen.getByRole('button', { name: 'Add node' }))
    await user.selectOptions(screen.getByLabelText('Kind', { selector: '#node-kind-app-server' }), 'execution_environment')
    await user.click(screen.getByRole('checkbox', { name: 'Librarian PC runs Web UI' }))
    await user.click(screen.getByRole('checkbox', { name: 'App server runs Loans' }))
    await user.click(screen.getByRole('checkbox', { name: 'App server runs Loans' }))
    await user.clear(screen.getByLabelText('Node name', { selector: '#node-name-app-server' }))
    await user.type(screen.getByLabelText('Node name', { selector: '#node-name-app-server' }), 'Server')
    await user.click(screen.getByRole('button', { name: 'Add link' }))
    await user.click(screen.getByRole('button', { name: 'Add link' }))
    await user.type(screen.getAllByLabelText('Label')[0], 'HTTPS')
    await user.selectOptions(screen.getAllByLabelText('From')[0], 'app-server')
    await user.selectOptions(screen.getAllByLabelText('To')[0], 'librarian-pc')
    await user.click(screen.getByRole('button', { name: 'Remove link 2' }))
    await user.type(screen.getByLabelText('Off-the-shelf component', { selector: '#reuse-component-loans' }), 'Stripe SDK')
    await user.type(screen.getByLabelText('Design pattern', { selector: '#reuse-pattern-loans' }), 'Adapter')
    await user.selectOptions(screen.getByLabelText('Reuse by', { selector: '#reuse-mechanism-loans' }), 'delegation')
    await user.type(screen.getByLabelText('Design pattern', { selector: '#reuse-pattern-ui' }), 'X')
    await user.clear(screen.getByLabelText('Design pattern', { selector: '#reuse-pattern-ui' })) // an emptied note is dropped
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () =>
      expect((await sections())[2].content).toEqual({
        nodes: [
          { id: 'librarian-pc', name: 'Librarian PC', kind: 'device', subsystem_ids: ['ui'] },
          { id: 'app-server', name: 'Server', kind: 'execution_environment', subsystem_ids: [] },
        ],
        links: [{ source: 'app-server', target: 'librarian-pc', label: 'HTTPS' }],
        reuse: [{ subsystem_id: 'loans', component: 'Stripe SDK', pattern: 'Adapter', mechanism: 'delegation' }],
      }),
    )
    expect(await screen.findByText('Loans runs on no node of the deployment diagram.')).toBeInTheDocument()
    expect(screen.getAllByText('Drawn from your design when you confirm this section.')).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(getDb().diagrams.map((d) => d.type).sort()).toEqual(['deployment', 'package', 'subsystem_component']))
    const drawn = Object.fromEntries(getDb().diagrams.map((d) => [d.type, d.id]))
    for (const [region, type] of [['Component diagram', 'subsystem_component'], ['Deployment diagram', 'deployment']])
      await waitFor(() => expect(within(screen.getByRole('region', { name: region })).getByRole('link', { name: 'Open in the viewer' })).toHaveAttribute('href', `/projects/pr_1/diagrams/${drawn[type]}`), { timeout: 4000 })

    // Confirming object design completes the Design stage (seen from another stage).
    await act(() => router.navigate('/projects/pr_1/input'))
    await waitFor(() => expect(within(stage(within(document.body).getByRole('navigation', { name: 'Project steps' }), 'Design')).getByLabelText('Done')).toBeInTheDocument())
    await act(() => router.navigate('/projects/pr_1/design?tab=object_design'))
    await screen.findByRole('button', { name: 'Remove Librarian PC' })

    // Removing a node drops its links too.
    await user.click(screen.getByRole('button', { name: 'Remove Librarian PC' }))
    expect(screen.queryByRole('button', { name: 'Add link' })).not.toBeInTheDocument()
  })
})

describe('Diagrams drawn from Object design', () => {
  it('are viewed without arrange or AI edits, and sent back to Object design', async () => {
    seedProject({ confirmed: true })
    const db = getDb()
    db.diagrams.push({ id: 'dg_dep', project_id: 'pr_1', type: 'deployment', title: 'Library system · Deployment', created_at: new Date().toISOString(), parent_id: null, instruction: null, svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' })
    save()
    renderApp('/projects/pr_1/diagrams/dg_dep')
    expect(await screen.findByRole('link', { name: 'Change it in Design' })).toHaveAttribute('href', '/projects/pr_1/design?tab=object_design')
    expect(screen.queryByLabelText('Describe a change to the diagram')).not.toBeInTheDocument()
    const r = await fetch(`${env.apiUrl.replace(/\/$/, '')}/diagrams/dg_dep/layout`, { headers })
    expect(await r.json()).toEqual({ detail: 'Arranging is not available for deployment diagrams. Change it in Design.' })
  })
})

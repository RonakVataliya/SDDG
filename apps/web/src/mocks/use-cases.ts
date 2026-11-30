/**
 * MOCK ONLY. Use case descriptions (Analysis stage): the same routes and messages as apps/api/routers/use_cases.py,
 * backed by the in-browser mock database. The "AI" writes a short description in the lecture form per use case.
 */
import { http, HttpResponse, type HttpResponseResolver } from 'msw'
import type { FlowKind, UseCase } from '@/api/client'
import { AI_SECTION_VERSION } from '@/features/privacy/policy'
import { advance, createJob, getDb, publicJob, registerJobKind, save, uid, type JobRow } from './db'

type Helpers = {
  u: (path: string) => string
  authed: (fn: (ctx: { email: string; params: Record<string, string | readonly string[] | undefined>; request: Request }) => Response | Promise<Response>) => HttpResponseResolver
  ownedProject: (email: string, id: unknown) => { id: string } | undefined
  fail: (status: number, detail: string, code?: string) => Response
  notFound: () => Response
}

const flowsOf = (pid: string) => ((getDb().useCaseFlows ??= {})[pid] ??= [])

/** The latest Use Case diagram's use cases: actors linked to each, and the requirements behind it. */
function useCases(pid: string): Omit<UseCase, 'flows'>[] {
  const d = getDb().diagrams.filter((x) => x.project_id === pid && x.type === 'use_case' && x.model).at(-1)
  if (!d?.model) return []
  const items = new Map((getDb().items[pid] ?? []).map((i) => [i.id, i]))
  const order = (getDb().statements[pid] ?? []).map((s) => s.id)
  const model = d.model
  return [...new Map(model.cases.map((c) => [c.name, c])).values()].map((c) => ({
    name: c.name,
    actors: model.links.filter((l) => l.case === c.id).map((l) => model.actors.find((a) => a.id === l.actor)?.name ?? '').filter(Boolean),
    statement_ids: order.filter((id) => items.get(c.id)?.statement_ids.includes(id)),
  }))
}

function view(pid: string) {
  const flows = flowsOf(pid)
  const job = getDb().jobs.filter((j) => j.project_id === pid && j.kind === 'use_case_flows').at(-1)
  return {
    use_cases: useCases(pid).map((u) => ({ ...u, flows: flows.filter((f) => f.use_case === u.name).map(({ id, kind, text, at_step = null }) => ({ id, kind, text, at_step })) })),
    job: job ? publicJob(advance(job)) : null,
    warning: null,
  }
}

function applyFlows(job: JobRow) {
  const names = JSON.parse(job.payload ?? '[]') as string[]
  const db = getDb().useCaseFlows!
  db[job.project_id] = flowsOf(job.project_id).filter((f) => !names.includes(f.use_case))
  const row = (use_case: string, kind: FlowKind, text: string, at_step: number | null = null) => ({ id: uid('ucf'), use_case, kind, text, at_step })
  for (const name of names)
    db[job.project_id].push(
      row(name, 'precondition', 'The actor is logged in.'),
      row(name, 'basic', `The actor opens ${name.toLowerCase()}.\nThe system shows the form.\nThe actor fills in the details and submits.\nThe system checks the details.\nThe system saves it and confirms.`),
      row(name, 'alternate', 'The actor cancels.\nThe system discards the form.', 3),
      row(name, 'exception', 'The details are not valid.\nThe system says what is wrong.\nBack to step 3.', 4),
      row(name, 'postcondition', `${name} is recorded.`),
    )
  job.progress.label = 'Flows ready'
}

const test = import.meta.env.MODE === 'test'
registerJobKind('use_case_flows', { steps: ['Writing the use case flows', 'Updating the draft test cases'], queueMs: test ? 0 : 800, stepMs: test ? 40 : 1200, apply: applyFlows })

export function useCaseHandlers({ u, authed, ownedProject, fail, notFound }: Helpers) {
  const flow = (pid: string, id: unknown) => flowsOf(pid).find((f) => f.id === id)
  return [
    http.get(
      u('/projects/:project_id/use-cases'),
      authed(({ email, params }) => {
        const p = ownedProject(email, params.project_id)
        return p ? HttpResponse.json(view(p.id)) : notFound()
      }),
    ),
    http.post(
      u('/projects/:project_id/use-cases/flow-jobs'),
      authed(async ({ email, params, request }) => {
        const p = ownedProject(email, params.project_id)
        if (!p) return notFound()
        if (getDb().consent[email]?.version !== AI_SECTION_VERSION) return fail(403, 'Agree to AI processing before generating tests.', 'consent_required')
        const { names } = (await request.json()) as { names?: string[] | null }
        const chosen = useCases(p.id).map((x) => x.name).filter((n) => !names || names.includes(n))
        if (!chosen.length) return fail(422, 'Draw a Use Case diagram first: the flows are written for its use cases.')
        const job = createJob(p.id, 'use_case_flows', { payload: JSON.stringify(chosen), progress: { step: 0, total: 2, label: 'Queued' } })
        return HttpResponse.json(publicJob(job), { status: 202 })
      }),
    ),
    http.post(
      u('/projects/:project_id/use-cases/flows'),
      authed(async ({ email, params, request }) => {
        const p = ownedProject(email, params.project_id)
        if (!p) return notFound()
        const body = (await request.json()) as { use_case: string; kind: FlowKind; text: string; at_step?: number | null }
        if (!useCases(p.id).some((x) => x.name === body.use_case)) return fail(422, 'That use case is not in the latest Use Case diagram.')
        flowsOf(p.id).push({ id: uid('ucf'), use_case: body.use_case, kind: body.kind, text: body.text.trim(), at_step: body.at_step ?? null })
        save()
        return HttpResponse.json(view(p.id), { status: 201 })
      }),
    ),
    http.patch(
      u('/projects/:project_id/use-cases/flows/:flow_id'),
      authed(async ({ email, params, request }) => {
        const p = ownedProject(email, params.project_id)
        const f = p && flow(p.id, params.flow_id)
        if (!f) return notFound()
        const body = (await request.json()) as { kind: FlowKind; text: string; at_step?: number | null }
        Object.assign(f, { kind: body.kind, text: body.text.trim(), at_step: body.at_step ?? null })
        save()
        return HttpResponse.json(view(p.id))
      }),
    ),
    http.delete(
      u('/projects/:project_id/use-cases/flows/:flow_id'),
      authed(({ email, params }) => {
        const p = ownedProject(email, params.project_id)
        if (!p || !flow(p.id, params.flow_id)) return notFound()
        getDb().useCaseFlows![p.id] = flowsOf(p.id).filter((f) => f.id !== params.flow_id)
        save()
        return HttpResponse.json(view(p.id))
      }),
    ),
  ]
}

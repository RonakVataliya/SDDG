import { PencilIcon, PlusIcon, SaveIcon, SparklesIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { FlowKind, UseCase } from '@/api/client'
import { errorMessage } from '@/api/errors'
import { useChangeUseCaseFlow, useStartUseCaseFlows, useStatements, useUseCaseJob, useUseCases } from '@/api/queries'
import { JobProgress } from '@/components/job-progress'
import { RefTag } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { fieldClass, Input, Label, Textarea } from '@/components/ui/input'
import { Notice } from '@/components/ui/notice'
import { PageLoading } from '@/components/ui/spinner'
import { isConsentError, useConsentRetry } from '@/features/tests/consent-retry'
import { cn } from '@/lib/utils'
import { useCanEdit, useWorkspace } from '@/routes/workspace-layout'

export const FLOW_KINDS: { value: FlowKind; label: string }[] = [
  { value: 'precondition', label: 'Precondition' },
  { value: 'basic', label: 'Basic flow' },
  { value: 'alternate', label: 'Alternate flow' },
  { value: 'exception', label: 'Exception flow' },
  { value: 'postcondition', label: 'Postcondition' },
]
const active = (status?: string) => status === 'queued' || status === 'running' || status === 'waiting'
const lines = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)
const branches = (k: FlowKind) => k === 'alternate' || k === 'exception'
type Flow = UseCase['flows'][number]
type Branch = { label: string; kind: FlowKind; at: number | null; condition: string; steps: [string, string][] }

/** The lecture form (same rules as numbered() in apps/api/core/use_cases.py): basic steps 1, 2, ...; alternate then
 *  exception flows lettered per step they start from (4.a, 4.b; "*" for any step), their steps 4.a.1, ... */
export function describe(flows: Flow[]) {
  const of = (k: FlowKind) => flows.filter((f) => f.kind === k)
  const letters = new Map<string, number>()
  const out: Branch[] = [...of('alternate'), ...of('exception')].map((f) => {
    const at = f.at_step ? String(f.at_step) : '*'
    letters.set(at, (letters.get(at) ?? 0) + 1)
    const label = `${at}.${String.fromCharCode(96 + letters.get(at)!)}`
    const [condition = '', ...rest] = lines(f.text)
    return { label, kind: f.kind, at: f.at_step, condition, steps: rest.map((t, i) => [`${label}.${i + 1}`, t]) }
  })
  return {
    pre: of('precondition').map((f) => f.text),
    post: of('postcondition').map((f) => f.text),
    steps: lines(of('basic').map((f) => f.text).join('\n')),
    branches: out,
  }
}

/** Written before descriptions had conditions and numbered steps: no pre- or postcondition and no branch at a step. */
export const oldForm = (flows: Flow[]) =>
  flows.length > 0 && !flows.some((f) => f.kind === 'precondition' || f.kind === 'postcondition' || f.at_step)

/** A step said by the system goes in the system column, every other one in the actors' column. */
const bySystem = (step: string) => /^(the )?system\b/i.test(step)

/** Analysis stage: the use cases of the latest Use Case diagram, listed by actor; the chosen one's description in the
 *  lecture form (conditions, a two-column basic flow, lettered alternatives). Each flow becomes a draft test case. */
export function UseCaseDescriptions() {
  const { project } = useWorkspace()
  const canEdit = useCanEdit()
  const list = useUseCases(project.id)
  const statements = useStatements(project.id)
  const job = useUseCaseJob(project.id, list.data?.job?.id)
  const start = useStartUseCaseFlows(project.id)
  const change = useChangeUseCaseFlow(project.id)
  const consent = useConsentRetry()
  const [params, setParams] = useSearchParams()
  const [replacing, setReplacing] = useState<string[] | null>(null)

  if (list.isPending) return <PageLoading label="Loading the use cases" />
  if (list.isError)
    return (
      <Notice tone="error" title="Couldn't load the use cases">
        {errorMessage(list.error)}
      </Notice>
    )
  const useCases = list.data.use_cases
  const warning = change.data?.warning
  const refOf = new Map((statements.data ?? []).map((s) => [s.id, s.ref]))
  const busy = active(job.data?.status ?? list.data.job?.status)
  const failed = job.data?.status === 'failed' ? job.data : null
  const write = (names?: string[]) => consent.run(() => start.mutateAsync(names)).catch(() => undefined)
  // Writing replaces the flows of those use cases, so ask first when any of them has flows.
  const ask = (names?: string[]) =>
    useCases.some((u) => (!names || names.includes(u.name)) && u.flows.length) ? setReplacing(names ?? []) : void write(names)
  const chosen = useCases.find((u) => u.name === params.get('uc')) ?? useCases[0]
  const pick = (name: string) =>
    setParams((p) => {
      p.set('uc', name)
      return p
    })
  // A use case is listed under each of its actors; one with none under "No actor".
  const groups = [...new Set(useCases.flatMap((u) => (u.actors.length ? u.actors : [''])))].map((actor) => ({
    actor,
    items: useCases.filter((u) => (actor ? u.actors.includes(actor) : !u.actors.length)),
  }))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Use case descriptions</h2>
        {canEdit && useCases.length > 0 && (
          <Button variant="secondary" disabled={busy || start.isPending} onClick={() => ask()}>
            <SparklesIcon /> Write all with AI
          </Button>
        )}
      </div>

      {busy && job.data && <JobProgress job={job.data} title="Writing the use case descriptions" />}
      {failed && (
        <Notice tone="error" title="Writing the descriptions failed">
          {failed.error}
        </Notice>
      )}
      {warning && <Notice tone="warning">{warning}</Notice>}
      {[start, change].map(
        (m, i) =>
          m.isError &&
          !isConsentError(m.error) && (
            <Notice key={i} tone="error">
              {errorMessage(m.error)}
            </Notice>
          ),
      )}

      {!chosen ? (
        <p className="rounded-lg border border-dashed border-rule-strong p-6 text-center text-sm text-slate">
          No Use Case diagram yet.{' '}
          <Link to="?" className="font-medium text-accent hover:underline">
            Draw one in the Analysis model
          </Link>{' '}
          first: its use cases get the descriptions.
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="Use cases by actor" className="space-y-4 self-start rounded-xl border border-rule bg-field p-3">
            {groups.map((g) => (
              <section key={g.actor} aria-label={g.actor || 'No actor'}>
                <h3 className="px-2 text-[12px] font-semibold text-slate">{g.actor || 'No actor'}</h3>
                <ul className="mt-1 space-y-0.5">
                  {g.items.map((u) => (
                    <li key={u.name}>
                      <button
                        type="button"
                        aria-current={u === chosen ? 'true' : undefined}
                        onClick={() => pick(u.name)}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[13.5px]',
                          u === chosen ? 'bg-accent-wash font-semibold text-accent-deep' : 'text-ink-2 hover:bg-ink/5',
                        )}
                      >
                        {u.name}
                        {!u.flows.length && <span className="text-[11px] font-normal text-slate">empty</span>}
                        {oldForm(u.flows) && <span className="text-[11px] font-normal text-amber">old form</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </nav>
          <UseCaseDetail
            key={chosen.name}
            useCase={chosen}
            refOf={refOf}
            canEdit={canEdit}
            disabled={!canEdit || busy || change.isPending}
            onWrite={() => ask([chosen.name])}
            change={change.mutate}
          />
        </div>
      )}

      <div className="flex justify-end">
        <Link to="../design" className="text-sm font-medium text-accent hover:underline">
          Next: Design →
        </Link>
      </div>

      <Dialog open={replacing !== null} onOpenChange={(open) => !open && setReplacing(null)}>
        <DialogContent>
          <DialogTitle>Replace the descriptions?</DialogTitle>
          <DialogDescription>
            The AI writes new descriptions for {replacing?.length ? replacing.join(', ') : 'every use case'} and replaces the ones there now, including what
            you wrote by hand.
          </DialogDescription>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setReplacing(null)}>
              Keep mine
            </Button>
            <Button
              onClick={() => {
                const names = replacing!.length ? replacing! : undefined
                setReplacing(null)
                void write(names)
              }}
            >
              Replace
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {consent.dialog}
    </div>
  )
}

type Change = ReturnType<typeof useChangeUseCaseFlow>['mutate']

function UseCaseDetail(props: {
  useCase: UseCase
  refOf: Map<string, string>
  canEdit: boolean
  disabled: boolean
  onWrite: () => void
  change: Change
}) {
  const { useCase: u, refOf, canEdit, disabled, onWrite, change } = props
  const [editing, setEditing] = useState(false)
  const d = describe(u.flows)
  const actor = u.actors.join(', ') || 'Actor'
  const branchesAt = (n: number) => d.branches.filter((b) => b.at === n)
  const empty = !u.flows.length
  return (
    <article aria-label={u.name} data-use-case={u.name} className="space-y-5 rounded-xl border border-rule bg-field p-5">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold">{u.name}</h3>
          <p className="text-[12.5px] text-slate">Actors: {u.actors.join(', ') || 'none'}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {u.statement_ids.map((id) => (
              <RefTag key={id}>{refOf.get(id)}</RefTag>
            ))}
            {!u.statement_ids.length && <span className="text-xs text-amber">Cites no requirement: its flows get no test case</span>}
          </div>
        </div>
        {canEdit && (
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" disabled={disabled} onClick={onWrite} aria-label={`Write the description of ${u.name} with AI`}>
              <SparklesIcon /> Write with AI
            </Button>
            <Button size="sm" variant={editing ? 'secondary' : 'ghost'} aria-pressed={editing} onClick={() => setEditing(!editing)}>
              <PencilIcon /> Edit
            </Button>
          </div>
        )}
      </header>

      {empty && !editing && <p className="text-sm text-slate">No description yet. Write it with AI or by hand.</p>}
      {oldForm(u.flows) && (
        <Notice tone="warning" title="Written in the earlier one-sentence form">
          It has no conditions and no numbered steps. Write it with AI again to get them{canEdit ? '' : ' (an Editor can)'}.
        </Notice>
      )}

      {!empty && (
        <>
          <Conditions title="Preconditions" items={d.pre} />
          <section aria-label="Basic flow" className="space-y-2">
            <h4 className="text-sm font-semibold">Basic flow</h4>
            {d.steps.length ? (
              <table className="w-full table-fixed border-collapse text-[13.5px]">
                <thead>
                  <tr className="text-left text-[12px] text-slate">
                    <th className="w-1/2 border-b border-rule pb-1.5 font-medium">{actor} actions</th>
                    <th className="w-1/2 border-b border-rule pb-1.5 pl-4 font-medium">System responses</th>
                  </tr>
                </thead>
                <tbody>
                  {d.steps.map((step, i) => {
                    const cell = (
                      <>
                        <span className="mr-1.5 font-mono text-[12px] text-slate">{i + 1}.</span>
                        {step}
                        {branchesAt(i + 1).map((b) => (
                          <span key={b.label} className="mt-0.5 block text-[12px] text-slate">
                            ({b.condition.replace(/\.$/, '')}: see {b.kind === 'exception' ? 'exception' : 'alternative'} {b.label})
                          </span>
                        ))}
                      </>
                    )
                    return (
                      <tr key={i} className="align-top">
                        <td className="border-b border-rule/60 py-1.5 pr-4">{bySystem(step) ? null : cell}</td>
                        <td className="border-b border-rule/60 py-1.5 pl-4">{bySystem(step) ? cell : null}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : (
              <p className="text-sm text-slate">None</p>
            )}
          </section>
          {(['alternate', 'exception'] as const).map((kind) => (
            <section key={kind} aria-label={kind === 'alternate' ? 'Alternate flows' : 'Exception flows'} className="space-y-1.5">
              <h4 className="text-sm font-semibold">{kind === 'alternate' ? 'Alternate flows' : 'Exception flows'}</h4>
              {d.branches.some((b) => b.kind === kind) ? (
                <ol className="space-y-1 text-[13.5px]">
                  {d.branches
                    .filter((b) => b.kind === kind)
                    .flatMap((b) => [[b.label, b.condition] as const, ...b.steps])
                    .map(([label, text]) => (
                      <li key={label} className={cn('flex gap-2', label.split('.').length > 2 && 'pl-6')}>
                        <span className="shrink-0 font-mono text-[12px] leading-5 text-slate">{label}</span>
                        <span>{text}</span>
                      </li>
                    ))}
                </ol>
              ) : (
                <p className="text-sm text-slate">None</p>
              )}
            </section>
          ))}
          <Conditions title="Postconditions" items={d.post} />
        </>
      )}

      {editing && <Editor useCase={u} steps={d.steps.length} disabled={disabled} change={change} />}
    </article>
  )
}

function Conditions({ title, items }: { title: string; items: string[] }) {
  return (
    <section aria-label={title} className="space-y-1">
      <h4 className="text-sm font-semibold">{title}</h4>
      {items.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-[13.5px]">
          {items.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate">None</p>
      )}
    </section>
  )
}

/** Hand edits: every part of the description as a row (kind, the step a branch starts from, its lines). */
function Editor({ useCase: u, steps, disabled, change }: { useCase: UseCase; steps: number; disabled: boolean; change: Change }) {
  const [kind, setKind] = useState<FlowKind>(u.flows.some((f) => f.kind === 'basic') ? 'alternate' : 'basic')
  const [at, setAt] = useState('')
  const [text, setText] = useState('')
  const slug = u.name.replace(/\W+/g, '-')
  return (
    <section aria-label={`Edit ${u.name}`} className="space-y-3 border-t border-rule pt-4">
      <p className="text-[12.5px] text-slate">One step per line. An alternate or exception flow starts with its condition, then its steps.</p>
      <ol aria-label={`Parts of ${u.name}`} className="space-y-3">
        {FLOW_KINDS.flatMap((k) => u.flows.filter((f) => f.kind === k.value)).map((f) => (
          <FlowRow key={`${f.id}:${f.kind}:${f.text}:${f.at_step}`} flow={f} steps={steps} disabled={disabled} change={change} />
        ))}
      </ol>
      <form
        className="space-y-2 rounded-lg border border-dashed border-rule-strong p-3"
        onSubmit={(e) => {
          e.preventDefault()
          change({ action: 'add', use_case: u.name, kind, text: text.trim(), at_step: branches(kind) && at ? Number(at) : null })
          setText('')
        }}
      >
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1">
            <Label htmlFor={`new-kind-${slug}`}>Kind</Label>
            <KindSelect id={`new-kind-${slug}`} value={kind} onChange={setKind} />
          </div>
          {branches(kind) && <StepSelect id={`new-at-${slug}`} steps={steps} value={at} onChange={setAt} />}
        </div>
        <Label htmlFor={`new-text-${slug}`} className="block">
          New part of {u.name}
        </Label>
        <Textarea id={`new-text-${slug}`} className="min-h-20" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={disabled || !text.trim()}>
          <PlusIcon /> Add
        </Button>
      </form>
    </section>
  )
}

function KindSelect({ id, value, onChange, disabled }: { id?: string; value: FlowKind; onChange: (k: FlowKind) => void; disabled?: boolean }) {
  return (
    <select id={id} aria-label={id ? undefined : 'Kind'} className={cn(fieldClass, 'h-9 w-44')} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as FlowKind)}>
      {FLOW_KINDS.map((k) => (
        <option key={k.value} value={k.value}>
          {k.label}
        </option>
      ))}
    </select>
  )
}

function StepSelect({ id, steps, value, onChange, disabled }: { id: string; steps: number; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>Starts at step</Label>
      <select id={id} className={cn(fieldClass, 'h-9 w-32')} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">Any step</option>
        {Array.from({ length: Math.max(steps, Number(value) || 0) }, (_, i) => (
          <option key={i} value={i + 1}>
            {i + 1}
          </option>
        ))}
      </select>
    </div>
  )
}

function FlowRow({ flow, steps, disabled, change }: { flow: Flow; steps: number; disabled: boolean; change: Change }) {
  const [kind, setKind] = useState(flow.kind)
  const [at, setAt] = useState(flow.at_step ? String(flow.at_step) : '')
  const [text, setText] = useState(flow.text)
  const atStep = branches(kind) && at ? Number(at) : null
  const dirty = kind !== flow.kind || text.trim() !== flow.text || atStep !== (branches(flow.kind) ? flow.at_step : null)
  const single = kind === 'precondition' || kind === 'postcondition'
  return (
    <li className="space-y-2 rounded-lg border border-rule p-3">
      <div className="flex flex-wrap items-end gap-2">
        <KindSelect value={kind} onChange={setKind} disabled={disabled} />
        {branches(kind) && <StepSelect id={`at-${flow.id}`} steps={steps} value={at} onChange={setAt} disabled={disabled} />}
        <div className="ml-auto flex gap-1">
          {dirty && (
            <Button size="icon" variant="ghost" aria-label="Save" disabled={disabled || !text.trim()} onClick={() => change({ action: 'edit', id: flow.id, kind, text: text.trim(), at_step: atStep })}>
              <SaveIcon />
            </Button>
          )}
          <Button size="icon" variant="ghost" aria-label="Delete" disabled={disabled} onClick={() => change({ action: 'delete', id: flow.id })}>
            <Trash2Icon />
          </Button>
        </div>
      </div>
      {single ? (
        <Input aria-label="Text" maxLength={2000} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} />
      ) : (
        <Textarea aria-label="Text" className="min-h-20" rows={lines(text).length + 1} maxLength={2000} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} />
      )}
    </li>
  )
}

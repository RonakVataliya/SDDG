import { PlusIcon, SaveIcon, SparklesIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import type { FlowKind, UseCase } from '@/api/client'
import { errorMessage } from '@/api/errors'
import { useChangeUseCaseFlow, useStartUseCaseFlows, useStatements, useUseCaseJob, useUseCases } from '@/api/queries'
import { JobProgress } from '@/components/job-progress'
import { RefTag } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { fieldClass, Input, Label } from '@/components/ui/input'
import { Notice } from '@/components/ui/notice'
import { PageLoading } from '@/components/ui/spinner'
import { isConsentError, useConsentRetry } from '@/features/tests/consent-retry'
import { cn } from '@/lib/utils'
import { useCanEdit, useWorkspace } from '@/routes/workspace-layout'

export const FLOW_KINDS: { value: FlowKind; label: string }[] = [
  { value: 'basic', label: 'Basic flow' },
  { value: 'alternate', label: 'Alternate flow' },
  { value: 'exception', label: 'Exception flow' },
]
const active = (status?: string) => status === 'queued' || status === 'running' || status === 'waiting'

/** Analysis stage: each use case of the latest Use Case diagram with its basic, alternate and exception flows, written
 *  by the AI or by hand. Each flow becomes a draft test case in the Test cases stage. */
export function UseCaseDescriptions() {
  const { project } = useWorkspace()
  const canEdit = useCanEdit()
  const list = useUseCases(project.id)
  const statements = useStatements(project.id)
  const job = useUseCaseJob(project.id, list.data?.job?.id)
  const start = useStartUseCaseFlows(project.id)
  const change = useChangeUseCaseFlow(project.id)
  const consent = useConsentRetry()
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Use case descriptions</h2>
          <p className="mt-1 max-w-3xl text-[13px] text-slate">
            The basic, alternate and exception flows of each use case in the latest Use Case diagram. Each flow becomes a draft test case in{' '}
            <Link to="../tests" className="font-medium text-accent hover:underline">
              Test cases
            </Link>
            , under the use case's first requirement, once that requirement has a test design.
          </p>
        </div>
        {canEdit && useCases.length > 0 && (
          <Button variant="secondary" disabled={busy || start.isPending} onClick={() => ask()}>
            <SparklesIcon /> Write all flows with AI
          </Button>
        )}
      </div>

      {busy && job.data && <JobProgress job={job.data} title="Writing the use case flows" />}
      {failed && (
        <Notice tone="error" title="Writing the flows failed">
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

      {useCases.length === 0 ? (
        <p className="rounded-lg border border-dashed border-rule-strong p-6 text-center text-sm text-slate">
          No Use Case diagram yet.{' '}
          <Link to="?" className="font-medium text-accent hover:underline">
            Draw one in the Analysis model
          </Link>{' '}
          first: its use cases get the flows.
        </p>
      ) : (
        <ul className="grid gap-4 xl:grid-cols-2">
          {useCases.map((u) => (
            <UseCaseCard key={u.name} useCase={u} refOf={refOf} disabled={!canEdit || busy || change.isPending} onWrite={() => ask([u.name])} change={change.mutate} />
          ))}
        </ul>
      )}

      <div className="flex justify-end">
        <Link to="../design" className="text-sm font-medium text-accent hover:underline">
          Next: System design →
        </Link>
      </div>

      <Dialog open={replacing !== null} onOpenChange={(open) => !open && setReplacing(null)}>
        <DialogContent>
          <DialogTitle>Replace the flows?</DialogTitle>
          <DialogDescription>
            The AI writes new flows for {replacing?.length ? replacing.join(', ') : 'every use case'} and replaces the ones there now, including flows written by hand.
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

function UseCaseCard({ useCase: u, refOf, disabled, onWrite, change }: { useCase: UseCase; refOf: Map<string, string>; disabled: boolean; onWrite: () => void; change: Change }) {
  const [kind, setKind] = useState<FlowKind>(u.flows.some((f) => f.kind === 'basic') ? 'alternate' : 'basic')
  const [text, setText] = useState('')
  const slug = u.name.replace(/\W+/g, '-')
  return (
    <li data-use-case={u.name} className="space-y-3 rounded-xl border border-rule bg-field p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{u.name}</h3>
          <p className="text-[12.5px] text-slate">Actors: {u.actors.join(', ') || 'none'}</p>
        </div>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onWrite} aria-label={`Write the flows of ${u.name} with AI`}>
          <SparklesIcon /> Write with AI
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {u.statement_ids.map((id) => (
          <RefTag key={id}>{refOf.get(id)}</RefTag>
        ))}
        {!u.statement_ids.length && <span className="text-xs text-amber">Cites no requirement: its flows get no test case</span>}
      </div>
      {u.flows.length === 0 && <p className="text-sm text-slate">No flows yet.</p>}
      <ol aria-label={`Flows of ${u.name}`} className="space-y-2">
        {FLOW_KINDS.flatMap((k) => u.flows.filter((f) => f.kind === k.value)).map((f) => (
          <FlowRow key={`${f.id}:${f.kind}:${f.text}`} flow={f} disabled={disabled} change={change} />
        ))}
      </ol>
      {!disabled && (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-rule pt-3"
          onSubmit={(e) => {
            e.preventDefault()
            change({ action: 'add', use_case: u.name, kind, text: text.trim() })
            setText('')
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`new-kind-${slug}`}>Kind</Label>
            <select id={`new-kind-${slug}`} className={cn(fieldClass, 'h-9')} value={kind} onChange={(e) => setKind(e.target.value as FlowKind)}>
              {FLOW_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-40 flex-1 space-y-1">
            <Label htmlFor={`new-text-${slug}`}>New flow for {u.name}</Label>
            <Input id={`new-text-${slug}`} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <Button type="submit" variant="secondary" disabled={!text.trim()}>
            <PlusIcon /> Add flow
          </Button>
        </form>
      )}
    </li>
  )
}

function FlowRow({ flow, disabled, change }: { flow: UseCase['flows'][number]; disabled: boolean; change: Change }) {
  const [kind, setKind] = useState(flow.kind)
  const [text, setText] = useState(flow.text)
  const dirty = kind !== flow.kind || text.trim() !== flow.text
  return (
    <li className="flex flex-wrap items-center gap-2">
      <select aria-label="Flow kind" className={cn(fieldClass, 'h-9 w-40')} value={kind} disabled={disabled} onChange={(e) => setKind(e.target.value as FlowKind)}>
        {FLOW_KINDS.map((k) => (
          <option key={k.value} value={k.value}>
            {k.label}
          </option>
        ))}
      </select>
      <Input aria-label="Flow" className="min-w-40 flex-1" maxLength={500} value={text} disabled={disabled} onChange={(e) => setText(e.target.value)} />
      {dirty && (
        <Button size="icon" variant="ghost" aria-label="Save flow" disabled={disabled || !text.trim()} onClick={() => change({ action: 'edit', id: flow.id, kind, text: text.trim() })}>
          <SaveIcon />
        </Button>
      )}
      <Button size="icon" variant="ghost" aria-label="Delete flow" disabled={disabled} onClick={() => change({ action: 'delete', id: flow.id })}>
        <Trash2Icon />
      </Button>
    </li>
  )
}

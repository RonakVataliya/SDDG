import { PlusIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import type { DesignDecomposition, ObjectDesign, ObjectDesignDerived } from '@/api/client'
import { useDesign } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { fieldClass, Input, Label } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useWorkspace } from '@/routes/workspace-layout'
import { DrawnDiagram, slugFor } from './decomposition-editor'
import type { EditorProps } from './design-page'

type Node = ObjectDesign['nodes'][number]
type Reuse = ObjectDesign['reuse'][number]
const NODE_KINDS = [
  ['device', 'Device'],
  ['execution_environment', 'Execution environment'],
] as const
const MECHANISMS = [
  ['', 'Not stated'],
  ['inheritance', 'Inheritance'],
  ['delegation', 'Delegation'],
] as const

/** Object design (Lecture 25): the subsystems' interfaces (read-only, from System design), the deployment nodes and
 *  what runs on each, and reuse notes. The component and deployment diagrams are drawn when it is confirmed. */
export function ObjectDesignEditor({ content, derived, dirty, disabled, confirmed, onChange }: EditorProps) {
  const { project } = useWorkspace()
  const design = useDesign(project.id)
  // Object design unlocks only once the decomposition is confirmed, and the page has loaded the sections already.
  const { subsystems } = design.data!.sections.find((s) => s.kind === 'decomposition')!.content as DesignDecomposition
  const nameOf = new Map(subsystems.map((s) => [s.id, s.name]))
  const { nodes, links, reuse } = content as ObjectDesign
  const summary = derived as ObjectDesignDerived | null
  const [adding, setAdding] = useState('')

  const update = (patch: Partial<ObjectDesign>) => onChange({ nodes, links, reuse, ...patch })
  const changeNode = (id: string, patch: Partial<Node>) => update({ nodes: nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) })
  const removeNode = (id: string) =>
    update({ nodes: nodes.filter((n) => n.id !== id), links: links.filter((l) => l.source !== id && l.target !== id) })
  const setReuse = (subsystemId: string, patch: Partial<Reuse>) => {
    const old = reuse.find((r) => r.subsystem_id === subsystemId) ?? { subsystem_id: subsystemId, component: '', pattern: '', mechanism: '' as const }
    const next = { ...old, ...patch }
    const rest = reuse.filter((r) => r.subsystem_id !== subsystemId)
    update({ reuse: next.component || next.pattern || next.mechanism ? [...rest, next] : rest })
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="space-y-4">
        <section aria-label="Interface specification" className="space-y-2">
          <h4 className="text-sm font-semibold">Interface specification</h4>
          <p className="text-xs text-slate">
            Each subsystem provides its services and requires the services of the subsystems it depends on. Change them in Subsystem decomposition.
          </p>
          <ul className="grid gap-2 xl:grid-cols-2">
            {subsystems.map((s) => (
              <li key={s.id} className="rounded-xl border border-rule bg-field p-3 text-sm">
                <h5 className="font-medium">
                  {s.name} <span className="text-xs font-normal text-slate">layer {s.layer}</span>
                </h5>
                <p className="mt-1 text-xs font-medium text-slate">Provides</p>
                <ul className="list-disc pl-4">
                  {s.services.map((v) => (
                    <li key={v.name}>
                      {v.name}
                      {v.operations.length > 0 && <span className="text-slate">: {v.operations.join(', ')}</span>}
                    </li>
                  ))}
                  {!s.services.length && <li className="text-slate">No services</li>}
                </ul>
                <p className="mt-1 text-xs font-medium text-slate">Requires</p>
                <p>{s.depends_on.map((d) => nameOf.get(d)).join(', ') || <span className="text-slate">Nothing</span>}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Deployment" className="space-y-2">
          <h4 className="text-sm font-semibold">Deployment</h4>
          {nodes.length === 0 && (
            <p className="rounded-lg border border-dashed border-rule-strong p-4 text-center text-sm text-slate">
              No nodes yet. Add the devices and execution environments the subsystems run on.
            </p>
          )}
          <ul className="grid gap-3 xl:grid-cols-2">
            {nodes.map((n) => (
              <li key={n.id} data-node={n.id} className="space-y-2 rounded-xl border border-rule bg-field p-3">
                <div className="flex items-end gap-2">
                  <div className="flex-1 space-y-1">
                    <Label htmlFor={`node-name-${n.id}`}>Node name</Label>
                    <Input id={`node-name-${n.id}`} maxLength={80} value={n.name} disabled={disabled} onChange={(e) => changeNode(n.id, { name: e.target.value })} />
                  </div>
                  <Button variant="ghost" size="icon" aria-label={`Remove ${n.name}`} disabled={disabled} onClick={() => removeNode(n.id)}>
                    <XIcon />
                  </Button>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`node-kind-${n.id}`}>Kind</Label>
                  <select
                    id={`node-kind-${n.id}`}
                    className={cn(fieldClass, 'h-9')}
                    value={n.kind}
                    disabled={disabled}
                    onChange={(e) => changeNode(n.id, { kind: e.target.value as Node['kind'] })}
                  >
                    {NODE_KINDS.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5" disabled={disabled}>
                  <legend className="mb-1 text-sm font-medium">Runs</legend>
                  {subsystems.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        aria-label={`${n.name} runs ${s.name}`}
                        checked={n.subsystem_ids.includes(s.id)}
                        onCheckedChange={(on) =>
                          changeNode(n.id, { subsystem_ids: on === true ? [...n.subsystem_ids, s.id] : n.subsystem_ids.filter((i) => i !== s.id) })
                        }
                      />
                      {s.name}
                    </label>
                  ))}
                </fieldset>
              </li>
            ))}
          </ul>
          {!disabled && (
            <div className="flex items-end gap-2">
              <div className="flex-1 space-y-1">
                <Label htmlFor="add-node">New node</Label>
                <Input id="add-node" maxLength={80} placeholder="e.g. Application server" value={adding} onChange={(e) => setAdding(e.target.value)} />
              </div>
              <Button
                variant="secondary"
                disabled={!adding.trim()}
                onClick={() => {
                  const id = slugFor(adding, nodes.map((n) => n.id))
                  update({ nodes: [...nodes, { id, name: adding.trim(), kind: 'device', subsystem_ids: [] }] })
                  setAdding('')
                }}
              >
                <PlusIcon /> Add node
              </Button>
            </div>
          )}

          {nodes.length > 1 && (
            <fieldset className="space-y-2" disabled={disabled}>
              <legend className="text-sm font-medium">Links between nodes</legend>
              {links.map((l, i) => {
                const setLink = (patch: Partial<typeof l>) => update({ links: links.map((x, j) => (j === i ? { ...x, ...patch } : x)) })
                return (
                  <div key={i} className="flex flex-wrap items-end gap-2">
                    {(['source', 'target'] as const).map((end) => (
                      <div key={end} className="space-y-1">
                        <Label htmlFor={`link-${end}-${i}`}>{end === 'source' ? 'From' : 'To'}</Label>
                        <select id={`link-${end}-${i}`} className={cn(fieldClass, 'h-9')} value={l[end]} onChange={(e) => setLink({ [end]: e.target.value })}>
                          {nodes.map((n) => (
                            <option key={n.id} value={n.id}>
                              {n.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                    <div className="min-w-32 flex-1 space-y-1">
                      <Label htmlFor={`link-label-${i}`}>Label</Label>
                      <Input id={`link-label-${i}`} maxLength={80} placeholder="e.g. HTTPS" value={l.label} onChange={(e) => setLink({ label: e.target.value })} />
                    </div>
                    <Button variant="ghost" size="icon" aria-label={`Remove link ${i + 1}`} onClick={() => update({ links: links.filter((_, j) => j !== i) })}>
                      <XIcon />
                    </Button>
                  </div>
                )
              })}
              <Button variant="secondary" size="sm" onClick={() => update({ links: [...links, { source: nodes[0].id, target: nodes[1].id, label: '' }] })}>
                <PlusIcon /> Add link
              </Button>
            </fieldset>
          )}
        </section>

        <section aria-label="Reuse" className="space-y-2">
          <h4 className="text-sm font-semibold">Reuse</h4>
          <p className="text-xs text-slate">Optional: an off-the-shelf component or a design pattern a subsystem uses, and whether it reuses by inheritance or delegation.</p>
          <fieldset className="space-y-2" disabled={disabled}>
            <legend className="sr-only">Reuse notes per subsystem</legend>
            {subsystems.map((s) => {
              const r = reuse.find((x) => x.subsystem_id === s.id)
              return (
                <div key={s.id} className="grid gap-2 rounded-xl border border-rule bg-field p-3 sm:grid-cols-3">
                  <h5 className="font-medium sm:col-span-3">{s.name}</h5>
                  <div className="space-y-1">
                    <Label htmlFor={`reuse-component-${s.id}`}>Off-the-shelf component</Label>
                    <Input id={`reuse-component-${s.id}`} maxLength={200} value={r?.component ?? ''} onChange={(e) => setReuse(s.id, { component: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`reuse-pattern-${s.id}`}>Design pattern</Label>
                    <Input id={`reuse-pattern-${s.id}`} maxLength={200} value={r?.pattern ?? ''} onChange={(e) => setReuse(s.id, { pattern: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`reuse-mechanism-${s.id}`}>Reuse by</Label>
                    <select
                      id={`reuse-mechanism-${s.id}`}
                      className={cn(fieldClass, 'h-9')}
                      value={r?.mechanism ?? ''}
                      onChange={(e) => setReuse(s.id, { mechanism: e.target.value as Reuse['mechanism'] })}
                    >
                      {MECHANISMS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )
            })}
          </fieldset>
        </section>
      </div>

      <aside className="space-y-4">
        <section aria-label="Hints" className="rounded-xl border border-rule bg-field p-3">
          <h4 className="text-sm font-semibold">Hints</h4>
          <p className="mt-1 text-xs text-slate">Place every subsystem on a node. These never block confirming.</p>
          {dirty && <p className="mt-1 text-xs text-slate">Hints reflect the last saved version.</p>}
          {summary && summary.warnings.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-4 text-sm">
              {summary.warnings.map((w) => (
                <li key={w.message}>{w.message}</li>
              ))}
            </ul>
          )}
        </section>
        {(['subsystem_component', 'deployment'] as const).map((type) => (
          <section key={type} aria-label={type === 'deployment' ? 'Deployment diagram' : 'Component diagram'} className="rounded-xl border border-rule bg-field p-3">
            <h4 className="text-sm font-semibold">{type === 'deployment' ? 'Deployment diagram' : 'Component diagram'}</h4>
            {confirmed ? (
              <DrawnDiagram projectId={project.id} type={type} />
            ) : (
              <p className="mt-1 text-xs text-slate">Drawn from your design when you confirm this section.</p>
            )}
          </section>
        ))}
      </aside>
    </div>
  )
}

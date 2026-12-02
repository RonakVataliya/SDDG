import { CheckIcon, ChevronDownIcon, LockIcon } from 'lucide-react'
import { Link } from 'react-router'
import { cn, plural } from '@/lib/utils'
import { useWorkspace } from '@/routes/workspace-layout'

const HOW = [
  ['Find requirements', 'The AI splits your text or document into numbered requirements and flags vague ones. Takes a few seconds.'],
  ['You review and confirm', 'Edit, add or delete anything. Nothing is drawn until you confirm.'],
  ['Pick diagrams', 'The AI then extracts only what those diagrams need, and draws them.'],
]

/** The Requirements stage's own steps, as buttons: add, review, then choose diagrams (which opens Analysis). Each
 *  unlocks once the one before it has something to show. "How this works" stays folded until asked for. */
export function RequirementSteps({ current }: { current: 'input' | 'review' }) {
  const { project } = useWorkspace()
  const n = project.statement_count
  const steps = [
    { id: 'input', to: '../input', label: 'Add requirements', hint: 'Paste text or upload an SRS', done: n > 0, locked: '' },
    {
      id: 'review', to: '../review', label: 'Review requirements', done: !!project.confirmed,
      hint: n ? `${plural(n, 'requirement')}${project.confirmed ? ', confirmed' : ' to confirm'}` : 'Nothing to review yet',
      locked: n ? '' : 'Add requirements first',
    },
    { id: 'generate', to: '../generate', label: 'Choose diagrams', hint: 'Opens Analysis', done: false, locked: project.confirmed ? '' : 'Confirm the requirements first' },
  ]
  return (
    <div className="space-y-3">
      <nav aria-label="Requirements steps" className="rounded-xl border border-rule bg-surface p-2">
        <ol className="space-y-1">
          {steps.map((s, i) => {
            const here = s.id === current
            const body = (
              <>
                <span
                  className={cn(
                    'grid size-7 shrink-0 place-items-center rounded-full border-[1.5px] font-mono text-[11px] font-semibold',
                    here ? 'border-accent bg-accent text-on-ink' : s.done ? 'border-ink text-ink' : 'border-rule-strong text-slate',
                    s.locked && 'border-dashed',
                  )}
                >
                  {s.locked ? <LockIcon className="size-3" aria-hidden /> : s.done && !here ? <CheckIcon className="size-3.5" strokeWidth={3} aria-hidden /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className={cn('block text-[14px]', here ? 'font-semibold text-ink' : 'font-medium')}>{s.label}</span>
                  <span className="block text-[12px] text-slate">{s.locked || s.hint}</span>
                </span>
              </>
            )
            return (
              <li key={s.id}>
                {s.locked ? (
                  <span aria-disabled className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2.5 text-slate">
                    {body}
                  </span>
                ) : (
                  <Link
                    to={s.to}
                    aria-current={here ? 'step' : undefined}
                    className={cn('flex items-center gap-3 rounded-lg px-3 py-2.5', here ? 'bg-accent-wash' : 'hover:bg-ink/5')}
                  >
                    {body}
                  </Link>
                )}
              </li>
            )
          })}
        </ol>
      </nav>
      <details className="group rounded-xl border border-rule bg-surface">
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[13.5px] font-medium [&::-webkit-details-marker]:hidden">
          How this works
          <ChevronDownIcon className="size-4 text-slate transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <ol className="space-y-3 border-t border-rule px-4 py-3">
          {HOW.map(([t, d], i) => (
            <li key={t} className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full border-[1.5px] border-rule-strong font-mono text-[11px]">{i + 1}</span>
              <span>
                <span className="block text-[13px] font-semibold">{t}</span>
                <span className="block text-[12px] text-slate">{d}</span>
              </span>
            </li>
          ))}
        </ol>
      </details>
    </div>
  )
}

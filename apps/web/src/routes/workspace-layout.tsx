import { CheckIcon, ChevronRightIcon, LockIcon } from 'lucide-react'
import { Fragment } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useOutletContext, useParams } from 'react-router'
import type { DesignSection, Project } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { useDesign, useDiagrams, useFlagSummary, useProject } from '@/api/queries'
import { Badge } from '@/components/ui/badge'
import { Notice } from '@/components/ui/notice'
import { PageLoading, Spinner } from '@/components/ui/spinner'
import { projectStage } from '@/features/projects/stage'
import { OutOfDateBanner } from '@/features/viewer/out-of-date-banner'
import { cn, plural } from '@/lib/utils'
import { NotFoundPage } from './not-found-page'

type StepState = 'done' | 'open' | 'locked' | 'working'
type Step = { n: number; to: string; label: string; state: StepState; pages: string[] }

/** The design workflow taught in IT314 (Lectures 24-25): each stage is built from the one before it, and a later one
 *  is marked out of date when an earlier one changes. Stages can be revisited in any order once unlocked. */
function buildSteps(project: Project, design?: DesignSection[]): Step[] {
  const stage = projectStage(project)
  const confirmed = (kind: string) => design?.some((s) => s.kind === kind && s.status === 'confirmed')
  return [
    {
      n: 1, to: 'input', label: 'Requirements', pages: ['input', 'review'], // input and review link to each other
      state: stage === 'extracting' ? 'working' : project.confirmed ? 'done' : 'open',
    },
    { n: 2, to: 'generate', label: 'Analysis', pages: ['generate', 'diagrams'], state: !project.confirmed ? 'locked' : project.diagram_count ? 'done' : 'open' },
    { n: 3, to: 'design', label: 'System design', pages: ['design'], state: !project.confirmed ? 'locked' : confirmed('decomposition') ? 'done' : 'open' },
    { n: 4, to: 'object-design', label: 'Object design', pages: ['object-design'], state: !confirmed('decomposition') ? 'locked' : confirmed('object_design') ? 'done' : 'open' },
    // Tests work straight from the requirements, so they do not wait for the design.
    { n: 5, to: 'tests', label: 'Test cases', pages: ['tests'], state: project.statement_count && stage !== 'extracting' ? 'open' : 'locked' },
    { n: 6, to: 'coverage', label: 'Hand over', pages: ['coverage'], state: 'open' },
  ]
}

/** The 6 stages drawn as a tiny flow diagram: nodes joined by arrows, dashed once the path is locked. */
function Pipeline({ steps, area }: { steps: Step[]; area: string }) {
  return (
    <nav aria-label="Project steps" className="overflow-x-auto">
      <ol className="flex items-center">
        {steps.map((s, i) => {
          const locked = s.state === 'locked'
          const node = (current: boolean) => (
            <>
              <span
                className={cn(
                  'grid size-7 shrink-0 place-items-center rounded-full border-[1.5px] font-mono text-[11px] font-semibold',
                  current
                    ? 'border-accent bg-accent text-on-ink shadow-[0_0_0_4px_var(--accent-wash)]'
                    : s.state === 'done'
                      ? 'border-ink text-ink'
                      : locked
                        ? 'border-dashed border-rule-strong text-slate'
                        : 'border-rule-strong bg-field text-slate',
                )}
              >
                {s.state === 'working' ? (
                  <Spinner className={cn('size-3.5', current && 'text-on-ink')} label="In progress" />
                ) : s.state === 'done' && !current ? (
                  <CheckIcon className="size-3.5" strokeWidth={3} aria-label="Done" />
                ) : locked && !current ? (
                  <LockIcon className="size-3" aria-label="Locked" />
                ) : (
                  String(s.n).padStart(2, '0')
                )}
              </span>
              <span className={cn('text-[13px] whitespace-nowrap', current ? 'font-semibold text-ink' : s.state === 'done' ? 'text-ink-2' : 'text-slate')}>
                {s.label}
              </span>
            </>
          )
          const next = steps[i + 1]
          return (
            <Fragment key={s.label}>
              <li>
                {locked ? (
                  <span aria-disabled title={`${s.label}: locked until the stage before it is done`} className="flex cursor-not-allowed items-center gap-2.5 px-1 py-1">
                    {node(false)}
                  </span>
                ) : (
                  <Link to={s.to} aria-current={s.pages.includes(area) ? 'page' : undefined} className="flex items-center gap-2.5 rounded-full px-1 py-1 hover:bg-ink/5">
                    {node(s.pages.includes(area))}
                  </Link>
                )}
              </li>
              {next && (
                <li aria-hidden className="mx-3 flex items-center">
                  <span className={cn('h-[1.5px] w-10', next.state === 'locked' ? 'bg-[repeating-linear-gradient(90deg,var(--rule-strong)_0_5px,transparent_5px_9px)]' : 'bg-ink')} />
                  <span className={cn('border-y-4 border-l-[6px] border-y-transparent', next.state === 'locked' ? 'border-l-rule-strong' : 'border-l-ink')} />
                </li>
              )}
            </Fragment>
          )
        })}
      </ol>
    </nav>
  )
}

type Area = { to: string; label: string; locked?: string }

/** Areas that support every stage, not stages themselves: one quieter row under the stage strip. */
function buildAreas(project: Project): Area[] {
  const areas: Area[] = [
    // Every diagram of the project, whatever stage drew it, in the viewer's list.
    { to: 'diagrams', label: 'Diagrams', locked: project.diagram_count > 0 ? undefined : 'No diagrams yet' },
    { to: 'backlog', label: 'Backlog' }, // user stories, next to the requirements they come from
    { to: 'items', label: 'Building blocks', locked: project.item_count > 0 ? undefined : 'Nothing extracted yet' },
    { to: 'search', label: 'Search' },
  ]
  areas.push({ to: 'members', label: 'Members' })
  if (project.role === 'owner') areas.push({ to: 'activity', label: 'Activity' }) // the log is for Owners and administrators
  if (project.is_owner) areas.push({ to: 'settings', label: 'Settings' })
  return areas
}

function AreaNav({ projectId, areas }: { projectId: string; areas: Area[] }) {
  return (
    <nav aria-label="Project areas" className="ml-auto overflow-x-auto">
      <ul className="flex items-center gap-0.5">
        {areas.map((a) => (
          <li key={a.to}>
            {a.locked ? (
              <span
                aria-disabled
                title={a.locked}
                className="flex cursor-not-allowed items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[13px] whitespace-nowrap text-slate opacity-70"
              >
                <LockIcon className="size-3" aria-label="Locked" /> {a.label}
              </span>
            ) : (
              <NavLink
                to={`/projects/${projectId}/${a.to}`}
                className={({ isActive }) =>
                  cn(
                    'block rounded-full px-2.5 py-1.5 text-[13px] whitespace-nowrap',
                    isActive ? 'bg-accent-wash font-semibold text-accent-deep' : 'text-ink-2 hover:bg-ink/5 hover:text-ink',
                  )
                }
              >
                {a.label}
              </NavLink>
            )}
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** The project's name and counts, and its areas, in the app's top bar (one row instead of three). */
export function ProjectBar({ projectId }: { projectId: string }) {
  const { data: project } = useProject(projectId)
  const { data: flagSummary } = useFlagSummary(projectId)
  if (!project) return null
  const openFlags = (flagSummary ?? []).reduce((n, s) => n + s.open, 0)
  return (
    <>
      <div className="flex min-w-0 items-center gap-2 border-l border-rule pl-5">
        <Link to="/projects" className="text-[13px] text-slate hover:text-ink hover:underline">
          Projects
        </Link>
        <ChevronRightIcon className="size-3.5 shrink-0 text-slate" aria-hidden />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-[16px] leading-tight font-semibold">{project.name}</h1>
            <Badge className="capitalize">{project.role}</Badge>
            {project.archived_at && <Badge tone="amber">Archived</Badge>}
          </div>
          <p className="truncate text-[12px] text-slate">
            {plural(project.statement_count, project.confirmed ? 'confirmed requirement' : 'requirement')}
            {project.diagram_count > 0 && ` · ${plural(project.diagram_count, 'diagram')}`}
            {openFlags > 0 && <span className="text-amber"> · {plural(openFlags, 'open flag')}</span>}
          </p>
        </div>
      </div>
      <AreaNav projectId={project.id} areas={buildAreas(project)} />
    </>
  )
}

/** Pages that came from the older panel layout get the same card frame the pipeline pages draw themselves. */
const FRAMED = ['tests', 'design', 'object-design', 'backlog', 'coverage', 'search', 'members', 'activity', 'settings']

export type WorkspaceContext = { project: Project }
export const useWorkspace = () => useOutletContext<WorkspaceContext>()
/** Editors and Owners change things; a Viewer reads, comments and exports. The server refuses the rest (403). */
export const useCanEdit = () => useWorkspace().project.role !== 'viewer'

export function WorkspaceLayout() {
  const { projectId = '' } = useParams()
  const { data: project, isPending, error } = useProject(projectId)
  const { data: design } = useDesign(projectId)
  const { pathname } = useLocation()
  const area = pathname.split('/')[3] ?? ''

  if (isPending) return <PageLoading label="Loading project" />
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />
  if (!project)
    return (
      <div className="mx-auto max-w-4xl px-4 py-10">
        <Notice tone="error" title="Couldn't load this project">
          {errorMessage(error)}
        </Notice>
      </div>
    )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-rule bg-surface px-4 py-2 sm:px-7">
        <div className="mx-auto w-fit max-w-full">
          <Pipeline steps={buildSteps(project, design?.sections)} area={area} />
        </div>
      </div>
      {project.role === 'viewer' && (
        <div className="border-b border-rule bg-surface px-4 py-2 sm:px-7">
          <Notice tone="warning" title="You're a Viewer">
            You can read, comment and export. Ask an Owner on the Members page if you need to make changes.
          </Notice>
        </div>
      )}
      <OutOfDateBanner projectId={project.id} confirmed={!!project.confirmed} canGenerate={project.role !== 'viewer'} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {FRAMED.includes(area) ? (
          <div className="mx-auto flex w-full max-w-[1400px] min-h-0 flex-1 flex-col p-4 sm:px-7 sm:py-5">
            <section className="flex min-w-0 flex-1 flex-col rounded-xl border border-rule bg-surface p-5">
              <Outlet context={{ project } satisfies WorkspaceContext} />
            </section>
          </div>
        ) : (
          <Outlet context={{ project } satisfies WorkspaceContext} />
        )}
      </div>
    </div>
  )
}

/** /projects/:id picks the step the project is waiting on. */
export function WorkspaceIndex() {
  const { project } = useWorkspace()
  const { projectId = '' } = useParams()
  const { data: diagrams, isPending } = useDiagrams(projectId)
  const stage = projectStage(project)
  if (stage === 'done') {
    if (isPending) return <PageLoading />
    return <Navigate to={diagrams?.[0] ? `diagrams/${diagrams[0].id}` : 'generate'} replace />
  }
  const to = { input: 'input', extracting: 'input', failed: 'input', review: 'review', generate: 'generate' }[stage]
  return <Navigate to={to} replace />
}

/** /projects/:id/diagrams opens the viewer on the newest diagram; its list holds the rest. None yet: Analysis. */
export function DiagramsIndex() {
  const { projectId = '' } = useParams()
  const { data: diagrams, isPending } = useDiagrams(projectId)
  if (isPending) return <PageLoading />
  return <Navigate to={diagrams?.[0] ? diagrams[0].id : '../generate'} replace />
}

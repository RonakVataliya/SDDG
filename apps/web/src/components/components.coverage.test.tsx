import { configure, act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Job } from '@/api/client'
import { serverStatus } from '@/lib/server-status'
import { clearToasts, toast } from '@/lib/toast'
import { AppearanceMenu, ThemeSwitch } from './appearance'
import { JobProgress } from './job-progress'
import { ServerWakingBanner } from './server-waking-banner'
import { Toaster } from './ui/toaster'

// The whole suite runs in parallel and the mock API can be slow under load: give waits a real budget, like the other
// page tests do.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })

const job = (over: Partial<Job>): Job =>
  ({
    id: 'job_1', kind: 'generation', status: 'running', queue_position: null,
    progress: { step: 1, total: 3, label: 'Working' }, diagram_types: [], diagram_ids: [], error: null,
    created_at: '2026-01-01T00:00:00Z', started_at: '2026-01-01T00:00:00Z', finished_at: null, ...over,
  }) as Job

afterEach(() => {
  vi.useRealTimers()
  act(() => serverStatus.setWaking(false))
  clearToasts()
})

describe('appearance controls', () => {
  it('the compact switch changes the theme', async () => {
    const user = userEvent.setup()
    render(<ThemeSwitch />)
    await user.click(screen.getByRole('radio', { name: 'Light' }))
    expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('radio', { name: 'System' }))
  })

  it('the menu changes theme and accent, and its icon follows the theme', async () => {
    const user = userEvent.setup()
    render(<AppearanceMenu />)
    await user.click(screen.getByRole('button', { name: 'Appearance' }))
    await user.click(screen.getByRole('radio', { name: /Dark/ }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('button', { name: 'Appearance' }).querySelector('.lucide-moon')).not.toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Orange' }))
    expect(document.documentElement.dataset.accent).toBe('orange')
    expect(screen.getByRole('radio', { name: 'Orange' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('radio', { name: /System/ }))
    await user.click(screen.getByRole('radio', { name: 'Blue' }))
  })
})

describe('job progress', () => {
  it('shows a finished job at full width, with the time it took', () => {
    render(<JobProgress job={job({ status: 'succeeded', finished_at: '2026-01-01T00:01:05Z' })} title="Done" />)
    expect(screen.getByRole('progressbar').firstElementChild).toHaveStyle({ width: '100%' })
    expect(screen.getByText('Working · step 1 of 3 · 1:05')).toBeInTheDocument()
  })

  it('shows a small bar and no step count when the total is unknown, and 0:00 with no start time', () => {
    render(
      <JobProgress job={job({ progress: { step: 0, total: 0, label: 'Starting' }, started_at: null, created_at: '' as string })} title="T">
        <p>extra</p>
      </JobProgress>,
    )
    expect(screen.getByRole('progressbar').firstElementChild).toHaveStyle({ width: '4%' })
    expect(screen.getByText('Starting · 0:00')).toBeInTheDocument()
    expect(screen.getByText('extra')).toBeInTheDocument()
  })

  it('queued: says how many jobs are ahead', () => {
    const { rerender } = render(<JobProgress job={job({ status: 'queued', queue_position: 3 })} title="T" />)
    expect(screen.getByText('Queued, position 3')).toBeInTheDocument()
    expect(screen.getByText('All AI slots are busy. Yours starts after 2 more jobs.')).toBeInTheDocument()
    rerender(<JobProgress job={job({ status: 'queued', queue_position: 2 })} title="T" />)
    expect(screen.getByText('All AI slots are busy. Yours starts after 1 more job.')).toBeInTheDocument()
    rerender(<JobProgress job={job({ status: 'queued', queue_position: null })} title="T" />)
    expect(screen.getByText('Queued')).toBeInTheDocument()
    expect(screen.getByText('All AI slots are busy. Yours is next.')).toBeInTheDocument()
  })

  it('failed: shows the error, or a general one', () => {
    const { rerender } = render(<JobProgress job={job({ status: 'failed', error: 'AI timed out' })} title="T" />)
    expect(screen.getByText('AI timed out')).toBeInTheDocument()
    rerender(<JobProgress job={job({ status: 'failed', error: null })} title="T" />)
    expect(screen.getByText('The job failed.')).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('a running job ticks its clock every second', () => {
    vi.useFakeTimers()
    vi.setSystemTime('2026-01-01T00:00:10Z')
    render(<JobProgress job={job({})} title="T" />)
    expect(screen.getByText('Working · step 1 of 3 · 0:10')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByText('Working · step 1 of 3 · 0:11')).toBeInTheDocument()
  })
})

describe('server waking banner', () => {
  it('is hidden while the server answers', () => {
    const { container } = render(<ServerWakingBanner />)
    expect(container).toBeEmptyDOMElement()
  })

  it('appears while the server wakes, shows the wait after 5 seconds, and hides once it answers', () => {
    vi.useFakeTimers()
    render(<ServerWakingBanner />)
    act(() => serverStatus.setWaking(true))
    expect(screen.getByText('The server is waking up.')).toBeInTheDocument()
    expect(screen.queryByText(/retrying/)).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.getByText('retrying · 5s')).toBeInTheDocument()
    act(() => serverStatus.setWaking(false))
    expect(screen.queryByText('The server is waking up.')).not.toBeInTheDocument()
  })

  it('a tick that lands after the server answered, before the banner hides, does not break', async () => {
    // Only the banner's interval is faked, so React still re-renders on its own schedule.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    render(<ServerWakingBanner />)
    act(() => serverStatus.setWaking(true))
    // Flip the flag outside act, then run the pending tick before React has re-rendered.
    serverStatus.setWaking(false)
    vi.advanceTimersByTime(1000)
    await waitFor(() => expect(screen.queryByText('The server is waking up.')).not.toBeInTheDocument())
  })
})

describe('toaster', () => {
  it('shows errors as alerts and others as status, and dismisses on click', async () => {
    const user = userEvent.setup()
    render(<Toaster />)
    act(() => {
      toast('Saved')
      toast('Could not save', 'error')
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save')
    expect(screen.getByRole('status')).toHaveTextContent('Saved')
    await user.click(screen.getAllByRole('button', { name: 'Dismiss' })[0])
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
  })
})

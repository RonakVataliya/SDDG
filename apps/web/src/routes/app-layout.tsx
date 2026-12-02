import { ChevronRightIcon, EllipsisIcon, LogOutIcon, ShieldCheckIcon } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useState } from 'react'
import { Link, Outlet, useMatch, useNavigate } from 'react-router'
import { AppearanceMenu } from '@/components/appearance'
import { ServerWakingBanner } from '@/components/server-waking-banner'
import { Toaster } from '@/components/ui/toaster'
import { Wordmark } from '@/components/wordmark'
import { NotificationBell } from '@/features/notifications/notification-bell'
import { useAuth } from '@/features/auth/auth-context'
import { useMe, useUnreadCount } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { ProjectBar } from './workspace-layout'

const item = 'flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-[13px] outline-none data-[highlighted]:bg-ink/5'
/** Whether the menu was left open, per device. */
export const MENU_KEY = 'sddg.menu'

/** Admin console, appearance, notifications and the account, folded behind one button so the bar stays one row. */
function AppMenu() {
  const { session, signOut } = useAuth()
  const me = useMe()
  const navigate = useNavigate()
  const unread = useUnreadCount().data?.count ?? 0
  const [open, setOpen] = useState(() => localStorage.getItem(MENU_KEY) === 'open')
  const initials = (session?.email ?? '?').slice(0, 2).toUpperCase()
  const toggle = () => {
    localStorage.setItem(MENU_KEY, open ? 'closed' : 'open')
    setOpen(!open)
  }

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      {open && (
        <div id="app-menu" className="rise flex items-center gap-1.5">
          {me.data?.is_admin && (
            <Button asChild variant="secondary" size="sm">
              <Link to="/admin/users">Admin console</Link>
            </Button>
          )}
          <AppearanceMenu />
          <NotificationBell />
          <DropdownMenu.Root>
            <DropdownMenu.Trigger
              aria-label={`${initials}, Account`}
              className="grid size-8 place-items-center rounded-full bg-accent text-[12px] font-semibold text-on-ink"
            >
              {initials}
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={8} className="z-50 min-w-56 rounded-xl border border-rule bg-surface p-1.5 shadow-[var(--shadow)]">
                <p className="truncate px-2.5 pt-1.5 pb-2 text-[12px] text-slate">{session?.email}</p>
                <DropdownMenu.Item className={item} onSelect={() => navigate('/privacy')}>
                  <ShieldCheckIcon className="size-4" /> Privacy Policy
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className={item}
                  onSelect={async () => {
                    await signOut()
                    navigate('/login', { replace: true })
                  }}
                >
                  <LogOutIcon className="size-4" /> Log out
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? 'app-menu' : undefined}
        aria-label={open ? 'Hide menu' : unread ? `Show menu, ${unread} unread notifications` : 'Show menu'}
        title={open ? 'Hide menu' : 'Account, appearance and notifications'}
        onClick={toggle}
        className="relative grid size-9 place-items-center rounded-full border border-rule text-ink-2 hover:bg-ink/5"
      >
        {open ? <ChevronRightIcon className="size-4" /> : <EllipsisIcon className="size-4" />}
        {!open && unread > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 size-2.5 rounded-full border-2 border-surface bg-danger" />}
      </button>
    </div>
  )
}

export function AppLayout() {
  const projectId = useMatch('/projects/:projectId/*')?.params.projectId
  return (
    // The window never scrolls: the bar stays put and only the page under it scrolls, when it is longer.
    <div className="flex h-dvh flex-col">
      <header className="z-30 shrink-0 border-b border-rule bg-surface/95 backdrop-blur">
        <div className="flex min-h-14 items-center gap-x-5 gap-y-1 px-4 py-1.5 sm:px-5">
          <Link to="/projects" aria-label="SDDG projects" className="shrink-0">
            <Wordmark />
          </Link>
          {projectId && <ProjectBar projectId={projectId} />}
          <AppMenu />
        </div>
        <ServerWakingBanner />
      </header>
      <main className="flex min-h-0 flex-1 flex-col overflow-auto">
        <Outlet />
      </main>
      <Toaster />
    </div>
  )
}

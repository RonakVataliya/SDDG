import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router/dom'
import { AuthProvider } from '@/features/auth/auth-context'
import { env } from '@/lib/env'
import { createQueryClient } from '@/lib/query-client'
import { router } from '@/routes/router'
import './index.css'

async function start() {
  if (env.useMocks) {
    // MSW's worker unregisters itself when its last tab closes. If the next page loads before that finishes, MSW
    // sees a worker that does not control the page and reloads, again and again until it is gone (slow in
    // Firefox, so the GUI tests saw /login reload in a loop). Removing the old worker first lets MSW start cleanly.
    if (navigator.serviceWorker && !navigator.serviceWorker.controller) {
      const old = await navigator.serviceWorker.getRegistrations()
      await Promise.all(old.map((r) => r.unregister()))
    }
    const { worker } = await import('./mocks/browser')
    await worker.start({ onUnhandledRequest: 'bypass', quiet: true })
  }
  const queryClient = createQueryClient()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  )
}

void start()

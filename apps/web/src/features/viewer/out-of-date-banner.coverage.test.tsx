/** The out-of-date prompt names several diagram types in the plural. */
import { configure, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { getDb, markOutOfDate, save, type DiagramRow } from '@/mocks/db'
import { renderApp } from '@/test/render'
import { seedDiagram } from '@/test/seed'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

describe('OutOfDateBanner with several types', () => {
  it('says the diagrams are out of date', async () => {
    seedDiagram()
    const first = getDb().diagrams[0]
    getDb().diagrams.push({ ...first, id: 'dg_c', type: 'class', title: 'Library system · Class' } as DiagramRow)
    markOutOfDate('pr_1')
    save()
    renderApp('/projects/pr_1/diagrams/dg_1')
    const banner = await screen.findByText('Requirements changed')
    expect(banner.closest('[role]') ?? banner.parentElement).toHaveTextContent(/Use Case, Class diagrams are out of date\.|Class, Use Case diagrams are out of date\./)
  })
})

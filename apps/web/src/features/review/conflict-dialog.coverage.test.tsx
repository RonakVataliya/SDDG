/** The edit conflict dialog on its own: fallbacks for missing revision and time, editing the result, and closing. */
import { configure, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { StatementConflict } from '@/api/client'
import { ConflictDialog } from './conflict-dialog'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const BASE = 'The librarian shall issue a book.'
const conflict = (over: Partial<StatementConflict> = {}) =>
  ({
    base_revision: 3,
    changed_by: 'Priya',
    changed_at: null,
    current: { id: 'st_1', ref: 'R-001', text: 'The librarian shall issue two books.', label: null, source: { document: 'Pasted text', page: null, paragraph: 1 } },
    ...over,
  }) as StatementConflict

function setup(props: Partial<Parameters<typeof ConflictDialog>[0]> = {}) {
  const onCancel = vi.fn()
  const onUseTheirs = vi.fn()
  const onSave = vi.fn()
  render(
    <ConflictDialog conflict={conflict()} base={BASE} mine="The librarian shall issue a book quickly." saving={false}
      onCancel={onCancel} onUseTheirs={onUseTheirs} onSave={onSave} {...props} />,
  )
  return { onCancel, onUseTheirs, onSave, user: userEvent.setup(), dialog: screen.getByRole('dialog') }
}

describe('ConflictDialog', () => {
  it('assumes the next revision and leaves out the time when the server does not send them', async () => {
    const { dialog } = setup()
    expect(within(dialog).getByText('Priya saved revision 4 while you were editing revision 3. Nothing was overwritten.')).toBeInTheDocument()
    expect(within(dialog).getByRole('region', { name: "Priya's version · rev 4" })).toBeInTheDocument()
  })

  it('lets the merged result be edited, refuses an empty one and saves it trimmed', async () => {
    const { user, dialog, onSave } = setup()
    await user.click(within(dialog).getByRole('button', { name: 'Copy my change on top' }))
    const box = within(dialog).getByLabelText('Result text')
    const save = within(dialog).getByRole('button', { name: 'Save as rev 5' })
    await user.clear(box)
    expect(save).toBeDisabled()
    await user.type(box, '  The librarian shall issue two books quickly.  ')
    await user.click(save)
    expect(onSave).toHaveBeenCalledWith('The librarian shall issue two books quickly.')
  })

  it('shows a spinner and blocks both choices while saving', async () => {
    const { user, dialog } = setup({ saving: true })
    expect(within(dialog).getByRole('button', { name: "Use Priya's version" })).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: 'Copy my change on top' }))
    expect(within(dialog).getByLabelText('Saving')).toBeInTheDocument()
  })

  it('cancels on Escape', async () => {
    const { user, onCancel } = setup()
    await user.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

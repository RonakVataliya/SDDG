import { expect, test, type Page } from '@playwright/test'
import { areaNav, confirmedProject, createProject, generateUseCase, projectWithDiagram, signIn, submitRequirements } from './support/app'

const openStage = async (page: Page, name: string) => {
  const link = page.getByRole('navigation', { name: 'Project steps' }).getByRole('link', { name: new RegExp(name) })
  await link.click()
  await expect(link).toHaveAttribute('aria-current', 'page')
}

const openArea = async (page: Page, name: string) => {
  await areaNav(page).getByRole('link', { name }).click()
  await expect(areaNav(page).getByRole('link', { name })).toHaveAttribute('aria-current', 'page')
}

test.beforeEach(async ({ page }) => {
  await signIn(page, 'owner@sddg.test')
})

test('tests tab: pick requirements and generate draft test cases', async ({ page }) => {
  await createProject(page)
  await submitRequirements(page)
  await openStage(page, 'Test cases')

  await expect(page.getByRole('tab', { name: 'Design' })).toHaveAttribute('aria-selected', 'true')
  const generate = page.getByRole('button', { name: 'Generate criteria' })
  await expect(generate).toBeDisabled()
  await page.getByRole('checkbox', { name: 'Select R-003' }).check()
  await page.getByRole('checkbox', { name: 'Select R-001' }).check()
  await expect(page.getByText('2 selected')).toBeVisible()
  await generate.click()

  await expect(page.getByRole('region', { name: 'Draft test cases' }).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('region', { name: 'Draft test cases' }).first().getByRole('checkbox').first()).toBeVisible()

  // The other tabs open
  for (const tab of ['Cases', 'Runs', 'Coverage']) {
    await page.getByRole('tab', { name: tab }).click()
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tabpanel', { name: tab })).toBeVisible()
  }
})

test('backlog: create a user story linked to a requirement', async ({ page }) => {
  await createProject(page)
  await submitRequirements(page)
  await openArea(page, 'Backlog')
  await expect(page.getByText('No stories yet')).toBeVisible()

  await page.getByRole('button', { name: 'New story' }).click()
  const dialog = page.getByRole('dialog', { name: 'New story' })
  const add = dialog.getByRole('button', { name: 'Add story' })
  await dialog.getByLabel('User role').fill('librarian')
  await dialog.getByLabel('Goal').fill('issue a book to a member')
  await dialog.getByLabel('Reason').fill('the member can take it home')
  await expect(add).toBeDisabled() // a story must deliver at least one requirement
  await dialog.getByRole('checkbox', { name: /R-003/ }).check()
  await dialog.getByLabel('Estimate (story points)').fill('3')
  await dialog.getByLabel('Confirmations (acceptance criteria), one per line').fill('Loan is recorded\nDue date is 14 days later')
  await expect(add).toBeEnabled()
  await add.click()

  await expect(dialog).toBeHidden()
  await expect(page.getByText('No stories yet')).toBeHidden()
  const stories = page.getByRole('list', { name: 'Stories' }).getByRole('listitem').filter({ hasText: 'S-001' })
  await expect(stories).toContainText('As a librarian I want to issue a book to a member so I can the member can take it home')
  await expect(stories).toContainText('3 pts')
  await expect(page.getByRole('list', { name: 'Confirmations of S-001' }).getByRole('listitem')).toHaveText(['Loan is recorded', 'Due date is 14 days later'])

  // The backlog filters narrow the list
  await page.getByRole('combobox', { name: 'Filter by priority' }).selectOption({ label: 'Must' })
  await expect(page.getByRole('list', { name: 'Stories' })).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Filter by priority' }).selectOption({ label: 'Should' })
  await expect(stories).toBeVisible()
  await page.getByRole('combobox', { name: 'Filter by requirement' }).selectOption({ index: 1 }) // R-001: no story
  await expect(page.getByRole('list', { name: 'Stories' })).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Filter by requirement' }).selectOption({ index: 3 }) // R-003
  await expect(stories).toBeVisible()

  // The requirement links back to its story on the Review page (the Requirements stage opens Add requirements)
  await page.getByRole('navigation', { name: 'Project steps' }).getByRole('link', { name: /Requirements/ }).click()
  await page.getByRole('navigation', { name: 'Requirements steps' }).getByRole('link', { name: /Review requirements/ }).click()
  await expect(page.getByRole('region', { name: 'Requirements' }).getByRole('listitem').filter({ hasText: 'R-003' })).toContainText('Stories:')
})

test('search: text and diagram-type filters, and jump to an ID with Enter', async ({ page }) => {
  await projectWithDiagram(page)
  await openArea(page, 'Search')
  const box = page.getByRole('searchbox', { name: 'Search' })
  // The results list is the last list on the page (an empty search shows "No results" instead)
  const results = page.getByRole('main').getByRole('list').last().getByRole('listitem')

  await box.fill('librarian')
  // Requirements that mention it, and the diagram that draws a Librarian; nothing else
  for (const ref of ['R-001', 'R-003', 'R-006']) await expect(results.filter({ hasText: ref })).toHaveCount(1)
  await expect(results.filter({ hasText: 'R-002' })).toHaveCount(0)
  await expect(results.filter({ hasText: 'Use Case diagram' })).toHaveCount(1)

  await box.fill('')
  await page.getByRole('group', { name: 'Diagram type' }).getByRole('checkbox', { name: 'Use Case' }).check()
  await expect(results).toHaveCount(1)
  await expect(results.first()).toContainText('Use Case')

  await page.getByRole('group', { name: 'Diagram type' }).getByRole('checkbox', { name: 'Class' }).check()
  await page.getByRole('group', { name: 'Diagram type' }).getByRole('checkbox', { name: 'Use Case' }).uncheck()
  await expect(page.getByText('No results', { exact: true })).toBeVisible()
  await page.getByRole('group', { name: 'Diagram type' }).getByRole('checkbox', { name: 'Class' }).uncheck()
  await expect(page.getByText('No results', { exact: true })).toBeHidden()

  await box.fill('R-003')
  await box.press('Enter')
  await expect(page).toHaveURL(/\/review\?requirement=R-003$/)
  await expect(page.getByRole('region', { name: 'Requirements' }).locator('[aria-current="true"]')).toContainText('R-003')
})

test('members: the owner invites someone as Editor', async ({ page }) => {
  await createProject(page)
  await openArea(page, 'Members')
  await expect(page.getByRole('row', { name: /owner@sddg.test \(you\)/ })).toContainText('Owner')

  await page.getByRole('button', { name: 'Invite' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite to Library system' })
  await expect(dialog.getByRole('button', { name: 'Send invite' })).toBeDisabled()
  await dialog.getByLabel('Email address').fill('colleague@sddg.test')
  await dialog.getByRole('radiogroup', { name: 'Role' }).getByRole('radio', { name: 'Editor' }).click()
  await dialog.getByRole('button', { name: 'Send invite' }).click()

  await expect(dialog).toBeHidden()
  await expect(page.getByText('Invitation sent to colleague@sddg.test.')).toBeVisible()
  await expect(page.getByText('colleague@sddg.test').first()).toBeVisible()
})

test('members: the only owner cannot leave or lose the Owner role', async ({ page }) => {
  await createProject(page)
  await openArea(page, 'Members')
  await page.getByRole('combobox', { name: 'Role for owner@sddg.test' }).selectOption('Editor')
  await expect(page.getByText(/at least one Owner/)).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Role for owner@sddg.test' })).toHaveValue(/owner/i)
})

test('notifications bell shows when a diagram is ready and marks it read', async ({ page }) => {
  await confirmedProject(page)
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible()
  await generateUseCase(page)

  const bell = page.getByRole('button', { name: 'Notifications, 1 unread' })
  await expect(bell).toBeVisible({ timeout: 30_000 })
  await bell.click()
  const panel = page.getByRole('menu', { name: /Notifications/ })
  await expect(panel).toContainText('Your diagram is ready in Library system')
  await expect(panel.getByRole('link', { name: 'View diagram' })).toBeVisible()
  await panel.getByRole('button', { name: 'Mark all read' }).click()
  await expect(panel.getByRole('button', { name: 'Mark as read' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible()
})

test('settings: rename, then archive and reopen the project', async ({ page }) => {
  await createProject(page, 'Old name')
  await openArea(page, 'Settings')

  const name = page.getByLabel('Project name')
  const rename = page.getByRole('button', { name: 'Rename' })
  await expect(rename).toBeDisabled()
  await name.fill('Library system v2')
  await rename.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Library system v2' })).toBeVisible()

  await page.getByRole('button', { name: 'Archive project' }).click()
  await expect(page.getByRole('button', { name: 'Reopen project' })).toBeVisible()
  await expect(page.getByText('Archived', { exact: true }).first()).toBeVisible()

  await page.goto('/projects')
  await expect(page.getByRole('list', { name: 'Archived projects' })).toContainText('Library system v2')
  await page.getByRole('list', { name: 'Archived projects' }).getByRole('link').click()
  await openArea(page, 'Settings')
  await page.getByRole('button', { name: 'Reopen project' }).click()
  await expect(page.getByRole('button', { name: 'Archive project' })).toBeVisible()
  await page.goto('/projects')
  await expect(page.getByRole('list', { name: 'Archived projects' })).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Active projects' })).toContainText('Library system v2')
})

test('settings: delete needs the project name typed', async ({ page }) => {
  await createProject(page, 'Throwaway')
  await openArea(page, 'Settings')
  await page.getByRole('button', { name: 'Delete project…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete this project?' })
  const del = dialog.getByRole('button', { name: /Delete/ }).last()
  await expect(del).toBeDisabled()
  await dialog.getByLabel('Type the project name to confirm').fill('throwaway')
  await expect(del).toBeDisabled()
  await dialog.getByLabel('Type the project name to confirm').fill('Throwaway')
  await del.click()
  await expect(page).toHaveURL(/\/projects$/)
  await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible()
})

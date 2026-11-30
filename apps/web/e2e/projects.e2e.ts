import { expect, test } from '@playwright/test'
import { areaNav, confirmRequirements, createProject, generateUseCase, signIn, submitRequirements } from './support/app'

test.beforeEach(async ({ page }) => {
  await signIn(page)
})

test('a new user sees an empty project list and creates a first project', async ({ page }) => {
  await page.goto('/projects')
  await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible()
  await page.getByRole('button', { name: 'Create your first project' }).click()

  const dialog = page.getByRole('dialog', { name: 'New project' })
  const create = dialog.getByRole('button', { name: 'Create project' })
  await expect(create).toBeDisabled()
  await dialog.getByLabel('Project name').fill('Library system')
  await expect(dialog.getByText('14/100 characters')).toBeVisible()
  await create.click()

  await expect(page).toHaveURL(/\/projects\/[^/]+\/input$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Library system' })).toBeVisible()

  // Back on the list the project card is there and opens the project
  await page.getByRole('link', { name: 'Projects', exact: true }).click()
  const card = page.getByRole('list', { name: 'Active projects' }).getByRole('link', { name: /Library system/ })
  await expect(card).toContainText('Empty project')
  await card.click()
  await expect(page).toHaveURL(/\/input$/)
})

test('client details typed when creating a project are saved with it', async ({ page }) => {
  await page.goto('/projects')
  await page.getByRole('button', { name: 'Create your first project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByLabel('Project name').fill('Library system')
  await dialog.getByLabel('Client name').fill('City Library')
  await dialog.getByLabel('Client contact email').fill('desk@citylibrary.test')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page).toHaveURL(/\/input$/)

  await areaNav(page).getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByLabel('Client name')).toHaveValue('City Library', { timeout: 5_000 })
  await expect(page.getByLabel('Contact e-mail')).toHaveValue('desk@citylibrary.test', { timeout: 5_000 })
})

test('project names must be unique and at most 100 characters', async ({ page }) => {
  await createProject(page, 'Clinic')
  await page.goto('/projects')
  await page.getByRole('button', { name: 'New project' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New project' })

  await dialog.getByLabel('Project name').fill('x'.repeat(101))
  await expect(dialog.getByText('101/100 characters')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Create project' })).toBeDisabled()

  await dialog.getByLabel('Project name').fill('clinic') // same name, different case
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(dialog.getByText('You already have a project called “clinic”.')).toBeVisible()
  await expect(dialog).toBeVisible()

  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('list', { name: 'Active projects' }).getByRole('link')).toHaveCount(1)
})

test('workspace stages and areas unlock as the project moves forward, and each one opens its page', async ({ page }) => {
  await createProject(page)
  const steps = page.getByRole('navigation', { name: 'Project steps' })
  const areas = areaNav(page)
  const stage = (name: RegExp) => steps.getByRole('link', { name })

  // Before any requirements: Requirements and Hand over are open; the other stages and Building blocks are locked
  await expect(steps.getByRole('link')).toHaveCount(2)
  await expect(areas.getByRole('link', { name: 'Building blocks' })).toHaveCount(0)
  await expect(areas.getByText('Building blocks')).toBeVisible()

  await submitRequirements(page)
  await expect(stage(/Test cases/)).toBeVisible()
  await expect(stage(/System design/)).toHaveCount(0) // waits for confirmation
  await confirmRequirements(page)
  await expect(stage(/System design/)).toBeVisible()
  await expect(stage(/Object design/)).toHaveCount(0) // waits for the subsystem decomposition
  await generateUseCase(page)

  const pages: [string, RegExp][] = [
    ['Backlog', /^Backlog$/],
    ['Building blocks', /Building blocks|Extracted items/],
    ['Search', /^Search$/],
    ['Members', /^Members$/],
    ['Activity', /^Activity$/],
    ['Settings', /^Project settings$/],
  ]
  for (const [tab, heading] of pages) {
    await areas.getByRole('link', { name: tab }).click()
    await expect(areas.getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('heading', { level: 2, name: heading }).first()).toBeVisible()
  }

  const stepPages: [RegExp, RegExp][] = [
    [/Requirements/, /^Add requirements$/],
    [/Analysis/, /^Analysis model$/],
    [/System design/, /^System design$/],
    [/Test cases/, /^Tests$/],
    [/Hand over/, /^Hand over$/],
  ]
  for (const [step, heading] of stepPages) {
    await stage(step).click()
    await expect(stage(step)).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('heading', { level: 2, name: heading }).first()).toBeVisible()
  }

  // The project card now shows its diagram
  await page.getByRole('link', { name: 'Projects', exact: true }).click()
  await expect(page.getByRole('list', { name: 'Active projects' }).getByRole('link', { name: /Library system/ })).toContainText('1 diagram')
})

test('project list filters by stage', async ({ page }) => {
  await createProject(page, 'Empty one')
  await createProject(page, 'Needs review one')
  await submitRequirements(page)
  await page.goto('/projects')

  const filters = page.getByRole('group', { name: 'Filter projects' })
  const list = page.getByRole('list', { name: 'Active projects' })
  await expect(filters.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(list.getByRole('link')).toHaveCount(2)

  await filters.getByRole('button', { name: /Needs review/ }).click()
  await expect(list.getByRole('link')).toHaveCount(1)
  await expect(list.getByRole('link')).toContainText('Needs review one')

  await filters.getByRole('button', { name: /In progress/ }).click()
  await expect(list.getByRole('link')).toHaveCount(1)
  await expect(list.getByRole('link')).toContainText('Empty one')

  await filters.getByRole('button', { name: /Done/ }).click()
  await expect(list.getByRole('link')).toHaveCount(0)
})

import { expect, test } from '@playwright/test'
import { confirmedProject, signIn } from './support/app'

test.beforeEach(async ({ page }) => {
  await signIn(page)
  await confirmedProject(page)
  await page.getByRole('button', { name: 'Choose diagrams' }).click()
  await expect(page.getByRole('heading', { name: 'Analysis model' })).toBeVisible()
})

test('choosing diagram types updates the selection summary', async ({ page }) => {
  const types = page.getByRole('main')
  const selection = page.getByRole('complementary').filter({ hasText: 'Your selection' }).getByRole('list').first()
  await expect(types.getByRole('checkbox', { name: /^Use Case/ })).toBeChecked()
  await expect(selection.getByRole('listitem')).toHaveText(['Use Case'])

  await types.getByRole('checkbox', { name: /^Class/ }).check()
  await types.getByRole('checkbox', { name: /^Sequence/ }).check()
  await expect(selection.getByRole('listitem')).toHaveText(['Use Case', 'Class', 'Sequence'])
  await expect(page.getByRole('button', { name: 'Extract & draw 3 diagrams' })).toBeVisible()

  await types.getByRole('checkbox', { name: /^Class/ }).uncheck()
  await expect(selection.getByRole('listitem')).toHaveText(['Use Case', 'Sequence'])

  await page.getByRole('button', { name: /Select all 5/ }).click()
  await expect(selection.getByRole('listitem')).toHaveCount(5)
  await page.getByRole('button', { name: /Clear these/ }).click()

  // With nothing picked there is nothing to start
  await expect(page.getByText('Nothing selected yet.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Extract & draw/ })).toBeDisabled()

  // Extra diagrams sit on their own tab
  await page.getByRole('tab', { name: 'Extra diagrams' }).click()
  await types.getByRole('checkbox', { name: /^Data Flow/ }).check()
  await expect(selection.getByRole('listitem')).toHaveText(['Data Flow (DFD)'])
})

test('starting asks for confirmation; Back keeps the selection and starts nothing', async ({ page }) => {
  await page.getByRole('button', { name: 'Extract & draw Use Case diagram' }).click()
  const dialog = page.getByRole('dialog', { name: 'Generate these diagrams?' })
  await expect(dialog).toContainText('The selection is locked once generation starts.')
  await expect(dialog.getByRole('listitem')).toHaveText(['Use Case'])
  await dialog.getByRole('button', { name: 'Back' }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/generate$/)
  await expect(page.getByText('Diagrams you generate will appear here.')).toBeVisible()
})

test('generation shows progress, opens the diagram, and lists it under Your diagrams', async ({ page }) => {
  await page.getByRole('button', { name: 'Extract & draw Use Case diagram' }).click()
  await page.getByRole('dialog', { name: 'Generate these diagrams?' }).getByRole('button', { name: 'Start generating' }).click()

  await expect(page).toHaveURL(/\/generate\?job=job_/)
  await expect(page.getByRole('progressbar')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Diagrams', level: 2 })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'Use Case' }).first()).toContainText(/Queued|Waiting for building blocks|Drawing…|Ready/)

  await expect(page).toHaveURL(/\/diagrams\/dg_/, { timeout: 30_000 })
  await expect(page.getByRole('img', { name: 'Library system · Use Case, version 1' })).toBeVisible()

  await page.getByRole('navigation', { name: 'Project steps' }).getByRole('link', { name: /Analysis/ }).click()
  const mine = page.getByRole('list', { name: 'Your diagrams' })
  await expect(mine.getByRole('link')).toHaveCount(1)
  await expect(mine.getByRole('link')).toContainText('Use Case')
  await expect(mine.getByRole('link')).toContainText('Generated')
  await expect(page.getByText('1 diagram', { exact: false }).first()).toBeVisible()
})

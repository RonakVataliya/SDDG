import { expect, test } from '@playwright/test'
import { createProject, REQUIREMENTS, signIn } from './support/app'

test('privacy policy is public and reachable from sign-up and from the account menu', async ({ page }) => {
  await page.goto('/signup')
  await page.getByText('By creating an account you agree to the').getByRole('link', { name: 'Privacy Policy' }).click()
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
  // It explains where requirement text goes before anything is sent
  await expect(page.getByRole('navigation', { name: 'On this page' })).toBeVisible()
  await expect(page.getByText(/Groq/).first()).toBeVisible()

  await signIn(page)
  await page.goto('/projects')
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('menuitem', { name: 'Privacy Policy' }).click()
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
})

test.describe('AI processing consent', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
    await createProject(page)
  })

  test('declining keeps the typed text and sends nothing', async ({ page }) => {
    await page.getByLabel('Requirement text').fill(REQUIREMENTS)
    await page.getByRole('button', { name: 'Extract requirements' }).click()

    const dialog = page.getByRole('dialog', { name: 'Before we send your text to the AI' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Nothing is sent until you agree.')).toBeVisible()
    await expect(dialog.getByRole('link', { name: 'Read the full Privacy Policy' })).toHaveAttribute('href', '/privacy')
    // Agreeing needs the box ticked first
    await expect(dialog.getByRole('button', { name: 'Agree and extract' })).toBeDisabled()

    await dialog.getByRole('button', { name: 'Don’t send' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByLabel('Requirement text')).toHaveValue(REQUIREMENTS)
    await expect(page).toHaveURL(/\/input$/)
    await expect(page.getByText('Finding your requirements')).toBeHidden()
    await expect(page.getByText('AI consent given')).toBeHidden()
    await expect(page.getByText('0 requirements')).toBeVisible()
  })

  test('agreeing sends the text, and the question is not asked again', async ({ page }) => {
    await page.getByLabel('Requirement text').fill(REQUIREMENTS)
    await page.getByRole('button', { name: 'Extract requirements' }).click()
    const dialog = page.getByRole('dialog', { name: 'Before we send your text to the AI' })
    await dialog.getByRole('checkbox').check()
    await expect(dialog.getByRole('button', { name: 'Agree and extract' })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Agree and extract' }).click()

    await expect(page.getByRole('progressbar')).toBeVisible()
    await expect(page).toHaveURL(/\/review$/, { timeout: 30_000 })

    // Second submission in the same project goes straight through
    await page.getByRole('navigation', { name: 'Project steps' }).getByRole('link', { name: /Requirements/ }).click()
    await expect(page.getByText('AI consent given')).toBeVisible()
    await page.getByLabel('Requirement text').fill('FR10: The member shall be able to renew a loan once.')
    await page.getByRole('button', { name: 'Extract requirements' }).click()
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(/\/review$/, { timeout: 30_000 })
    await expect(page.getByRole('heading', { name: 'Requirements 11' })).toBeVisible()
  })
})

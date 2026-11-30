import { expect, test, type Page } from '@playwright/test'
import { createProject, REQUIREMENT_COUNT, signIn, submitRequirements } from './support/app'

const requirements = (page: Page) => page.getByRole('region', { name: 'Requirements' })
const row = (page: Page, ref: string) => requirements(page).getByRole('listitem').filter({ hasText: ref })

test.beforeEach(async ({ page }) => {
  await signIn(page)
  await createProject(page)
  await submitRequirements(page)
})

test('edit a requirement: the new text and revision are shown', async ({ page }) => {
  await row(page, 'R-003').getByRole('button', { name: 'Edit R-003' }).click()
  const box = page.getByRole('textbox', { name: 'Requirement text' })
  await expect(box).toHaveValue('The librarian shall issue a book to a registered member for 14 days.')
  await expect(page.getByText('based on rev 1')).toBeVisible()

  // Empty text cannot be saved
  await box.fill('   ')
  await expect(page.getByText('Requirement text can’t be empty.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()

  await box.fill('The librarian shall issue a book to a registered member for 21 days.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(row(page, 'R-003')).toContainText('for 21 days.')
  await expect(row(page, 'R-003').getByRole('status')).toHaveText('rev 2 · Saved')

  // The change survives a reload
  await page.reload()
  await expect(row(page, 'R-003')).toContainText('for 21 days.')
})

test('cancel an edit leaves the requirement unchanged', async ({ page }) => {
  await row(page, 'R-002').getByRole('button', { name: 'Edit R-002' }).click()
  await page.getByRole('textbox', { name: 'Requirement text' }).fill('Something else entirely.')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(row(page, 'R-002')).toContainText('A member can search the catalogue by title, author or ISBN.')
})

test('add a requirement with Enter and pick its type', async ({ page }) => {
  await page.getByRole('button', { name: 'Add requirement' }).click()
  await expect(page.getByText('R-011')).toBeVisible()
  await page.getByRole('radiogroup', { name: 'Type' }).getByRole('radio', { name: 'Non-functional' }).click()
  await page.getByRole('textbox', { name: 'New requirement' }).fill('The catalogue shall be available 99.5% of the time.')
  await page.getByRole('textbox', { name: 'New requirement' }).press('Enter')

  await expect(page.getByRole('heading', { name: `Requirements ${REQUIREMENT_COUNT + 1}` })).toBeVisible()
  await expect(row(page, 'R-011')).toContainText('The catalogue shall be available 99.5% of the time.')
  await expect(row(page, 'R-011')).toContainText('NFR')
})

test('delete a requirement asks first, and Keep cancels', async ({ page }) => {
  await row(page, 'R-004').getByRole('button', { name: 'Delete R-004' }).click()
  await row(page, 'R-004').getByRole('button', { name: 'Keep' }).click()
  await expect(row(page, 'R-004')).toBeVisible()

  await row(page, 'R-004').getByRole('button', { name: 'Delete R-004' }).click()
  await row(page, 'R-004').getByRole('button', { name: 'Delete R-004' }).click() // the confirm button has the same name
  await expect(row(page, 'R-004')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: `Requirements ${REQUIREMENT_COUNT - 1}` })).toBeVisible()
  // IDs are never reused: the next one added is still R-011
  await page.getByRole('button', { name: 'Add requirement' }).click()
  await expect(page.getByText('R-011')).toBeVisible()
})

test('filter box and "Flagged" toggle narrow the list', async ({ page }) => {
  const items = requirements(page).getByRole('list').getByRole('listitem')
  await page.getByRole('textbox', { name: 'Filter requirements' }).fill('librarian')
  await expect(items).toHaveCount(3)
  await page.getByRole('textbox', { name: 'Filter requirements' }).fill('no such words')
  await expect(page.getByText('No requirements match.')).toBeVisible()
  await page.getByRole('textbox', { name: 'Filter requirements' }).fill('')

  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Flagged 2' }).click()
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toContainText('R-005')
  await expect(items.nth(1)).toContainText('R-010')
})

test('confirming the requirements unlocks diagram choice', async ({ page }) => {
  const choose = page.getByRole('navigation', { name: 'Project steps' }).getByRole('link', { name: /Analysis/ })
  await expect(choose).toHaveCount(0)
  await expect(page.getByText('Ready to confirm?')).toBeVisible()
  await page.getByRole('button', { name: `Confirm ${REQUIREMENT_COUNT} requirements` }).click()
  await expect(page.getByText(`${REQUIREMENT_COUNT} requirements confirmed`)).toBeVisible()
  await expect(page.getByText(`${REQUIREMENT_COUNT} confirmed requirements`)).toBeVisible()
  await expect(choose).toBeVisible()

  // Editing afterwards asks for confirmation again
  await row(page, 'R-001').getByRole('button', { name: 'Edit R-001' }).click()
  await page.getByRole('textbox', { name: 'Requirement text' }).fill('The librarian shall register a new member.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: `Confirm ${REQUIREMENT_COUNT} requirements` })).toBeVisible()

  await page.getByRole('button', { name: `Confirm ${REQUIREMENT_COUNT} requirements` }).click()
  await page.getByRole('button', { name: 'Choose diagrams' }).click()
  await expect(page).toHaveURL(/\/generate$/)
})

test.describe('Flags drawer', () => {
  const drawer = (page: Page) => page.getByRole('dialog', { name: 'Requirement flags' })

  test('lists the open flags with their reasons', async ({ page }) => {
    await expect(page.getByText('2 open flags')).toBeVisible()
    await page.getByRole('button', { name: 'Go through flags' }).click()
    await expect(drawer(page)).toBeVisible()
    await expect(drawer(page).getByRole('tab', { name: /Open 2/i })).toHaveAttribute('aria-selected', 'true')
    await expect(drawer(page)).toContainText('“quickly” has no measurable target')
    await expect(drawer(page)).toContainText('How long, how often or through which channel is not stated.')

    await drawer(page).getByRole('button', { name: 'Close' }).click()
    await expect(drawer(page)).toBeHidden()
  })

  test('apply the suggested fix rewrites the requirement and closes the flag', async ({ page }) => {
    await row(page, 'R-010').getByRole('button', { name: '1 open flag on R-010' }).click()
    await expect(drawer(page)).toContainText('Suggested rewrite')
    await drawer(page).getByRole('button', { name: 'Apply fix' }).click()

    await expect(drawer(page).getByRole('tab', { name: /Open 1/i })).toBeVisible()
    await expect(drawer(page).getByRole('tab', { name: /Resolved 1/i })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(row(page, 'R-010')).toContainText('The system shall respond within 2 seconds for 95% of requests to members.')
    await expect(page.getByText(/· 1 open flag$/)).toBeVisible()
  })

  test('answer a question to get a rewrite, or mark resolved without changes', async ({ page }) => {
    await row(page, 'R-005').getByRole('button', { name: '1 open flag on R-005' }).click()
    await expect(drawer(page)).toContainText('No suggested rewrite yet.')
    const save = drawer(page).getByRole('button', { name: 'Rewrite with my answer' })
    await expect(save).toBeDisabled()
    await drawer(page).getByRole('textbox', { name: 'Your answer' }).first().fill('By email, 48 hours before the due date.')
    await save.click()
    await expect(drawer(page)).toContainText('Suggested rewrite')
    await drawer(page).getByRole('button', { name: 'Apply fix' }).click()
    await expect(drawer(page).getByRole('tab', { name: /Resolved 1/i })).toBeVisible()

    // The other one is resolved without changing the requirement
    await drawer(page).getByRole('button', { name: 'Mark resolved without changes' }).click()
    await expect(drawer(page).getByRole('tab', { name: /Resolved 2/i })).toBeVisible()
    await expect(drawer(page).getByText('No open flags. Nice and clear.')).toBeVisible()

    await drawer(page).getByRole('tab', { name: /Resolved/i }).click()
    await expect(drawer(page)).toContainText('By email, 48 hours before the due date.')
    await page.keyboard.press('Escape')
    await expect(row(page, 'R-010')).toContainText('The system shall respond quickly to members.')
  })
})

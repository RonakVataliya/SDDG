import { expect, test, type Locator, type Page } from '@playwright/test'
import { PASSWORD, signIn } from './support/app'

/** Presses Tab until `target` has focus; fails if it is not reached within `max` presses. */
async function tabTo(page: Page, target: Locator, max = 20) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target, `reachable with Tab within ${max} presses`).toBeFocused()
}

test('log in using only the keyboard', async ({ page }) => {
  await signIn(page, 'keys@sddg.test')
  await page.goto('/privacy')
  await page.evaluate(() => localStorage.removeItem('sddg.mock.session'))
  await page.goto('/login')

  await tabTo(page, page.getByLabel('Email'))
  await page.keyboard.type('keys@sddg.test')
  // The "Forgot password?" link sits between the email and password fields in tab order
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused()
  await page.keyboard.type(PASSWORD)

  // The show-password toggle is next in the tab order and works with Enter
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Show password' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text')

  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Log in' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/projects$/)
})

test('sign-up form can be filled and sent with Tab and Enter', async ({ page }) => {
  await page.goto('/signup')
  await tabTo(page, page.getByLabel('Email'))
  await page.keyboard.type('keyboard.user@sddg.test')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Password', { exact: true })).toBeFocused()
  await page.keyboard.type(PASSWORD)
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Confirm password')).toBeFocused()
  await page.keyboard.type(PASSWORD)
  await page.keyboard.press('Enter') // submits the form
  await expect(page).toHaveURL(/\/verify-email$/)
})

test('create a project and log out using only the keyboard', async ({ page }) => {
  await signIn(page)
  await page.goto('/projects')

  await tabTo(page, page.getByRole('button', { name: 'Create your first project' }))
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await expect(dialog.getByLabel('Project name')).toBeFocused() // focus moves into the dialog
  await page.keyboard.type('Keyboard project')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/input$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Keyboard project' })).toBeVisible()

  // Escape closes a dialog and returns focus to the button that opened it
  await page.goto('/projects')
  const newProject = page.getByRole('button', { name: 'New project' }).first()
  await tabTo(page, newProject)
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(newProject).toBeFocused()

  // Account menu: open with Enter, move with arrow keys, choose with Enter
  await tabTo(page, page.getByRole('button', { name: 'Account' }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: 'Log out' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/login$/)
})

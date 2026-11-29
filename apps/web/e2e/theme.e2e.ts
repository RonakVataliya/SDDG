import { expect, test, type Page } from '@playwright/test'
import { signIn } from './support/app'

// The browser reports a light system preference, so "System" means light unless the user picks otherwise.
test.use({ colorScheme: 'light' })

const html = (page: Page) => page.locator('html')

async function pickTheme(page: Page, theme: 'System' | 'Light' | 'Dark') {
  await page.getByRole('button', { name: 'Appearance' }).click()
  await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme }).click()
  await expect(page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme })).toBeChecked()
  await page.keyboard.press('Escape')
}

test.beforeEach(async ({ page }) => {
  await signIn(page)
  await page.goto('/projects')
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible()
})

test('dark theme applies at once and is still on after a reload', async ({ page }) => {
  await expect(html(page)).toHaveAttribute('data-theme', 'light')
  const lightBackground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)

  await pickTheme(page, 'Dark')
  await expect(html(page)).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(lightBackground)

  await page.reload()
  await expect(html(page)).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: 'Appearance' }).click()
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
})

test('switching back to light also persists after a reload', async ({ page }) => {
  await pickTheme(page, 'Dark')
  await pickTheme(page, 'Light')
  await expect(html(page)).toHaveAttribute('data-theme', 'light')
  await page.reload()
  await expect(html(page)).toHaveAttribute('data-theme', 'light')
})

test('System follows the browser preference', async ({ page }) => {
  await pickTheme(page, 'System')
  await expect(html(page)).toHaveAttribute('data-theme', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(html(page)).toHaveAttribute('data-theme', 'dark')
})

test('the accent colour choice persists after a reload', async ({ page }) => {
  await expect(html(page)).toHaveAttribute('data-accent', 'blue')
  await page.getByRole('button', { name: 'Appearance' }).click()
  await page.getByRole('radiogroup', { name: 'Accent colour' }).getByRole('radio', { name: 'Teal' }).click()
  await expect(html(page)).toHaveAttribute('data-accent', 'teal')
  await page.reload()
  await expect(html(page)).toHaveAttribute('data-accent', 'teal')
})

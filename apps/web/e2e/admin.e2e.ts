import { expect, test } from '@playwright/test'
import { ADMIN_EMAIL, signIn } from './support/app'

test('a normal user has no Admin console and is refused if they open it directly', async ({ page }) => {
  await signIn(page, 'tester@sddg.test')
  await page.goto('/projects')
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Admin console' })).toHaveCount(0)

  await page.goto('/admin/users')
  await expect(page.getByText('Administrators only')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Admin console' })).toHaveCount(0)
})

test.describe('Administrator', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, ADMIN_EMAIL)
    await page.goto('/projects')
    await page.getByRole('link', { name: 'Admin console' }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)
  })

  test('every admin console page opens from its menu', async ({ page }) => {
    const nav = page.getByRole('navigation', { name: 'Admin console' })
    for (const name of ['Usage', 'Errors', 'Feedback', 'Settings', 'Users']) {
      await nav.getByRole('link', { name }).click()
      await expect(page).toHaveURL(new RegExp(`/admin/${name.toLowerCase()}$`))
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
    }
  })

  test('users list pages, searches and deactivates an account', async ({ page }) => {
    const rows = page.getByRole('table').getByRole('row')
    await expect(page.getByText('1–25 of 30')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled()
    await page.getByRole('button', { name: 'Next' }).click()
    await expect(page.getByText('26–30 of 30')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()

    await page.getByLabel('Search users').fill('person03')
    await expect(rows.filter({ hasText: '@acme.test' })).toHaveCount(1)
    const row = rows.filter({ hasText: 'person03@acme.test' })
    await expect(row).toContainText('Active')

    await row.getByRole('button', { name: 'Actions for person03@acme.test' }).click()
    await page.getByRole('menuitem', { name: 'Deactivate' }).click()
    await expect(page.getByText('Access revoked. Their 3 projects are kept.')).toBeVisible()
    await expect(row).toContainText('Deactivated')

    await page.getByLabel('Search users').fill('nobody-here')
    await expect(page.getByText('No users match.')).toBeVisible()
  })
})

import { expect, test, type Page } from '@playwright/test'
import { PASSWORD, signIn } from './support/app'

const rule = (page: Page, label: string) => page.getByRole('list', { name: 'Password rules' }).getByRole('listitem').filter({ hasText: label })

test.describe('Sign up', () => {
  test('password checklist updates live as the user types', async ({ page }) => {
    await page.goto('/signup')
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
    const password = page.getByLabel('Password', { exact: true })

    const rules = ['At least 8 characters', 'An uppercase and a lowercase letter', 'At least 2 numbers', 'At least 1 symbol']
    for (const r of rules) await expect(rule(page, r)).toContainText('(not yet)')

    await password.fill('abcdefgh')
    await expect(rule(page, rules[0])).toContainText('(done)')
    await expect(rule(page, rules[1])).toContainText('(not yet)')

    await password.fill('Abcdefgh')
    await expect(rule(page, rules[1])).toContainText('(done)')
    await expect(rule(page, rules[2])).toContainText('(not yet)')

    await password.fill('Abcdefgh12')
    await expect(rule(page, rules[2])).toContainText('(done)')
    await expect(rule(page, rules[3])).toContainText('(not yet)')

    await password.fill('Abcdefgh12!')
    for (const r of rules) await expect(rule(page, r)).toContainText('(done)')

    // Removing characters takes ticks away again
    await password.fill('Ab1!')
    await expect(rule(page, rules[0])).toContainText('(not yet)')
    await expect(rule(page, rules[2])).toContainText('(not yet)')
  })

  test('an account cannot be created until every password rule is met and both passwords match', async ({ page }) => {
    await page.goto('/signup')
    await page.getByLabel('Email').fill('new.user@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill('weakpass')
    await page.getByLabel('Confirm password').fill('weakpass')
    await page.getByRole('button', { name: 'Create account' }).click()

    // The form checks the rules on submit and stays put
    await expect(page.getByText('Your password does not meet every rule below.')).toBeVisible()
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('aria-invalid', 'true')
    await expect(page).toHaveURL(/\/signup$/)

    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByLabel('Confirm password').fill(`${PASSWORD}x`)
    await expect(page.getByText('Passwords do not match.')).toBeVisible()
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page).toHaveURL(/\/signup$/)

    await page.getByLabel('Confirm password').fill(PASSWORD)
    await expect(page.getByText('Passwords match')).toBeVisible()
    await expect(page.getByText('Your password does not meet every rule below.')).toBeHidden()
  })

  test('new account verifies its email and then logs in', async ({ page }) => {
    await page.goto('/signup')
    await page.getByLabel('Email').fill('new.user@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByLabel('Confirm password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Create account' }).click()

    await expect(page).toHaveURL(/\/verify-email$/)
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
    await expect(page.getByText('new.user@sddg.test').first()).toBeVisible()

    // Logging in before the link is opened is refused
    await page.getByRole('link', { name: 'Log in' }).click()
    await page.getByLabel('Email').fill('new.user@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page.getByText('Verify your email before logging in.')).toBeVisible()

    // Mock mode stands in for the emailed link
    await page.getByRole('link', { name: 'Resend link' }).click()
    await page.getByRole('button', { name: 'Simulate clicking the link' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByText('Email verified. Log in to continue.')).toBeVisible()
    await expect(page.getByLabel('Email')).toHaveValue('new.user@sddg.test')

    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/projects$/)
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible()
  })

  test('an email that already has an account is refused', async ({ page }) => {
    await signIn(page, 'taken@sddg.test')
    await page.goto('/privacy') // loads the app so the stored account exists, without being redirected
    await page.evaluate(() => localStorage.removeItem('sddg.mock.session'))
    await page.goto('/signup')
    await page.getByLabel('Email').fill('taken@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByLabel('Confirm password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page.getByText('An account with this email already exists.')).toBeVisible()
    await expect(page).toHaveURL(/\/signup$/)
  })
})

test.describe('Log in and out', () => {
  test.beforeEach(async ({ page }) => {
    // A verified account exists, but nobody is logged in
    await signIn(page, 'member@sddg.test')
    await page.goto('/privacy')
    await page.evaluate(() => localStorage.removeItem('sddg.mock.session'))
  })

  test('wrong password shows an error and keeps the user on the log-in page', async ({ page }) => {
    await page.goto('/login')
    const logIn = page.getByRole('button', { name: 'Log in' })
    await expect(logIn).toBeDisabled() // nothing typed yet
    await page.getByLabel('Email').fill('member@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill('not-the-password')
    await expect(logIn).toBeEnabled()
    await logIn.click()
    await expect(page.getByText('Email or password is incorrect.')).toBeVisible()
    await expect(page).toHaveURL(/\/login$/)

    await page.getByLabel('Email').fill('nobody@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await logIn.click()
    await expect(page.getByText('Email or password is incorrect.')).toBeVisible()
  })

  test('the show-password button reveals what was typed', async ({ page }) => {
    await page.goto('/login')
    const password = page.getByLabel('Password', { exact: true })
    await password.fill('secret')
    await expect(password).toHaveAttribute('type', 'password')
    await page.getByRole('button', { name: 'Show password' }).click()
    await expect(password).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide password' }).click()
    await expect(password).toHaveAttribute('type', 'password')
  })

  test('a protected page sends a logged-out user to log in, then back to that page', async ({ page }) => {
    for (const path of ['/projects', '/admin/users', '/projects/some-project/review']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
    }

    // After logging in, the user is returned to the page they asked for
    await page.getByLabel('Email').fill('member@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/projects\/some-project\/review$/)
  })

  test('log out ends the session and protected pages need a new log-in', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('Email').fill('member@sddg.test')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/projects$/)

    await page.getByRole('button', { name: 'Account' }).click()
    await expect(page.getByRole('menu')).toContainText('member@sddg.test')
    await page.getByRole('menuitem', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/login$/)

    await page.goto('/projects')
    await expect(page).toHaveURL(/\/login$/)
    await page.reload()
    await expect(page).toHaveURL(/\/login$/)
  })
})

import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { confirmRequirements, createProject, generateUseCase, signIn, submitRequirements } from './support/app'

/**
 * Accessibility smoke test: axe-core (WCAG 2.0/2.1 A and AA rules) on key pages. The test fails on any violation
 * with "serious" or "critical" impact. Every violation found, of any impact, is attached to the report as JSON and
 * listed in an annotation, so nothing is hidden.
 */
/** Waits for running entrance animations and transitions to end, so colours are measured as the user sees them. */
async function settle(page: Page) {
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity) // spinners never end
          .map((a) => a.finished.catch(() => undefined)),
      ),
    )
  }
}

async function scan(page: Page, testInfo: TestInfo, name: string) {
  await settle(page)
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  await testInfo.attach(`axe-${name}.json`, { body: JSON.stringify(results.violations, null, 2), contentType: 'application/json' })
  const summary = results.violations.map((v) => `${v.id} (${v.impact}, ${v.nodes.length} node${v.nodes.length === 1 ? '' : 's'})`)
  testInfo.annotations.push({ type: 'axe', description: `${name}: ${summary.length ? summary.join('; ') : 'no violations'}` })
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  // Soft, so the remaining pages of the same test are still scanned and reported
  expect.soft(
    blocking.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(' ')) })),
    `serious or critical accessibility violations on ${name}`,
  ).toEqual([])
}

test('log-in page', async ({ page }, testInfo) => {
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  await scan(page, testInfo, 'login')
})

test('sign-up page with the password checklist', async ({ page }, testInfo) => {
  await page.goto('/signup')
  await page.getByLabel('Password', { exact: true }).fill('abc')
  await expect(page.getByRole('list', { name: 'Password rules' })).toBeVisible()
  await scan(page, testInfo, 'signup')
})

test('privacy policy page', async ({ page }, testInfo) => {
  await page.goto('/privacy')
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
  await scan(page, testInfo, 'privacy')
})

test('projects page and the new project dialog', async ({ page }, testInfo) => {
  await signIn(page)
  await createProject(page)
  await page.goto('/projects')
  await expect(page.getByRole('list', { name: 'Active projects' })).toBeVisible()
  await scan(page, testInfo, 'projects')
  await page.getByRole('button', { name: 'New project' }).first().click()
  await expect(page.getByRole('dialog', { name: 'New project' })).toBeVisible()
  await scan(page, testInfo, 'new-project-dialog')
})

test('requirements input and review pages', async ({ page }, testInfo) => {
  await signIn(page)
  await createProject(page)
  await expect(page.getByLabel('Requirement text')).toBeVisible()
  await scan(page, testInfo, 'input')
  await submitRequirements(page)
  await scan(page, testInfo, 'review')
})

test('diagram viewer', async ({ page }, testInfo) => {
  await signIn(page)
  await createProject(page)
  await submitRequirements(page)
  await confirmRequirements(page)
  await generateUseCase(page)
  await scan(page, testInfo, 'viewer')
})

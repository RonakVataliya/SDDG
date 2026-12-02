import { expect, type Page } from '@playwright/test'

/**
 * Shared steps for the GUI tests. The app runs on its mock API (MSW in the page) and mock auth, and both keep their
 * state in localStorage. Playwright gives every test a new browser context, so every test starts from an empty
 * store: no users, no projects, no consent.
 */

export const PASSWORD = 'Diagram#42ok'
export const ADMIN_EMAIL = 'admin@sddg.test' // the mock's administrator account

/** A sample of requirement text: eight functional, one non-functional, one vague (it gets an "ambiguous" flag). */
export const REQUIREMENTS = [
  'FR1: The librarian shall be able to register a new member with name, email and membership type.',
  'FR2: A member can search the catalogue by title, author or ISBN.',
  'FR3: The librarian shall issue a book to a registered member for 14 days.',
  'FR4: A member can reserve a book that is currently on loan.',
  'FR5: The system shall send a reminder email to the member two days before the due date.',
  'FR6: The librarian shall record the return of a book and calculate any late fee.',
  'FR7: The system shall store every loan in the loan history.',
  'FR8: The administrator can generate a monthly report of overdue loans.',
  'NFR1: Search results should appear within 2 seconds for a catalogue of 50,000 books.',
  'FR9: The system shall respond quickly to members.',
].join('\n')
export const REQUIREMENT_COUNT = 10

/**
 * Starts the test already signed in, as a verified account, by writing the mock auth's stored user and session
 * before the app loads. Used by every test that is not about signing in itself.
 */
export async function signIn(page: Page, email = 'tester@sddg.test') {
  await page.addInitScript(
    ({ email, password }) => {
      if (sessionStorage.getItem('e2e.seeded')) return // only once, so a later sign-out is not undone by a reload
      sessionStorage.setItem('e2e.seeded', '1')
      localStorage.setItem('sddg.mock.users', JSON.stringify([{ email, password, verified: true }]))
      localStorage.setItem('sddg.mock.session', JSON.stringify({ email, accessToken: `mock-token:${email}` }))
      localStorage.setItem('sddg.menu', 'open') // the top bar's menu open, as left by an earlier visit
    },
    { email, password: PASSWORD },
  )
}

/** Creates a project from the Projects page and lands on its Requirements (input) step. */
export async function createProject(page: Page, name = 'Library system') {
  await page.goto('/projects')
  const first = page.getByRole('button', { name: 'Create your first project' })
  const again = page.getByRole('button', { name: 'New project' }).first()
  await expect(first.or(again)).toBeVisible()
  await ((await first.isVisible()) ? first : again).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByLabel('Project name').fill(name)
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page).toHaveURL(/\/projects\/[^/]+\/input$/)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  return page.url().match(/\/projects\/([^/]+)\//)![1]
}

/** Agrees in the AI consent dialog, which opens before text is first sent to the AI. */
/** Extract requirements opens the confirmation step first: tick it and send the text to the AI extractor. */
export async function confirmAndSend(page: Page) {
  await page.getByRole('button', { name: 'Extract requirements' }).click()
  const dialog = page.getByRole('dialog', { name: 'Confirm the requirements' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Confirm and send to AI extractor' }).click()
}

export async function agreeToAiProcessing(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Before we send your text to the AI' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Agree and extract' }).click()
  await expect(dialog).toBeHidden()
}

/** Pastes requirement text, sends it (agreeing to AI processing) and waits for the Review step. */
export async function submitRequirements(page: Page, text = REQUIREMENTS) {
  await page.getByLabel('Requirement text').fill(text)
  await confirmAndSend(page)
  await agreeToAiProcessing(page)
  await expect(page).toHaveURL(/\/review$/, { timeout: 30_000 })
  await expect(page.getByRole('region', { name: 'Requirements' })).toBeVisible()
}

export async function confirmRequirements(page: Page, count = REQUIREMENT_COUNT) {
  await page.getByRole('button', { name: `Confirm ${count} requirements` }).click()
  await expect(page.getByText(`${count} requirements confirmed`)).toBeVisible()
}

/** From a confirmed project: generates the Use Case diagram and waits for the viewer to open it. */
export async function generateUseCase(page: Page) {
  await page.getByRole('navigation', { name: 'Project steps' }).getByRole('link', { name: /Analysis/ }).click()
  await expect(page.getByRole('heading', { name: 'Analysis model' })).toBeVisible()
  await page.getByRole('button', { name: 'Extract & draw Use Case diagram' }).click()
  await page.getByRole('dialog', { name: 'Generate these diagrams?' }).getByRole('button', { name: 'Start generating' }).click()
  await expect(page).toHaveURL(/\/diagrams\/dg_/, { timeout: 30_000 })
  await expect(page.getByRole('heading', { name: 'Use Case diagram' })).toBeVisible()
}

/** Shortcut to a project with confirmed requirements. */
export async function confirmedProject(page: Page, name?: string) {
  const id = await createProject(page, name)
  await submitRequirements(page)
  await confirmRequirements(page)
  return id
}

/** Shortcut to a project with a generated Use Case diagram open in the viewer. */
export async function projectWithDiagram(page: Page, name?: string) {
  const id = await confirmedProject(page, name)
  await generateUseCase(page)
  return id
}

/** The project's areas that support every stage (Backlog, Building blocks, Search, ...). */
export const areaNav = (page: Page) => page.getByRole('navigation', { name: 'Project areas' })

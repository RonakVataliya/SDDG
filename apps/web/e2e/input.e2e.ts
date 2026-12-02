import { expect, test } from '@playwright/test'
import { agreeToAiProcessing, createProject, REQUIREMENT_COUNT, REQUIREMENTS, signIn, confirmAndSend } from './support/app'

test.beforeEach(async ({ page }) => {
  await signIn(page)
  await createProject(page)
})

test('pasted text shows a live character and page count', async ({ page }) => {
  const count = page.locator('#requirements-count') // the counter under the text box (aria-describedby target)
  await expect(page.getByLabel('Requirement text')).toHaveAttribute('aria-describedby', 'requirements-count')
  await expect(count).toHaveText('0 / 300,000 characters · counts as 0 of 100 pages')
  await expect(page.getByRole('button', { name: 'Extract requirements' })).toBeDisabled()

  await page.getByLabel('Requirement text').fill('FR1: The librarian shall issue a book.')
  await expect(count).toHaveText('38 / 300,000 characters · counts as 1 of 100 pages · 99 pages remaining')
  await expect(page.getByRole('button', { name: 'Extract requirements' })).toBeEnabled()

  await page.getByLabel('Requirement text').fill('')
  await expect(count).toContainText('0 / 300,000 characters')
  await expect(page.getByRole('button', { name: 'Extract requirements' })).toBeDisabled()
})

test('the sample buttons fill the text box', async ({ page }) => {
  await page.getByRole('button', { name: 'Paste sample requirements' }).click()
  await expect(page.getByLabel('Requirement text')).toHaveValue(/^FR1: The librarian shall be able to register/)
  // Once there is text the sample buttons step aside
  await expect(page.getByRole('button', { name: 'Paste sample requirements' })).toBeHidden()
})

test('text over the 300,000 character limit is refused before sending', async ({ page }) => {
  await page.getByLabel('Requirement text').fill('a'.repeat(300_001))
  await expect(page.getByText('This is 1 characters over the 300,000 limit.')).toBeVisible()
  await expect(page.getByLabel('Requirement text')).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('button', { name: 'Extract requirements' })).toBeDisabled()
})

test('mixed numbered and unnumbered lines get a format notice', async ({ page }) => {
  await page.getByLabel('Requirement text').fill('FR1: The librarian shall issue a book.\nThe member can reserve a book.')
  await expect(page.getByText('Input format notice')).toBeVisible()
  await expect(page.getByText(/Some lines do not have numbered FR\/NFR IDs/)).toBeVisible()
})

test('submitting shows progress and then arrives at Review with every requirement', async ({ page }) => {
  await page.getByLabel('Requirement text').fill(REQUIREMENTS)
  await confirmAndSend(page)
  await agreeToAiProcessing(page)

  // Queued first, then the running job with its steps
  const progress = page.getByRole('progressbar')
  await expect(progress).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Finding your requirements' })).toBeVisible()
  await expect(page.getByText('You can leave this page; it keeps running')).toBeVisible()

  await expect(page).toHaveURL(/\/review$/, { timeout: 30_000 })
  await expect(page.getByRole('heading', { name: `Requirements ${REQUIREMENT_COUNT}` })).toBeVisible()
  const list = page.getByRole('region', { name: 'Requirements' }).getByRole('list')
  await expect(list.getByRole('listitem')).toHaveCount(REQUIREMENT_COUNT)
  await expect(list.getByRole('listitem').first()).toContainText('R-001')
  await expect(list.getByRole('listitem').first()).toContainText('The librarian shall be able to register a new member')
  await expect(page.getByText(`${REQUIREMENT_COUNT} requirements`).first()).toBeVisible()
})

test.describe('Upload tab', () => {
  test.beforeEach(async ({ page }) => {
    await page.getByRole('tab', { name: 'Upload SRS document (PDF / DOCX)' }).click()
    await expect(page.getByRole('tab', { name: 'Upload SRS document (PDF / DOCX)' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText('Maximum file size: 10 MiB')).toBeVisible()
  })

  test('a file that is not PDF or DOCX is rejected with the reason', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Select document' }).click()
    await (await chooser).setFiles({ name: 'requirements.txt', mimeType: 'text/plain', buffer: Buffer.from('FR1: The system shall work.') })

    await expect(page.getByText('Upload rejected')).toBeVisible()
    await expect(page.getByText('Unsupported file type. Supported file types are PDF (.pdf) and DOCX (.docx).')).toBeVisible()
    await expect(page.getByText('Uploaded project documents')).toBeHidden()
  })

  test('a file over 10 MiB is rejected with its size', async ({ page }) => {
    const size = 10 * 1024 * 1024 + 1
    await page.locator('#file-upload').setInputFiles({ name: 'big-srs.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(size, 0x20) })

    await expect(page.getByText('Upload rejected')).toBeVisible()
    await expect(page.getByText(`File size is 10.00 MB (${size.toLocaleString('en-US')} bytes); the maximum allowed size is 10 MB`)).toBeVisible()
    await expect(page.getByText('Uploaded project documents')).toBeHidden()
  })

  test('a rejected file does not block picking a valid one after', async ({ page }) => {
    await page.locator('#file-upload').setInputFiles({ name: 'diagram.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) })
    await expect(page.getByText('Upload rejected')).toBeVisible()

    // A .docx of the right size passes the checks; its text lands in the box for review, nothing is sent yet
    await page.locator('#file-upload').setInputFiles({
      name: 'srs.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: Buffer.from('PK fake docx'),
    })
    await expect(page.getByText('Upload rejected')).toBeHidden()
    await expect(page.getByText('Text from srs.docx')).toBeVisible()
    await expect(page.getByLabel('Requirement text')).not.toHaveValue('')
    await expect(page.getByRole('dialog')).toBeHidden()
  })
})

import { expect, test, type Page } from '@playwright/test'
import { projectWithDiagram, signIn } from './support/app'

const diagram = (page: Page, version = 1) => page.getByRole('img', { name: `Library system · Use Case, version ${version}` })
/**
 * A drawn shape's label. SVG shapes have no ARIA role, so they are found by the element id the viewer uses for
 * tracing. Clicks go to the label: an actor is an unfilled stick figure, and Firefox hit-tests the empty middle
 * of its box as the background.
 */
const shape = (page: Page, label: string) => page.locator('[data-element-id]').filter({ hasText: label }).first().locator('text')
const versions = (page: Page) => page.getByRole('navigation', { name: 'Your diagrams' })

test.beforeEach(async ({ page }) => {
  await signIn(page)
  await projectWithDiagram(page)
  await expect(diagram(page)).toBeVisible()
})

test('zoom buttons enlarge, shrink and reset the drawing', async ({ page }) => {
  const width = async () => (await diagram(page).boundingBox())!.width
  const start = await width()

  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect.poll(width).toBeGreaterThan(start * 1.1)
  const zoomed = await width()

  await page.getByRole('button', { name: 'Zoom out' }).click()
  await expect.poll(width).toBeLessThan(zoomed)

  await page.getByRole('button', { name: 'Zoom in' }).click()
  await page.getByRole('button', { name: 'Reset view' }).click()
  await expect.poll(async () => Math.round(await width())).toBe(Math.round(start))
})

test('clicking a shape shows the requirement it was traced to', async ({ page }) => {
  await expect(page.getByText('Click a shape in the diagram to see the requirement it came from.')).toBeVisible()
  await shape(page, 'Issue book').click()

  const side = page.getByRole('complementary')
  await expect(side.getByText('Selected · use case')).toBeVisible()
  await expect(side.getByText('Traced to')).toBeVisible()
  await expect(side.getByRole('listitem').filter({ hasText: 'R-003' })).toContainText('The librarian shall issue a book to a registered member for 14 days.')

  await shape(page, 'Librarian').click()
  await expect(side.getByText('Selected · actor')).toBeVisible()
  await expect(side.getByText('R-001')).toBeVisible()
})

test('a shape the generator assumed says it has no source requirement', async ({ page }) => {
  await shape(page, 'Log in').click()
  const side = page.getByRole('complementary')
  await expect(side.getByText('Selected · use case')).toBeVisible()
  await expect(side.getByText('No source requirement: this one was assumed by the generator.')).toBeVisible()
})

test('a plain-language change makes a new version, and older versions stay viewable', async ({ page }) => {
  const box = page.getByRole('textbox', { name: 'Describe a change to the diagram' })
  const apply = page.getByRole('button', { name: 'Apply change' })
  await expect(apply).toBeDisabled()
  await box.fill('rename Issue book to Lend a book')
  await apply.click()

  await expect(diagram(page, 2)).toBeVisible({ timeout: 20_000 })
  await expect(diagram(page, 2)).toContainText('Lend a book')
  await expect(diagram(page, 2)).not.toContainText('Issue book')
  await expect(page.getByRole('list', { name: 'Changes to this diagram' })).toContainText('rename Issue book to Lend a book')
  await expect(versions(page).getByRole('link', { name: /^v2/ })).toBeVisible()

  // Switch back to version 1
  await versions(page).getByRole('link', { name: /^v1/ }).click()
  await expect(diagram(page, 1)).toBeVisible()
  await expect(diagram(page, 1)).toContainText('Issue book')
  await versions(page).getByRole('link', { name: /^v2/ }).click()
  await expect(diagram(page, 2)).toContainText('Lend a book')
})

test('a change the editor does not understand is refused and no version is made', async ({ page }) => {
  await page.getByRole('textbox', { name: 'Describe a change to the diagram' }).fill('make it prettier please')
  await page.getByRole('button', { name: 'Apply change' }).click()
  await expect(page.getByText(/Try something like/).last()).toBeVisible()
  await expect(versions(page).getByRole('link', { name: /^v2/ })).toHaveCount(0)
  await expect(diagram(page, 1)).toBeVisible()
})

test('export menu downloads each format with a matching file name', async ({ page }) => {
  const formats: [RegExp, RegExp][] = [
    [/^PNG image/, /\.png$/],
    [/^SVG vector/, /\.svg$/],
    [/^PDF document/, /\.pdf$/],
    [/^Diagram source/, /\.(puml|dot|mmd|txt)$/],
    [/^Latest diagrams \(ZIP\)/, /\.zip$/],
    [/^All versions \(ZIP\)/, /\.zip$/],
  ]
  for (const [item, file] of formats) {
    await page.getByRole('button', { name: 'Export' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: item }).click()
    const name = (await download).suggestedFilename()
    expect(name, `file for ${item}`).toMatch(file)
    expect(name).toMatch(/library-system/)
  }
})

test('exported files are not empty and have the right file signature', async ({ page }) => {
  const save = async (item: RegExp) => {
    await page.getByRole('button', { name: 'Export' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: item }).click()
    const stream = await (await download).createReadStream()
    const chunks: Buffer[] = []
    for await (const c of stream) chunks.push(c as Buffer)
    return Buffer.concat(chunks)
  }
  expect((await save(/^PNG image/)).subarray(1, 4).toString()).toBe('PNG')
  expect((await save(/^SVG vector/)).toString()).toContain('<svg')
  expect((await save(/^PDF document/)).subarray(0, 5).toString()).toBe('%PDF-')
  expect((await save(/^Latest diagrams \(ZIP\)/)).subarray(0, 2).toString()).toBe('PK')
})

test('style panel: a new colour theme is previewed and saved', async ({ page }) => {
  const theme = page.getByRole('combobox', { name: 'Colour theme' })
  await expect(theme).toHaveValue(/default/i)
  await theme.selectOption({ label: 'High contrast' })
  await page.getByRole('combobox', { name: 'Layout direction' }).selectOption({ label: 'Left to right' })
  await page.getByRole('button', { name: 'Preview' }).click()
  await expect(page.getByRole('button', { name: 'Clear preview' })).toBeVisible()

  await page.getByRole('button', { name: 'Save changes' }).click()
  // "Save changes" is already enabled before the click, so it can't tell us the save finished. The preview is
  // cleared only once the save succeeds, so wait for that before reloading.
  await expect(page.getByRole('button', { name: 'Clear preview' })).toBeHidden()
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Colour theme' })).toHaveValue(/contrast/i)
  await expect(page.getByRole('combobox', { name: 'Layout direction' })).toHaveValue(/left|lr/i)
})

test('layout editor: moving an element with the keyboard and saving keeps the new position', async ({ page }) => {
  await page.getByRole('button', { name: 'Move elements' }).click()
  const canvas = page.getByRole('group', { name: /move elements/ })
  await expect(canvas).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save positions' })).toBeDisabled()

  const actor = canvas.getByRole('button', { name: 'Librarian (actor)' })
  const before = (await actor.boundingBox())!
  await actor.focus()
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await expect(page.getByText('1 element moved, not saved yet.')).toBeVisible()
  await expect.poll(async () => (await actor.boundingBox())!.x).toBeGreaterThan(before.x)

  await page.getByRole('button', { name: 'Save positions' }).click()
  await expect(page.getByRole('button', { name: 'Save positions' })).toBeHidden({ timeout: 20_000 })
  await expect(versions(page).getByRole('link', { name: /^v2/ })).toBeVisible()
  await expect(page.getByText('Elements in this version were moved by hand')).toBeVisible()
})

test('layout editor: Cancel puts everything back', async ({ page }) => {
  await page.getByRole('button', { name: 'Move elements' }).click()
  const actor = page.getByRole('group', { name: /move elements/ }).getByRole('button', { name: 'Member (actor)' })
  await actor.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByText('1 element moved, not saved yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('button', { name: 'Save positions' })).toBeHidden()
  await expect(versions(page).getByRole('link', { name: /^v2/ })).toHaveCount(0)
})

/**
 * The in-browser export of a moved diagram (PNG, SVG, PDF from the canvas on screen) and the Export menu's remaining
 * paths. jsdom cannot decode images or draw on a canvas, so those browser parts are replaced with small fakes.
 */
import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '@/mocks/node'
import { exportDrawn } from './export-drawn'
import { ExportMenu } from './export-menu'
import { svgMarkup, svgToPng } from './export-svg'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

const API = 'http://localhost/api/v1'

const holders: HTMLElement[] = []
function canvasSvg(attrs = 'viewBox="10 20 400 200"') {
  const holder = document.createElement('div')
  holders.push(holder)
  holder.innerHTML = `<svg ${attrs} class="canvas"><rect x="300" y="40" width="60" height="30"/></svg>`
  document.body.append(holder)
  return holder.querySelector('svg')!
}

type Ctx = { fillStyle: string; fillRect: ReturnType<typeof vi.fn>; scale: ReturnType<typeof vi.fn>; drawImage: ReturnType<typeof vi.fn> }
let ctx: Ctx | null
let produced: Blob | null
const originalCreate = URL.createObjectURL
const originalRevoke = URL.revokeObjectURL

beforeEach(() => {
  ctx = { fillStyle: '', fillRect: vi.fn(), scale: vi.fn(), drawImage: vi.fn() }
  produced = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })
  URL.createObjectURL = vi.fn(() => 'blob:svg')
  URL.revokeObjectURL = vi.fn()
  HTMLImageElement.prototype.decode = vi.fn(() => Promise.resolve())
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback, type?: string) {
    cb(produced && type === 'image/png' ? new Blob([new Uint8Array([137, 80])], { type }) : produced)
  })
})
afterEach(() => {
  URL.createObjectURL = originalCreate
  URL.revokeObjectURL = originalRevoke
  vi.restoreAllMocks()
  holders.splice(0).forEach((h) => h.remove())
})

describe('svgMarkup', () => {
  it('sizes from the viewBox and puts a white sheet at its origin', () => {
    const { markup, width, height } = svgMarkup(canvasSvg())
    expect([width, height]).toEqual([400, 200])
    expect(markup).toContain('<rect x="10" y="20" width="400" height="200" fill="#ffffff"')
    expect(markup).not.toContain('class="canvas"')
  })

  it('falls back to the element size, then to 800 x 600, and skips empty styles', () => {
    const svg = canvasSvg('')
    Object.defineProperty(svg, 'viewBox', { value: { baseVal: null } })
    Object.defineProperty(svg, 'clientWidth', { value: 320 })
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: () => '' } as unknown as CSSStyleDeclaration)
    const sized = svgMarkup(svg)
    expect([sized.width, sized.height]).toEqual([320, 600])
    expect(sized.markup).toContain('<rect x="0" y="0" width="320" height="600"')
    expect(sized.markup).not.toContain('style=')

    const bare = canvasSvg('')
    Object.defineProperty(bare, 'viewBox', { value: { baseVal: { x: 0, y: 0, width: 0, height: 0 } } })
    expect(svgMarkup(bare)).toMatchObject({ width: 800, height: 600 })
  })
})

describe('exportDrawn', () => {
  it('draws a PNG at twice the size and frees the image URL', async () => {
    const blob = await exportDrawn(canvasSvg(), 'png')!
    expect(blob.type).toBe('image/png')
    expect(ctx!.scale).toHaveBeenCalledWith(2, 2)
    expect(ctx!.drawImage).toHaveBeenCalledWith(expect.any(HTMLImageElement), 0, 0, 400, 200)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:svg')
  })

  it('returns the SVG markup as a file, and nothing for the source', async () => {
    const blob = await exportDrawn(canvasSvg(), 'svg')!
    expect(blob.type).toBe('image/svg+xml')
    expect(exportDrawn(canvasSvg(), 'source')).toBeNull()
  })

  it('writes a one-page PDF from a white-backed JPEG of the canvas', async () => {
    const blob = await exportDrawn(canvasSvg(), 'pdf')!
    expect(blob.type).toBe('application/pdf')
    const text = new TextDecoder('latin1').decode(await blob.arrayBuffer())
    expect(text).toContain('/Width 800 /Height 400')
    expect(text).toContain('/MediaBox [0 0 300 150]')
    expect(ctx!.fillStyle).toBe('#ffffff')
    expect(ctx!.fillRect).toHaveBeenCalledWith(0, 0, 800, 400)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:svg')
  })

  it.each([
    ['png', 'This browser cannot draw the PNG.'],
    ['pdf', 'This browser cannot draw the PDF.'],
  ] as const)('refuses a %s when the browser has no 2D canvas', async (format, message) => {
    ctx = null
    await expect(exportDrawn(canvasSvg(), format)!).rejects.toThrow(message)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:svg')
  })

  it.each([
    ['png', 'This browser cannot draw the PNG.'],
    ['pdf', 'This browser cannot draw the PDF.'],
  ] as const)('refuses a %s when the canvas produces no image', async (format, message) => {
    produced = null
    await expect(exportDrawn(canvasSvg(), format)!).rejects.toThrow(message)
  })

  it('draws a PNG at another scale', async () => {
    await svgToPng(canvasSvg(), 3)
    expect(ctx!.scale).toHaveBeenCalledWith(3, 3)
  })
})

describe('ExportMenu remaining paths', () => {
  const saved: string[] = []
  beforeEach(() => {
    saved.length = 0
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download)
    })
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })
  const menu = (props: Partial<Parameters<typeof ExportMenu>[0]> = {}) =>
    render(<ExportMenu diagramId="dg_1" title="Clinic · Use Case" versionIndex={0} projectId="pr_1" projectName="Clinic" {...props} />)

  it('reuses the PNG the viewer already loaded', async () => {
    const requests: string[] = []
    server.events.on('request:start', ({ request }) => void requests.push(request.url))
    const user = userEvent.setup()
    menu({ png: new Blob([new Uint8Array([1])], { type: 'image/png' }) })
    await user.click(screen.getByRole('button', { name: /export/i }))
    await user.click(await screen.findByRole('menuitem', { name: /PNG image/ }))
    await waitFor(() => expect(saved).toEqual(['clinic-use-case.png']))
    expect(requests).toEqual([])
    server.events.removeAllListeners()
  })

  it('says the renderer is down when an export answers 424', async () => {
    server.use(http.get(`${API}/diagrams/dg_1/export`, () => HttpResponse.json({ detail: 'Kroki down' }, { status: 424 })))
    const user = userEvent.setup()
    menu()
    await user.click(screen.getByRole('button', { name: /export/i }))
    await user.click(await screen.findByRole('menuitem', { name: /PDF document/ }))
    expect(await screen.findByText('Diagram renderer unavailable, try again in a minute.')).toHaveAttribute('role', 'alert')
  })

  it('shows the error when the ZIP or the source export fails', async () => {
    server.use(
      http.get(`${API}/projects/pr_1/diagrams/export`, () => HttpResponse.error()),
      http.get(`${API}/diagrams/dg_1/export`, () => new HttpResponse(null, { status: 500 })),
    )
    const user = userEvent.setup()
    menu()
    await user.click(screen.getByRole('button', { name: /export/i }))
    await user.click(await screen.findByRole('menuitem', { name: /All versions \(ZIP\)/ }))
    expect(await screen.findByText('The server did not respond. It may still be starting; try again in a moment.')).toHaveAttribute('role', 'alert')

    await user.click(screen.getByRole('button', { name: /export/i }))
    await user.click(await screen.findByRole('menuitem', { name: /Diagram source/ }))
    expect(await screen.findByText('Request failed (500).')).toHaveAttribute('role', 'alert')
  })
})

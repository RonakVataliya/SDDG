/** The layout canvas on its own: every shape, picking and dragging with the pointer, keys, and read-only drawing. */
import { configure, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { LayoutElement, LayoutLine } from '@/api/client'
import { LayoutCanvas } from './layout-canvas'

// Generous waits: the whole suite runs many files in parallel on few cores.
configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 30000 })

beforeAll(() => {
  // jsdom has no PointerEvent; a MouseEvent with a pointer id is all the canvas reads.
  if (typeof window.PointerEvent === 'undefined') {
    class PointerEventPolyfill extends MouseEvent {
      pointerId: number
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
      }
    }
    window.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent
  }
})
afterEach(() => vi.restoreAllMocks())

const el = (id: string, kind: string, label: string, x: number, y = 100): LayoutElement => ({ id, kind, label, x, y })
const ELEMENTS = [
  el('a', 'actor', 'Patient', 50),
  el('s', 'start', '', 150),
  el('e', 'end', 'done', 250),
  el('d', 'decision', 'Free slot?', 350),
  el('st', 'data_store', 'Bookings', 450),
  el('c', 'class', 'Booking', 550),
  el('p', 'process', 'Check slot', 650),
]
const LINES: LayoutLine[] = [
  { id: 'l1', kind: 'include', source: 'a', target: 'd' },
  { id: 'l2', kind: 'association', source: 'c', target: 'p', label: '  ' },
  { id: 'l3', kind: 'message', source: 'p', target: 'p', label: 'retry' },
  { id: 'l4', kind: 'flow', source: 'p', target: 'gone' },
  { id: 'l5', kind: 'flow', source: 'st', target: 'c', label: 'A very long data flow name that will not fit on the line at all' },
]

const node = (id: string) => document.querySelector<SVGGElement>(`[data-element="${id}"]`)!
const svg = () => document.querySelector<SVGSVGElement>('svg[data-layout-canvas]')!

describe('LayoutCanvas', () => {
  it('draws every shape and line style read-only', () => {
    render(<LayoutCanvas elements={ELEMENTS} lines={LINES} positions={{}} label="Clinic" />)
    expect(screen.getByRole('group', { name: 'Clinic' })).toBeInTheDocument()
    expect(node('a')).not.toHaveAttribute('role')
    expect(node('s').querySelector('text')).toBeNull()
    expect(node('e').querySelectorAll('circle')).toHaveLength(2)
    expect(node('d').querySelector('path')!.getAttribute('d')).toMatch(/^M0 /)
    expect(node('st').querySelector('rect')).toHaveClass('stroke-transparent')
    expect(node('c').querySelector('rect')).toHaveAttribute('rx', '2')
    expect(node('p').querySelector('rect')).toHaveAttribute('rx', '8')
    expect(document.querySelector('[data-line="l1"] path')).toHaveAttribute('stroke-dasharray', '6 4')
    expect(document.querySelector('[data-line="l1"] text')).toHaveTextContent('«include»')
    expect(document.querySelector('[data-line="l2"] path')).not.toHaveAttribute('marker-end')
    expect(document.querySelector('[data-line="l2"] text')).toBeNull()
    expect(document.querySelector('[data-line="l3"] path')!.getAttribute('d')).toContain('C')
    expect(document.querySelector('[data-line="l4"]')).toBeNull()
    expect(document.querySelector('[data-line="l5"] title')).toHaveTextContent(/A very long data flow name/)
    // Pointer and keys do nothing on a read-only drawing.
    fireEvent.pointerDown(node('c'), { button: 0, pointerId: 1 })
    expect(node('c').querySelector('rect')).toHaveClass('stroke-ink')
  })

  it('picks with clicks and shift-clicks, drags the group, and ignores other buttons and pointers', () => {
    const onMove = vi.fn()
    render(<LayoutCanvas elements={ELEMENTS} lines={LINES} positions={{ c: { x: 560, y: 110 } }} onMove={onMove} label="Clinic" />)
    const pressed = (id: string) => node(id).getAttribute('aria-pressed')

    fireEvent.pointerDown(node('c'), { button: 2, pointerId: 1 }) // right button: nothing
    expect(pressed('c')).toBe('false')

    fireEvent.pointerDown(node('c'), { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(svg(), { pointerId: 1 })
    fireEvent.pointerDown(node('d'), { button: 0, pointerId: 1, shiftKey: true, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(svg(), { pointerId: 1 })
    expect([pressed('c'), pressed('d')]).toEqual(['true', 'true'])
    // Every shape is drawn selected.
    for (const id of ['s', 'e', 'st', 'a']) {
      fireEvent.pointerDown(node(id), { button: 0, pointerId: 1, shiftKey: true })
      fireEvent.pointerUp(svg(), { pointerId: 1 })
    }
    expect(node('s').querySelector('circle')).toHaveClass('fill-accent')
    expect(node('e').querySelectorAll('circle')[1]).toHaveClass('fill-accent')
    expect(node('st').querySelector('path')).toHaveClass('stroke-accent')
    expect(node('a').querySelector('g')).toHaveClass('stroke-accent')

    // Shift-clicking a picked element takes it out of the group, and does not start a drag.
    fireEvent.pointerDown(node('d'), { button: 0, pointerId: 1, shiftKey: true, clientX: 0, clientY: 0 })
    expect(pressed('d')).toBe('false')
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 50, clientY: 50 })
    expect(onMove).not.toHaveBeenCalled()

    // Pressing on a picked element keeps the group and drags it.
    fireEvent.pointerDown(node('c'), { button: 0, pointerId: 7, clientX: 100, clientY: 100 })
    expect(pressed('s')).toBe('true')
    fireEvent.pointerMove(svg(), { pointerId: 8, clientX: 150, clientY: 150 }) // another pointer
    fireEvent.pointerMove(svg(), { pointerId: 7, clientX: 100, clientY: 100 }) // no movement
    expect(onMove).not.toHaveBeenCalled()
    fireEvent.pointerMove(svg(), { pointerId: 7, clientX: 120, clientY: 90 })
    expect(onMove).toHaveBeenCalledWith(expect.arrayContaining(['c', 's', 'e', 'st', 'a']), 20, -10)
    fireEvent.pointerUp(svg(), { pointerId: 8 }) // another pointer: still dragging
    fireEvent.pointerMove(svg(), { pointerId: 7, clientX: 130, clientY: 90 })
    expect(onMove).toHaveBeenCalledTimes(2)
    fireEvent.pointerCancel(svg(), { pointerId: 7 })
    fireEvent.pointerMove(svg(), { pointerId: 7, clientX: 200, clientY: 200 })
    expect(onMove).toHaveBeenCalledTimes(2)

    // A shift-press on the background keeps the picks; a plain one clears them.
    fireEvent.pointerDown(svg(), { shiftKey: true })
    expect(pressed('c')).toBe('true')
    fireEvent.pointerDown(svg())
    expect(pressed('c')).toBe('false')
  })

  it('maps screen to drawing coordinates when the browser gives a screen matrix', () => {
    const onMove = vi.fn()
    render(<LayoutCanvas elements={ELEMENTS} lines={[]} positions={{}} onMove={onMove} label="Clinic" />)
    const transform = vi.fn((p: { x: number; y: number }) => ({ x: p.x * 2, y: p.y * 2 }))
    const original = globalThis.DOMPoint
    globalThis.DOMPoint = class {
      constructor(public x: number, public y: number) {}
      matrixTransform() {
        return transform(this)
      }
    } as unknown as typeof DOMPoint
    try {
      Object.defineProperty(svg(), 'getScreenCTM', { value: () => ({ inverse: () => ({}) }) })
      fireEvent.pointerDown(node('p'), { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 15, clientY: 10 })
      expect(onMove).toHaveBeenCalledWith(['p'], 10, 0)
    } finally {
      globalThis.DOMPoint = original
    }
  })

  it('moves with arrow keys, picks with Space or Enter, clears with Escape and ignores other keys', () => {
    const onMove = vi.fn()
    render(<LayoutCanvas elements={ELEMENTS} lines={[]} positions={{}} onMove={onMove} label="Clinic" />)
    fireEvent.keyDown(node('c'), { key: 'ArrowLeft' })
    expect(onMove).toHaveBeenLastCalledWith(['c'], -10, 0)
    fireEvent.keyDown(node('c'), { key: 'Enter' })
    fireEvent.keyDown(node('p'), { key: ' ' })
    fireEvent.keyDown(node('c'), { key: 'ArrowUp', shiftKey: true })
    expect(onMove).toHaveBeenLastCalledWith(['c', 'p'], 0, -50)
    fireEvent.keyDown(node('c'), { key: 'a' })
    expect(node('c').getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(node('c'), { key: 'Escape' })
    expect(node('c').getAttribute('aria-pressed')).toBe('false')
    expect(onMove).toHaveBeenCalledTimes(2)
  })
})

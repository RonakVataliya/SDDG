/** Every shape, line style and edge case of the layout geometry helpers. */
import { describe, expect, it } from 'vitest'
import { bends, boundsOf, boxFor, edgePoint, lineLook, LINE_H, route, selfLoop, shapeOf, union, wrapLabel } from './layout-geometry'

describe('layout geometry: all cases', () => {
  it('maps every element kind to its shape', () => {
    const cases: [string, string][] = [
      ['Actor', 'actor'], ['use_case', 'ellipse'], ['usecase', 'ellipse'], ['start', 'start'], ['initial', 'start'],
      ['end', 'end'], ['final', 'end'], ['stop', 'end'], ['decision', 'diamond'], ['merge', 'diamond'], ['branch', 'diamond'],
      ['data_store', 'store'], ['external_entity', 'rect'], ['class', 'rect'], ['interface', 'rect'], ['component', 'rect'],
      ['participant', 'rect'], ['process', 'round'],
    ]
    for (const [kind, shape] of cases) expect(shapeOf(kind)).toBe(shape)
  })

  it('sizes start, end, diamond and plain shapes, and keeps an empty label as one blank line', () => {
    expect(wrapLabel('   ')).toEqual([''])
    expect(boxFor('start', '')).toMatchObject({ w: 20, h: 20 })
    expect(boxFor('final', 'x')).toMatchObject({ w: 24, h: 24 })
    expect(boxFor('decision', 'ok?')).toMatchObject({ shape: 'diamond', w: 77, h: LINE_H + 34 })
    expect(boxFor('process', 'Check the loan')).toMatchObject({ shape: 'round', w: 126, h: LINE_H + 20 })
  })

  it('finds the edge of a diamond, a circle and a box hit straight on', () => {
    const c = { x: 0, y: 0 }
    expect(edgePoint(boxFor('decision', 'ok?'), c, c)).toBe(c)
    const d = boxFor('decision', 'ok?')
    expect(edgePoint(d, c, { x: 100, y: 0 })).toEqual({ x: d.w / 2, y: 0 })
    expect(edgePoint(boxFor('start', ''), c, { x: 0, y: 50 }).y).toBeCloseTo(10)
    const box = boxFor('class', 'Book')
    expect(edgePoint(box, c, { x: 0, y: 100 })).toEqual({ x: 0, y: box.h / 2 })
    expect(edgePoint(box, c, { x: 100, y: 0 })).toEqual({ x: box.w / 2, y: 0 })
  })

  it('numbers self lines in order instead of spreading them sideways', () => {
    const out = bends([
      { id: 'a', source: 'x', target: 'x', kind: 'message' },
      { id: 'b', source: 'x', target: 'x', kind: 'message' },
    ] as never)
    expect([out.get('a'), out.get('b')]).toEqual([0, 1])
  })

  it('styles every line kind', () => {
    expect(lineLook('extend')).toEqual({ dashed: true, head: 'arrow', label: '«extend»' })
    expect(lineLook('Generalization')).toEqual({ dashed: false, head: 'triangle' })
    expect(lineLook('inheritance')).toEqual({ dashed: false, head: 'triangle' })
    expect(lineLook('realization')).toEqual({ dashed: true, head: 'triangle' })
    expect(lineLook('implementation')).toEqual({ dashed: true, head: 'triangle' })
    expect(lineLook('dependency')).toEqual({ dashed: true, head: 'arrow' })
    for (const k of ['association', 'aggregation', 'composition']) expect(lineLook(k)).toEqual({ dashed: false, head: 'none' })
  })

  it('draws a bent line between two elements on the same spot without dividing by zero', () => {
    const box = boxFor('class', 'Book')
    const r = route(box, { x: 5, y: 5 }, box, { x: 5, y: 5 }, 10)
    expect(r.d).toMatch(/^M5 5Q5 5 5 5$/)
  })

  it('gives an empty drawing a default area', () => {
    expect(boundsOf([])).toEqual({ x: 0, y: 0, w: 400, h: 300 })
  })

  it('wraps at exactly the line width and ignores spaces at the ends', () => {
    expect(wrapLabel('aaaa bbbb', 9)).toEqual(['aaaa bbbb'])
    expect(wrapLabel('aaaa bbbbb', 9)).toEqual(['aaaa', 'bbbbb'])
    expect(wrapLabel(' Issue book ')).toEqual(['Issue book'])
  })

  it('sizes actors and use cases from their longest label line', () => {
    expect(boxFor('actor', 'Librarian')).toEqual({ shape: 'actor', w: 36, h: 52, text: ['Librarian'] })
    expect(boxFor('use_case', 'Browse the full canteen menu')).toEqual({
      shape: 'ellipse', w: 23 * 7 + 48, h: 2 * LINE_H + 26, text: ['Browse the full canteen', 'menu'],
    })
  })

  it('ends a slanted line on the outline of circles and diamonds', () => {
    const c = { x: 0, y: 0 }
    const toward = { x: 100, y: 100 }
    const start = edgePoint(boxFor('start', ''), c, toward)
    expect([start.x, start.y].map((v) => v.toFixed(3))).toEqual(['7.071', '7.071']) // radius 10
    const end = edgePoint(boxFor('end', ''), c, toward)
    expect([end.x, end.y].map((v) => v.toFixed(3))).toEqual(['8.485', '8.485']) // radius 12
    const d = boxFor('decision', 'ok?')
    const p = edgePoint(d, c, { x: 100, y: 40 })
    expect(Math.abs(p.x) / (d.w / 2) + Math.abs(p.y) / (d.h / 2)).toBeCloseTo(1)
    expect(p.y / p.x).toBeCloseTo(0.4)
  })

  it('puts the label point in the middle of a straight or bent line', () => {
    const box = boxFor('class', 'Book')
    const straight = route(box, { x: 0, y: 0 }, box, { x: 300, y: 100 })
    expect(straight.mid).toEqual({ x: (straight.start.x + straight.end.x) / 2, y: (straight.start.y + straight.end.y) / 2 })
    const bent = route(box, { x: 0, y: 0 }, box, { x: 300, y: 0 }, 10)
    expect(bent.d).toContain('Q150 20 ') // the curve's control point, 2 x 10 px to the side
    expect(bent.mid.x).toBeCloseTo(0.25 * bent.start.x + 0.5 * 150 + 0.25 * bent.end.x)
    expect(bent.mid.y).toBeCloseTo(0.25 * bent.start.y + 0.5 * 20 + 0.25 * bent.end.y)
  })

  it('draws self loops off the top-right corner, each one larger', () => {
    const box = boxFor('state', 'Waiting') // 90 x 36
    const first = selfLoop(box, { x: 100, y: 100 })
    expect(first.d).toBe('M118 82C118 40.4 186.6 96.4 145 96.4')
    expect(first.start).toEqual({ x: 118, y: 82 })
    expect(first.end.x).toBe(145)
    expect(first.end.y).toBeCloseTo(96.4)
    expect(first.mid.x).toBeCloseTo(160.6)
    expect(first.mid.y).toBeCloseTo(66.4)
    const second = selfLoop(box, { x: 100, y: 100 }, 1)
    expect(second.d).toBe('M118 82C118 18 209 96.4 145 96.4')
    expect(second.mid.x).toBeCloseTo(169)
    expect(second.mid.y).toBeCloseTo(58)
  })

  it('styles include lines and plain lines', () => {
    expect(lineLook('include')).toEqual({ dashed: true, head: 'arrow', label: '«include»' })
    for (const k of ['message', 'data_flow', 'flow', 'transition']) expect(lineLook(k)).toEqual({ dashed: false, head: 'arrow' })
  })

  it('finds the area of a drawing, with room for actor names', () => {
    const actor = boxFor('actor', 'Librarian') // name 63 px wide, wider than the figure
    const book = boxFor('class', 'Book') // 90 x 36
    expect(boundsOf([{ box: actor, at: { x: 100, y: 100 } }, { box: book, at: { x: 300, y: 200 } }])).toEqual({
      x: 28.5, y: 34, w: 356.5, h: 224,
    })
    expect(boundsOf([{ box: book, at: { x: 100, y: 100 } }, { box: actor, at: { x: 300, y: 300 } }])).toEqual({
      x: 15, y: 42, w: 356.5, h: 348,
    })
    expect(boundsOf([{ box: boxFor('actor', 'Al'), at: { x: 0, y: 0 } }], 0)).toEqual({ x: -18, y: -26, w: 36, h: 76 })
    expect(boundsOf([{ box: boxFor('actor', 'A very long actor name here'), at: { x: 0, y: 0 } }], 0)).toEqual({
      x: -77, y: -26, w: 154, h: 92,
    })
  })

  it('joins two areas', () => {
    const a = { x: 10, y: 20, w: 100, h: 50 }
    const b = { x: 30, y: 5, w: 200, h: 20 }
    expect(union(a, b)).toEqual({ x: 10, y: 5, w: 220, h: 65 })
    expect(union(b, a)).toEqual({ x: 10, y: 5, w: 220, h: 65 })
  })

  it('sets exact sideways offsets for lines between the same two elements', () => {
    const line = (id: string, source: string, target: string) => ({ id, kind: 'message', source, target })
    const two = bends([line('ab', 'a', 'b'), line('ba', 'b', 'a')])
    expect([two.get('ab'), two.get('ba')]).toEqual([-14, -14]) // opposite directions, so opposite sides on screen
    const three = bends([line('m1', 'a', 'b'), line('m2', 'a', 'b'), line('m3', 'a', 'b')])
    expect([three.get('m1'), three.get('m2'), three.get('m3')]).toEqual([-28, 0, 28])
    const apart = bends([line('x', 'a', 'bc'), line('y', 'ab', 'c')]) // different pairs whose names join alike
    expect([apart.get('x'), apart.get('y')]).toEqual([0, 0])
  })

  it('bends a slanted line to its left and keeps a straight line straight', () => {
    const box = boxFor('class', 'Book')
    expect(route(box, { x: 0, y: 0 }, box, { x: 300, y: 100 }, 10).d).toContain('Q143.7 69 ')
    expect(route(box, { x: 0, y: 0 }, box, { x: 300, y: 0 }).d).toBe('M45 0L255 0')
  })

  it('sizes a plain box by the box, even when a long word is wider', () => {
    const box = boxFor('class', 'x'.repeat(40)) // 280 px of text, box capped at 240
    expect(boundsOf([{ box, at: { x: 0, y: 0 } }], 0)).toEqual({ x: -120, y: -18, w: 240, h: 36 })
  })
})

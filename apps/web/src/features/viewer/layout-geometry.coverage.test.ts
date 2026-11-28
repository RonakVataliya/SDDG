/** Every shape, line style and edge case of the layout geometry helpers. */
import { describe, expect, it } from 'vitest'
import { bends, boundsOf, boxFor, edgePoint, lineLook, LINE_H, route, shapeOf, wrapLabel } from './layout-geometry'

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
})

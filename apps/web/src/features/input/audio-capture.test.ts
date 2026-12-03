import { isFragment, sameLine, MAX_CHUNK_MS, MIN_CHUNK_MS, PAUSE_MS, rmsLevel, shouldCut, transcriptLines } from './audio-capture'

describe('audio capture helpers', () => {
  it('measures silence as 0 and a full-scale signal as about 1', () => {
    expect(rmsLevel(new Uint8Array(0))).toBe(0)
    expect(rmsLevel(new Uint8Array(64).fill(128))).toBe(0)
    expect(rmsLevel(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 0 : 255)))).toBeGreaterThan(0.99)
  })

  it('cuts a piece at a pause after speech, or at the maximum length', () => {
    expect(shouldCut(MIN_CHUNK_MS - 1, PAUSE_MS, true)).toBe(false) // too short
    expect(shouldCut(MIN_CHUNK_MS, PAUSE_MS - 1, true)).toBe(false) // still talking
    expect(shouldCut(MIN_CHUNK_MS, PAUSE_MS, true)).toBe(true)
    expect(shouldCut(MIN_CHUNK_MS * 2, PAUSE_MS * 2, false)).toBe(false) // nothing said: wait for the maximum
    expect(shouldCut(MAX_CHUNK_MS, 0, false)).toBe(true)
  })

  it('splits a transcript into one sentence per line and drops phantom phrases', () => {
    expect(transcriptLines('  The clerk shall add books.  Members can search!  Is renewal needed? ')).toEqual([
      'The clerk shall add books.',
      'Members can search!',
      'Is renewal needed?',
    ])
    expect(transcriptLines('Version 2.5 is fine.')).toEqual(['Version 2.5 is fine.'])
    expect(transcriptLines('Thank you.')).toEqual([])
    expect(transcriptLines('   ')).toEqual([])
  })

  it('drops made-up scraps like "The user can..." but keeps real sentences', () => {
    expect(transcriptLines('The user can... The user can…')).toEqual([])
    expect(transcriptLines('The user can... Students pay online after pick up.')).toEqual(['Students pay online after pick up.'])
    expect(isFragment('The system shall...')).toBe(true)
    expect(isFragment('Staff move each order through preparing, ready and collected...')).toBe(false) // real content
    expect(isFragment('Can kitchen staff see incoming orders?')).toBe(false)
    expect(sameLine('Students browse the menu.', '  students browse the MENU ')).toBe(true)
    expect(sameLine('Students browse the menu.', 'Students pay online.')).toBe(false)
  })
})

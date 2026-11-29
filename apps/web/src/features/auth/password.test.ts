import { PASSWORD_RULES, passwordIsValid } from './password'

const failing = (p: string) => PASSWORD_RULES.filter((r) => !r.test(p)).map((r) => r.id)

describe('sign-up password rules', () => {
  it('accepts a password that meets every rule', () => {
    expect(passwordIsValid('Library#42')).toBe(true)
  })

  it('names each rule a password misses', () => {
    expect(failing('Ab#12')).toEqual(['length'])
    expect(failing('library#42')).toEqual(['case'])
    expect(failing('Library#4x')).toEqual(['digits'])
    expect(failing('Library42x')).toEqual(['symbol'])
    expect(failing('')).toEqual(['length', 'case', 'digits', 'symbol'])
  })

  it('does not count spaces as symbols', () => {
    expect(failing('Library 42')).toEqual(['symbol'])
  })

  it('accepts exactly 8 characters and needs both letter cases', () => {
    expect(failing('Ab#12cde')).toEqual([])
    expect(failing('LIBRARY#42')).toEqual(['case'])
  })

  it('is valid only when every rule passes', () => {
    expect(passwordIsValid('Ab#12')).toBe(false)
    expect(passwordIsValid('Library42x')).toBe(false)
  })

  it('shows each rule with its label', () => {
    expect(PASSWORD_RULES.map((r) => [r.id, r.label])).toEqual([
      ['length', 'At least 8 characters'],
      ['case', 'An uppercase and a lowercase letter'],
      ['digits', 'At least 2 numbers'],
      ['symbol', 'At least 1 symbol, such as ! @ # ?'],
    ])
  })
})

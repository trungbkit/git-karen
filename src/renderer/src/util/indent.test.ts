import { describe, expect, it } from 'vitest'
import { guessIndent } from './indent'

describe('guessIndent', () => {
  it('picks a tab when most indented lines start with one', () => {
    expect(guessIndent('a\n\tb\n\tc\n  d\n')).toBe('\t')
  })
  it('picks the smallest run of leading spaces', () => {
    expect(guessIndent('a\n    b\n        c\n')).toBe('    ')
    expect(guessIndent('a\n  b\n    c\n')).toBe('  ')
  })
  it('falls back to two spaces', () => {
    expect(guessIndent('one line')).toBe('  ')
    expect(guessIndent('a\n b\n')).toBe('  ')
  })
})

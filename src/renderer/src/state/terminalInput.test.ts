import { describe, expect, it } from 'vitest'
import { AccentedKeyInput, type KeyLike } from './terminalInput'

function key(type: string, k: string, keyCode = 65, extra: Partial<KeyLike> = {}): KeyLike {
  return { type, key: k, keyCode, isComposing: false, ctrlKey: false, altKey: false, metaKey: false, ...extra }
}

function setup() {
  const sent: string[] = []
  const input = new AccentedKeyInput((t) => sent.push(t))
  let prevented = 0
  const beforeInput = (data: string, inputType = 'insertText') =>
    input.beforeInput({ inputType, data, preventDefault: () => void prevented++ })
  return { sent, input, beforeInput, prevented: () => prevented }
}

describe('AccentedKeyInput', () => {
  it('leaves ASCII keys and named keys to xterm', () => {
    const h = setup()
    for (const k of ['u', ' ', 'Backspace', 'Enter', 'ArrowUp', 'Process']) {
      expect(h.input.key(key('keydown', k))).toBe(true)
      expect(h.input.key(key('keypress', k))).toBe(true)
      expect(h.input.key(key('keyup', k))).toBe(true)
    }
    expect(h.sent).toEqual([])
  })

  it('sends every letter of a key that types several (Vikey turning "uo" into "ươ")', () => {
    const h = setup()
    // the event says "ươ" or only one of its letters; the text the web view inserts is what counts
    expect(h.input.key(key('keydown', 'ươ'))).toBe(false)
    expect(h.input.key(key('keypress', 'ươ'))).toBe(false)
    h.beforeInput('ươ')
    expect(h.input.key(key('keyup', 'a'))).toBe(true)
    expect(h.input.key(key('keydown', 'ớ'))).toBe(false)
    h.beforeInput('ướ')
    h.input.key(key('keyup', 'a'))
    expect(h.sent).toEqual(['ươ', 'ướ'])
    expect(h.prevented()).toBe(2)
  })

  it("sends the key's own text when the web view inserts nothing", () => {
    const h = setup()
    h.input.key(key('keydown', 'ư'))
    h.input.key(key('keyup', 'a'))
    expect(h.sent).toEqual(['ư'])
  })

  it('leaves IME composition and modified keys to xterm', () => {
    const h = setup()
    expect(h.input.key(key('keydown', 'ơ', 229))).toBe(true)
    expect(h.input.key(key('keydown', 'ư', 65, { isComposing: true }))).toBe(true)
    expect(h.input.key(key('keydown', 'å', 65, { altKey: true }))).toBe(true)
    h.beforeInput('ươ')
    h.input.key(key('keyup', 'a'))
    expect(h.sent).toEqual([])
    expect(h.prevented()).toBe(0)
  })

  it('ignores input that is not typed text', () => {
    const h = setup()
    h.input.key(key('keydown', 'ư'))
    h.beforeInput('ư', 'insertCompositionText')
    h.input.key(key('keyup', 'a'))
    expect(h.sent).toEqual(['ư'])
    expect(h.prevented()).toBe(0)
  })
})

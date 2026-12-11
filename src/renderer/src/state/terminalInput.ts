// Text from input methods that type by posting key events (Vikey, OpenKey, EVKey...). To turn "uo" into "ươ" they
// send backspaces, then one key event that carries both letters; to restore a word that is not Vietnamese ("tẻ" back to
// "ter", "ẽ" to "ex") they do the same with plain ASCII letters. xterm only sends a key's text when it is a single
// character; otherwise it falls back to keypress, which sends just the first ("e") and stops the rest from being typed.
// Such keys are left to the web view, and the text it would insert is sent instead.

export interface KeyLike {
  type: string
  key: string
  code: string
  keyCode: number
  isComposing: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
}

export interface InputLike {
  inputType: string
  data: string | null
  preventDefault(): void
}

/** Key names that letter keys can report (a dead key such as Option+E, or a key an input method is handling) */
const LETTER_KEY_NAMES = new Set(['Dead', 'Process', 'Unidentified'])

/**
 * A key whose text xterm would not send whole: accented text, or several characters at once. Named keys such as "Enter"
 * are ASCII words too, but come from their own keys, while an input method posts its text on a letter key (KeyA).
 * IME composition is xterm's.
 */
function typesText(e: KeyLike): boolean {
  if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return false
  // eslint-disable-next-line no-control-regex -- any character outside ASCII
  if (/[^\x00-\x7f]/.test(e.key)) return true
  if (e.key.length < 2) return false
  return !/^[A-Z][A-Za-z0-9]*$/.test(e.key) || (/^Key[A-Z]$/.test(e.code) && !LETTER_KEY_NAMES.has(e.key))
}

export class AccentedKeyInput {
  /** The key's own text, until the text the web view inserts for it arrives */
  private pending: string | null = null

  constructor(private readonly send: (text: string) => void) {}

  /** For xterm's custom key event handler: false when the event is handled here and xterm must leave it alone. */
  key(e: KeyLike): boolean {
    if (e.type === 'keydown') {
      this.flush()
      if (!typesText(e)) return true
      this.pending = e.key
      return false
    }
    if (e.type === 'keypress') return this.pending === null
    // keyup: the web view inserted nothing, so send what the key said it types
    this.flush()
    return true
  }

  /** The terminal's textarea is about to receive text: send all of it, and keep it out of the textarea. */
  beforeInput(e: InputLike): void {
    if (this.pending === null || e.inputType !== 'insertText' || !e.data) return
    this.pending = null
    e.preventDefault()
    this.send(e.data)
  }

  private flush() {
    if (this.pending === null) return
    const text = this.pending
    this.pending = null
    this.send(text)
  }
}

export interface ShiftEnterLike extends KeyLike {
  shiftKey: boolean
  preventDefault(): void
}

/** What Shift+Enter sends: ESC CR (Meta+Enter), which coding agents read as a newline and zsh inserts as one. */
export const SHIFT_ENTER = '\x1b\r'

/**
 * xterm sends a bare CR for Shift+Enter, the same as Enter, so it submits the line instead of starting a new one.
 * For xterm's custom key event handler: false when the event is Shift+Enter, which is sent here on keydown.
 */
export function shiftEnter(e: ShiftEnterLike, send: (text: string) => void): boolean {
  if (e.key !== 'Enter' || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return true
  if (e.type === 'keydown') {
    e.preventDefault()
    send(SHIFT_ENTER)
  }
  // keypress would otherwise send its CR too; keyup is harmless
  return e.type === 'keyup'
}

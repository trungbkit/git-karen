// Accented text from input methods that type by posting key events (Vikey, OpenKey, EVKey...). To turn "uo" into
// "ươ" they send backspaces, then one key event that carries both letters. xterm only sends a key's text when it is
// a single character; otherwise it falls back to keypress, which sends just the first ("ư") and stops the rest from
// being typed. Such keys are left to the web view, and the text it would insert is sent instead.

export interface KeyLike {
  type: string
  key: string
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

/** A key that types non-ASCII text by itself (named keys such as "Enter" are ASCII; IME composition is xterm's). */
function typesAccentedText(e: KeyLike): boolean {
  return (
    !e.isComposing &&
    e.keyCode !== 229 &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    /[^\x00-\x7f]/.test(e.key)
  )
}

export class AccentedKeyInput {
  /** The key's own text, until the text the web view inserts for it arrives */
  private pending: string | null = null

  constructor(private readonly send: (text: string) => void) {}

  /** For xterm's custom key event handler: false when the event is handled here and xterm must leave it alone. */
  key(e: KeyLike): boolean {
    if (e.type === 'keydown') {
      this.flush()
      if (!typesAccentedText(e)) return true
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

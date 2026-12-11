// Syntax colours for the CodeMirror editor from the same Shiki tokens the read-only views use, so a file keeps its
// colours when it switches to editing. Tokens are computed for the whole document after a pause in typing; until they
// arrive, the previous decorations are mapped through the edits so colours stay on the text they belonged to.
import { RangeSetBuilder, type Extension, type Text } from '@codemirror/state'
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view'
import { tokenizeLines, type ThemeKind } from './highlighter'
import type { Token } from './tokens'

const DEBOUNCE_MS = 150

const markCache = new Map<string, Decoration>()
function markFor(t: Token): Decoration | null {
  if (!t.color && !t.fontStyle) return null
  let style = t.color ? `color:${t.color};` : ''
  if (t.fontStyle) {
    if (t.fontStyle & 1) style += 'font-style:italic;'
    if (t.fontStyle & 2) style += 'font-weight:600;'
    if (t.fontStyle & 4) style += 'text-decoration:underline;'
  }
  let mark = markCache.get(style)
  if (!mark) markCache.set(style, (mark = Decoration.mark({ attributes: { style } })))
  return mark
}

/** Decorations for the lines in view, from tokens computed for `doc`. */
export function buildDecorations(doc: Text, tokens: Token[][], ranges: readonly { from: number; to: number }[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  let lastLine = 0
  for (const { from, to } of ranges) {
    const first = Math.max(doc.lineAt(from).number, lastLine + 1)
    const last = doc.lineAt(to).number
    for (let n = first; n <= last; n++) {
      const line = doc.line(n)
      const lineTokens = tokens[n - 1]
      if (!lineTokens) continue
      let pos = line.from
      for (const t of lineTokens) {
        const end = Math.min(pos + t.content.length, line.to)
        const mark = end > pos ? markFor(t) : null
        if (mark) builder.add(pos, end, mark)
        pos = end
        if (pos >= line.to) break
      }
    }
    lastLine = last
  }
  return builder.finish()
}

/** Shiki highlighting for a document at `path`, in the light or dark token theme. */
export function shikiHighlight(path: string, theme: ThemeKind): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none
      /** Tokens for `tokensDoc`: they are only used while the document is still that one. */
      tokens: Token[][] | null = null
      tokensDoc: Text | null = null
      timer: ReturnType<typeof setTimeout> | undefined
      destroyed = false

      constructor(readonly view: EditorView) {
        this.schedule(0)
      }

      update(u: ViewUpdate) {
        if (u.docChanged) {
          this.decorations = this.decorations.map(u.changes)
          this.schedule(DEBOUNCE_MS)
        } else if (u.viewportChanged && this.tokens && this.tokensDoc === u.state.doc) {
          this.decorations = buildDecorations(u.state.doc, this.tokens, u.view.visibleRanges)
        }
      }

      schedule(delay: number) {
        clearTimeout(this.timer)
        this.timer = setTimeout(() => void this.tokenize(), delay)
      }

      async tokenize() {
        const doc = this.view.state.doc
        const tokens = await tokenizeLines(path, doc.toString(), theme)
        if (this.destroyed || this.view.state.doc !== doc) return
        this.tokens = tokens
        this.tokensDoc = doc
        this.decorations = tokens ? buildDecorations(doc, tokens, this.view.visibleRanges) : Decoration.none
        // an empty transaction makes CodeMirror read the new decorations
        this.view.dispatch({})
      }

      destroy() {
        this.destroyed = true
        clearTimeout(this.timer)
      }
    },
    { decorations: (p) => p.decorations }
  )
}

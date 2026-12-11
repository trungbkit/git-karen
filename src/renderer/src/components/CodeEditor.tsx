// The code editor used wherever Karen edits a file's text: the file explorer, the merged output of the conflict view
// and the hunk editor. CodeMirror 6, loaded on demand (import it through ui/LazyCodeEditor), with the same Shiki
// colours as the read-only views and Karen's look through its CSS variables.
import { useEffect, useImperativeHandle, useRef, type CSSProperties, type Ref } from 'react'
import { Annotation, Compartment, EditorState, RangeSet, RangeSetBuilder, StateEffect, StateField, Text, Transaction, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  GutterMarker,
  WidgetType,
  crosshairCursor,
  drawSelection,
  dropCursor,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type DecorationSet
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { bracketMatching, indentUnit } from '@codemirror/language'
import { shikiHighlight } from '../highlight/cmShiki'
import { useSyntaxEnabled, useThemeKind } from '../highlight/useHighlight'
import type { LineMark } from '../util/fileTree'
import { guessIndent } from '../util/indent'
import '../styles/editor.css'

export interface CodeEditorHandle {
  /** The text being edited, lines joined with "\n". */
  text(): string
  /** Replace the whole text; ⌘Z does not bring the previous text back (it was not an edit). */
  setText(text: string): void
  /** Replace the whole text with a fresh copy of the file: it becomes what `onDirty` compares against. */
  load(text: string): void
  /** The text that was just saved: `onDirty` compares against it from now on. */
  setBaseline(text: string): void
  /** Bring a line (1-based) to the middle of the view. */
  scrollToLine(line: number): void
  focus(): void
}

/** Lines `from`…`to - 1` (0-based) drawn with `className`; `from === to` draws a marker line before line `from`. */
export interface CodeBand {
  from: number
  to: number
  className: string
  /** Shown at the start of a marker line */
  label?: string
  title?: string
}

export interface CodeEditorProps {
  /** Picks the syntax colours */
  path: string
  /** The text to show: when it differs from the editor's text (a change made elsewhere) it replaces it. */
  value: string
  /** Called with the new text after every edit; leave it out on large files and read `text()` instead. */
  onChange?(text: string): void
  /** Whether the text differs from the one the editor started with (or the last `load` or `setBaseline`) */
  onDirty?(dirty: boolean): void
  readOnly?: boolean
  wrap?: boolean
  /** Changed-line markers by 1-based line, drawn in a gutter left of the line numbers */
  marks?: Map<number, LineMark>
  bands?: CodeBand[]
  /** Extra keys, in CodeMirror's notation (Mod-Enter, Mod-s, …) */
  keys?: { key: string; run(): void }[]
  autoFocus?: boolean
  ariaLabel: string
  className?: string
  style?: CSSProperties
  handleRef?: Ref<CodeEditorHandle>
}

// ------------------------------------------------------------------------------------------- changed-line markers

class MarkMarker extends GutterMarker {
  constructor(readonly kind: LineMark) {
    super()
  }
  eq(other: MarkMarker) {
    return other.kind === this.kind
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = `fx-mark ${this.kind}`
    el.title = this.kind === 'add' ? 'Added' : this.kind === 'mod' ? 'Changed' : 'Lines removed here'
    return el
  }
}
const MARKERS: Record<LineMark, MarkMarker> = { add: new MarkMarker('add'), mod: new MarkMarker('mod'), del: new MarkMarker('del') }

const setMarks = StateEffect.define<Map<number, LineMark>>()

/** The markers as of the last read from disk, moved along with edits. */
const marksField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    let next = value.map(tr.changes)
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue
      const doc = tr.state.doc
      const ranges = [...e.value]
        .map(([n, kind]) => [Math.min(Math.max(1, n), doc.lines), kind] as const)
        .sort((a, b) => a[0] - b[0])
        .map(([n, kind]) => MARKERS[kind].range(doc.line(n).from))
      next = RangeSet.of(ranges, true)
    }
    return next
  }
})

const marksGutter = [marksField, gutter({ class: 'cm-fx-marks', markers: (view) => view.state.field(marksField) })]

// ------------------------------------------------------------------------------------------------------- bands

class MarkerLine extends WidgetType {
  constructor(readonly className: string, readonly label: string | undefined, readonly title: string | undefined) {
    super()
  }
  eq(other: MarkerLine) {
    return other.className === this.className && other.label === this.label && other.title === this.title
  }
  toDOM() {
    const el = document.createElement('div')
    el.className = `cm-band-marker ${this.className}`
    if (this.title) el.title = this.title
    if (this.label) {
      const badge = document.createElement('span')
      badge.textContent = this.label
      el.appendChild(badge)
    }
    return el
  }
}

const setBands = StateEffect.define<CodeBand[]>()

function bandDecorations(doc: Text, bands: CodeBand[]): DecorationSet {
  const items: { pos: number; deco: Decoration }[] = []
  for (const b of bands) {
    if (b.from === b.to) {
      const at = b.from < doc.lines ? doc.line(b.from + 1).from : doc.length
      const side = b.from < doc.lines ? -1 : 1
      items.push({ pos: at, deco: Decoration.widget({ widget: new MarkerLine(b.className, b.label, b.title), block: true, side }) })
      continue
    }
    for (let n = b.from + 1; n <= Math.min(b.to, doc.lines); n++) items.push({ pos: doc.line(n).from, deco: Decoration.line({ class: b.className }) })
  }
  items.sort((x, y) => x.pos - y.pos || x.deco.startSide - y.deco.startSide)
  const builder = new RangeSetBuilder<Decoration>()
  for (const { pos, deco } of items) builder.add(pos, pos, deco)
  return builder.finish()
}

const bandsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes)
    for (const e of tr.effects) if (e.is(setBands)) next = bandDecorations(tr.state.doc, e.value)
    return next
  },
  provide: (f) => EditorView.decorations.from(f)
})

// ------------------------------------------------------------------------------------------------------- the theme

/** Karen's look, through its CSS variables, so every theme (Nord, HUD, Christmas, …) applies without more code. */
const karenTheme = EditorView.theme({
  '&': { height: '100%', fontSize: '12px', color: 'var(--text)', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '20px', padding: '4px 0 24px' },
  '.cm-content': { caretColor: 'var(--accent)', padding: 0 },
  '.cm-line': { padding: '0 24px 0 6px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent) !important'
  },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--text-disabled)' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 4px', minWidth: '3ch' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text)' },
  '.cm-fx-marks .cm-gutterElement': { display: 'flex', alignItems: 'stretch', padding: 0 },
  '.cm-fx-marks .fx-mark': { margin: 0, width: '3px' },
  '.cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)', outline: 'none' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--warning) 30%, transparent)' },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--accent) 40%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--bg-panel)', color: 'var(--text)' },
  '.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-panel.cm-search': { padding: '6px 28px 6px 8px', fontFamily: 'var(--font-ui)', fontSize: '12px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': { fontSize: '12px', margin: '0 6px 0 0' },
  '.cm-panel.cm-search label': { fontSize: '12px', marginRight: '8px' },
  '.cm-textfield': { backgroundColor: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', color: 'var(--text)' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--bg-hover)', border: '1px solid var(--border)', borderRadius: 'var(--radius)', color: 'var(--text)' },
  '.cm-tooltip': { backgroundColor: 'var(--bg-panel)', border: '1px solid var(--border)', color: 'var(--text)' }
})

// ------------------------------------------------------------------------------------------------------ the editor

/** Marks transactions that replace the text from outside (the `value` prop, `setText`): they are not edits. */
const external = Annotation.define<boolean>()

export default function CodeEditor(props: CodeEditorProps) {
  const { path, value, readOnly = false, wrap = false, marks, bands, autoFocus, ariaLabel, className, style, handleRef } = props
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const slots = useRef({ highlight: new Compartment(), wrap: new Compartment(), readOnly: new Compartment() }).current
  // callbacks and keys change on every render of the parent: the editor reads the latest through this ref
  const latest = useRef(props)
  latest.current = props
  const baseline = useRef<{ doc: Text | null; dirty: boolean }>({ doc: null, dirty: false })
  const theme = useThemeKind()
  const syntax = useSyntaxEnabled()

  const reportDirty = (doc: Text) => {
    const b = baseline.current
    if (!b.doc || !latest.current.onDirty) return
    const dirty = !doc.eq(b.doc)
    if (dirty !== b.dirty) latest.current.onDirty((b.dirty = dirty))
  }
  const setBaseline = (text: string) => {
    baseline.current.doc = Text.of(text.split(/\r\n?|\n/))
    if (viewRef.current) reportDirty(viewRef.current.state.doc)
  }

  useEffect(() => {
    const keys = keymap.of(
      (latest.current.keys ?? []).map((k, i) => ({
        key: k.key,
        preventDefault: true,
        run: () => {
          latest.current.keys?.[i]?.run()
          return true
        }
      }))
    )
    const extensions: Extension[] = [
      marksGutter,
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      indentUnit.of(guessIndent(value)),
      EditorState.tabSize.of(4),
      keys,
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      bandsField,
      slots.highlight.of(syntax ? shikiHighlight(path, theme) : []),
      slots.wrap.of(wrap ? EditorView.lineWrapping : []),
      slots.readOnly.of(EditorState.readOnly.of(readOnly)),
      karenTheme,
      EditorView.contentAttributes.of({ 'aria-label': ariaLabel, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return
        reportDirty(u.state.doc)
        if (u.transactions.some((tr) => tr.annotation(external))) return
        latest.current.onChange?.(u.state.doc.toString())
      })
    ]
    const view = new EditorView({ parent: host.current!, state: EditorState.create({ doc: value, extensions }) })
    viewRef.current = view
    baseline.current.doc = view.state.doc
    if (autoFocus) view.focus()
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // created once; the effects below follow the props that change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const replace = (text: string) => {
    const view = viewRef.current
    if (!view || view.state.doc.toString() === text) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, annotations: [external.of(true), Transaction.addToHistory.of(false)] })
  }

  useImperativeHandle(
    handleRef,
    (): CodeEditorHandle => ({
      text: () => viewRef.current?.state.doc.toString() ?? '',
      setText: replace,
      load(text) {
        baseline.current.doc = Text.of(text.split(/\r\n?|\n/))
        replace(text)
        if (viewRef.current) reportDirty(viewRef.current.state.doc)
      },
      setBaseline,
      scrollToLine(line) {
        const view = viewRef.current
        if (!view) return
        const n = Math.min(Math.max(1, line), view.state.doc.lines)
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(n).from, { y: 'center' }) })
      },
      focus: () => viewRef.current?.focus()
    }),
    // the handle only reaches the editor through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  useEffect(() => replace(value), [value])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: slots.highlight.reconfigure(syntax ? shikiHighlight(path, theme) : []) })
  }, [path, theme, syntax, slots])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: slots.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) })
  }, [wrap, slots])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: slots.readOnly.reconfigure(EditorState.readOnly.of(readOnly)) })
  }, [readOnly, slots])

  useEffect(() => {
    if (marks) viewRef.current?.dispatch({ effects: setMarks.of(marks) })
  }, [marks])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setBands.of(bands ?? []) })
  }, [bands])

  return <div ref={host} className={`code-editor ${className ?? ''}`} style={style} />
}

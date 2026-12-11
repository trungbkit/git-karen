import { useEffect, useMemo, useRef, type MouseEvent } from 'react'
import { imageMime } from '../components/ImageDiff'
import { tokenizeAs } from '../highlight/highlighter'
import { languageForFence } from '../highlight/languages'
import { useSyntaxEnabled, useThemeKind } from '../highlight/useHighlight'
import type { Token } from '../highlight/tokens'
import { HEADING_ID_PREFIX, renderMarkdown, resolveRepoPath } from '../util/markdown'
import { scrollBehavior } from './appearance'

/** The repository file a Markdown document was read from, for loading the images it references. */
export interface MarkdownBase {
  repo: string
  /** Revision as window.git.imageBlob takes it: null = working copy, '' = index */
  rev: string | null
  path: string
}

function tokenSpan(t: Token): HTMLSpanElement {
  const span = document.createElement('span')
  span.textContent = t.content
  if (t.color) span.style.color = t.color
  if (t.fontStyle) {
    if (t.fontStyle & 1) span.style.fontStyle = 'italic'
    if (t.fontStyle & 2) span.style.fontWeight = '600'
    if (t.fontStyle & 4) span.style.textDecoration = 'underline'
  }
  return span
}

/**
 * GitHub-flavored Markdown, sanitized. Links open in the browser (anchors scroll in place); with `base`, images
 * with a relative path are loaded from the repository; code blocks are highlighted like the diff view.
 */
export function Markdown({ source, className, base, breaks }: { source: string; className?: string; base?: MarkdownBase; breaks?: boolean }) {
  const html = useMemo(() => renderMarkdown(source, { breaks }), [source, breaks])
  const ref = useRef<HTMLDivElement>(null)
  const syntax = useSyntaxEnabled()
  const theme = useThemeKind()

  // relative images: read from git, since the webview cannot reach the repository
  useEffect(() => {
    const root = ref.current
    if (!root || !base) return
    let cancelled = false
    for (const img of root.querySelectorAll<HTMLImageElement>('img[data-local-src]')) {
      const path = resolveRepoPath(base.path, img.dataset.localSrc ?? '')
      const mime = path ? imageMime(path) : undefined
      if (!path || !mime) continue
      window.git.imageBlob(base.repo, base.rev, path).then(
        (blob) => {
          if (!cancelled && blob) img.src = `data:${mime};base64,${blob.base64}`
        },
        () => undefined
      )
    }
    return () => {
      cancelled = true
    }
    // base is compared by value: callers may build a new object on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, base?.repo, base?.rev, base?.path])

  // code blocks with a known language
  useEffect(() => {
    const root = ref.current
    if (!root) return
    let cancelled = false
    for (const code of root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
      if (!syntax) {
        if (code.dataset.highlighted) {
          const plain = code.textContent
          code.textContent = plain
          delete code.dataset.highlighted
        }
        continue
      }
      const lang = languageForFence(/language-(\S+)/.exec(code.className)?.[1] ?? '')
      if (!lang) continue
      const text = code.textContent ?? ''
      void tokenizeAs(lang, text.replace(/\n$/, ''), theme).then((lines) => {
        if (cancelled || !lines) return
        const frag = document.createDocumentFragment()
        lines.forEach((line, i) => {
          if (i) frag.append('\n')
          for (const t of line) frag.append(tokenSpan(t))
        })
        code.replaceChildren(frag)
        code.dataset.highlighted = '1'
      })
    }
    return () => {
      cancelled = true
    }
  }, [html, syntax, theme])

  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a')
    const root = ref.current
    if (!a || !root?.contains(a)) return
    // never let the webview navigate away from the app
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (href.startsWith('#')) {
      let id = href.slice(1)
      try {
        id = decodeURIComponent(id)
      } catch {
        // keep it as written
      }
      const target = root.querySelector(`[id="${CSS.escape(HEADING_ID_PREFIX + id)}"]`) ?? root.querySelector(`[id="${CSS.escape(id)}"]`)
      target?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
    } else if (/^(https?|mailto):/i.test(href)) {
      void window.app.openExternal(href).catch(() => undefined)
    }
  }

  return <div ref={ref} className={`md ${className ?? ''}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}

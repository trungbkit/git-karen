// Markdown → sanitized HTML, used for README previews, pull request text and AI write-ups.
// marked renders GitHub-flavored Markdown; DOMPurify strips scripts, event handlers and javascript: URLs.
import DOMPurify from 'dompurify'
import { Marked, type Tokens } from 'marked'

/** Prefix GitHub uses for heading ids, so they cannot clobber document properties (DOMPurify drops those). */
export const HEADING_ID_PREFIX = 'user-content-'

/** GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }
const decodeEntities = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ENTITIES[e])

let seenSlugs = new Map<string, number>()

const marked = new Marked({
  gfm: true,
  renderer: {
    heading({ tokens, depth }: Tokens.Heading) {
      const plain = this.parser.parseInline(tokens, this.parser.textRenderer)
      const base = slugify(decodeEntities(plain.replace(/<[^>]*>/g, '')))
      const n = seenSlugs.get(base) ?? 0
      seenSlugs.set(base, n + 1)
      const id = HEADING_ID_PREFIX + (n ? `${base}-${n}` : base)
      return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`
    }
  }
})

/** True for a URL with a scheme (https:, data:, mailto:) or protocol-relative (//host). */
export const isAbsoluteUrl = (url: string) => /^([a-z][a-z\d+.-]*:|\/\/)/i.test(url)

let purify: ReturnType<typeof DOMPurify> | null = null
function getPurify() {
  if (purify) return purify
  purify = DOMPurify(window)
  // Relative images are files in the repository: keep the path aside so the webview never requests it,
  // and let the Markdown component load it from git.
  purify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName !== 'IMG') return
    const src = node.getAttribute('src')
    if (src && !isAbsoluteUrl(src)) {
      node.setAttribute('data-local-src', src)
      node.removeAttribute('src')
    }
  })
  return purify
}

/** Renders Markdown to sanitized HTML. `breaks` turns single newlines into line breaks (as in GitHub comments). */
export function renderMarkdown(source: string, opts: { breaks?: boolean } = {}): string {
  seenSlugs = new Map()
  const html = marked.parse(source, { async: false, breaks: !!opts.breaks }) as string
  return getPurify().sanitize(html)
}

/**
 * Resolves a link or image reference in the Markdown file at `filePath` to a path from the repository root.
 * A leading `/` starts at the root. Returns null for references that leave the repository.
 */
export function resolveRepoPath(filePath: string, ref: string): string | null {
  let target = ref.replace(/[?#].*$/, '')
  try {
    target = decodeURIComponent(target)
  } catch {
    // keep it as written
  }
  if (!target) return null
  const parts = target.startsWith('/') ? [] : filePath.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.length ? parts.join('/') : null
}

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderMarkdown, resolveRepoPath, slugify } from './markdown'

const dom = (md: string, opts?: { breaks?: boolean }) => {
  const div = document.createElement('div')
  div.innerHTML = renderMarkdown(md, opts)
  return div
}

describe('renderMarkdown', () => {
  it('renders GitHub-flavored tables and task lists', () => {
    const d = dom('| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo')
    expect(d.querySelectorAll('table td')).toHaveLength(2)
    const boxes = d.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
    expect(boxes).toHaveLength(2)
    expect(boxes[0].checked).toBe(true)
    expect(boxes[1].checked).toBe(false)
  })

  it('keeps inline formatting, code blocks and links', () => {
    const d = dom('**b** *i* `c` [x](https://example.com)\n\n```ts\nconst a = 1\n```')
    expect(d.querySelector('strong')?.textContent).toBe('b')
    expect(d.querySelector('em')?.textContent).toBe('i')
    expect(d.querySelector('a')?.getAttribute('href')).toBe('https://example.com')
    expect(d.querySelector('pre > code.language-ts')?.textContent).toBe('const a = 1\n')
  })

  it('strips scripts, event handlers and javascript: links', () => {
    const d = dom('<script>alert(1)</script>\n\n<img src="https://x/a.png" onerror="alert(1)">\n\n[x](javascript:alert(1))')
    expect(d.querySelector('script')).toBeNull()
    expect(d.querySelector('img')?.getAttribute('onerror')).toBeNull()
    expect(d.querySelector('a')?.getAttribute('href') ?? '').not.toMatch(/javascript/i)
  })

  it('sets relative images aside for loading from the repository', () => {
    const d = dom('![a](docs/a.png) ![b](https://example.com/b.png) <img src="./c.svg" width="20">')
    const [a, b, c] = d.querySelectorAll('img')
    expect(a.getAttribute('src')).toBeNull()
    expect(a.getAttribute('data-local-src')).toBe('docs/a.png')
    expect(b.getAttribute('src')).toBe('https://example.com/b.png')
    expect(b.hasAttribute('data-local-src')).toBe(false)
    expect(c.getAttribute('data-local-src')).toBe('./c.svg')
    expect(c.getAttribute('width')).toBe('20')
  })

  it('gives headings GitHub-style ids, numbering repeats', () => {
    const d = dom('# Getting Started!\n\n## A & B\n\n## Usage\n\n## Usage')
    expect([...d.querySelectorAll('h1, h2')].map((h) => h.id)).toEqual([
      'user-content-getting-started',
      'user-content-a--b',
      'user-content-usage',
      'user-content-usage-1'
    ])
  })

  it('turns single newlines into line breaks only when asked', () => {
    expect(dom('a\nb').querySelector('br')).toBeNull()
    expect(dom('a\nb', { breaks: true }).querySelector('br')).not.toBeNull()
  })
})

describe('slugify', () => {
  it('keeps letters, digits, hyphens and underscores', () => {
    expect(slugify('Hello, World_2 - ok')).toBe('hello-world_2---ok')
    expect(slugify('Tiếng Việt')).toBe('tiếng-việt')
  })
})

describe('resolveRepoPath', () => {
  it('resolves against the file directory', () => {
    expect(resolveRepoPath('docs/guide/README.md', './a.png')).toBe('docs/guide/a.png')
    expect(resolveRepoPath('docs/guide/README.md', '../img/a.png')).toBe('docs/img/a.png')
    expect(resolveRepoPath('README.md', 'img/a%20b.png?raw=true')).toBe('img/a b.png')
  })

  it('treats a leading slash as the repository root', () => {
    expect(resolveRepoPath('docs/README.md', '/assets/logo.svg')).toBe('assets/logo.svg')
  })

  it('refuses paths that leave the repository', () => {
    expect(resolveRepoPath('README.md', '../outside.png')).toBeNull()
    expect(resolveRepoPath('docs/README.md', '../../x.png')).toBeNull()
  })
})

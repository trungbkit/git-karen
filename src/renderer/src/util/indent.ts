/** The indentation the file already uses: a tab, or the smallest run of leading spaces (2 when there is none). */
export function guessIndent(text: string): string {
  let tabs = 0
  let spaces = 0
  let smallest = Infinity
  for (const line of text.split('\n', 2000)) {
    if (line.startsWith('\t')) tabs++
    else {
      const m = /^( +)\S/.exec(line)
      if (m) {
        spaces++
        smallest = Math.min(smallest, m[1].length)
      }
    }
  }
  if (tabs > spaces) return '\t'
  return ' '.repeat(smallest >= 2 && smallest <= 8 ? smallest : 2)
}

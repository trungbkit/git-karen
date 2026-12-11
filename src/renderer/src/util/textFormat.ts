// How a text file is laid out on disk (line endings, byte order mark), so the editor, which works on "\n"-joined
// lines without a BOM, saves it back the way it was.

export interface TextFormat {
  eol: '\n' | '\r\n'
  bom: boolean
}

const BOM = '﻿'

/** The file's format: CRLF when most of its line breaks are CRLF (a mixed file takes the majority). */
export function textFormat(text: string): TextFormat {
  let crlf = 0
  let lf = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++
    else lf++
  }
  return { eol: crlf > lf ? '\r\n' : '\n', bom: text.startsWith(BOM) }
}

/** The text as the editor shows it: "\n" line breaks and no BOM. */
export function forEditing(text: string): string {
  return (text.startsWith(BOM) ? text.slice(1) : text).replace(/\r\n?/g, '\n')
}

/** The editor's text ("\n" line breaks) as the file is written, in its original format. */
export function forDisk(text: string, format: TextFormat): string {
  const body = format.eol === '\n' ? text : text.replace(/\n/g, format.eol)
  return format.bom ? BOM + body : body
}

import { describe, expect, it } from 'vitest'
import { forDisk, forEditing, textFormat } from './textFormat'

describe('text format', () => {
  it('round-trips LF, CRLF, a BOM and the final newline', () => {
    for (const text of ['a\nb\n', 'a\r\nb\r\n', 'a\r\nb', '﻿a\r\nb\r\n', '﻿x', '', 'no newline']) {
      expect(forDisk(forEditing(text), textFormat(text))).toBe(text)
    }
  })

  it('shows the editor "\\n" line breaks and no BOM', () => {
    expect(forEditing('﻿a\r\nb\rc\n')).toBe('a\nb\nc\n')
  })

  it('takes the majority line ending of a mixed file', () => {
    expect(textFormat('a\r\nb\r\nc\n').eol).toBe('\r\n')
    expect(textFormat('a\nb\nc\r\n').eol).toBe('\n')
    expect(textFormat('one line').eol).toBe('\n')
  })

  it('writes new lines typed into a CRLF file as CRLF', () => {
    const fmt = textFormat('a\r\nb\r\n')
    expect(forDisk('a\nnew\nb\n', fmt)).toBe('a\r\nnew\r\nb\r\n')
  })
})

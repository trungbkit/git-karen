import { describe, expect, it } from 'vitest'
import { Text } from '@codemirror/state'
import { buildDecorations } from './cmShiki'

const spans = (doc: Text, tokens: Parameters<typeof buildDecorations>[1], ranges = [{ from: 0, to: doc.length }]) => {
  const out: [number, number, string][] = []
  const iter = buildDecorations(doc, tokens, ranges).iter()
  for (; iter.value; iter.next()) out.push([iter.from, iter.to, String(iter.value.spec.attributes?.style)])
  return out
}

describe('buildDecorations', () => {
  const doc = Text.of(['let a', 'b'])
  const tokens = [
    [{ content: 'let', color: '#f00' }, { content: ' ' }, { content: 'a', color: '#0f0', fontStyle: 1 }],
    [{ content: 'b', color: '#00f' }]
  ]

  it('marks each coloured token at its place in the document', () => {
    expect(spans(doc, tokens)).toEqual([
      [0, 3, 'color:#f00;'],
      [4, 5, 'color:#0f0;font-style:italic;'],
      [6, 7, 'color:#00f;']
    ])
  })

  it('only decorates the lines in view', () => {
    expect(spans(doc, tokens, [{ from: 6, to: 7 }])).toEqual([[6, 7, 'color:#00f;']])
  })

  it('never runs past the end of a line whose tokens are longer than the text', () => {
    expect(spans(Text.of(['le']), [[{ content: 'let', color: '#f00' }]])).toEqual([[0, 2, 'color:#f00;']])
  })
})

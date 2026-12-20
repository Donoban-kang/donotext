import { describe, expect, it } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import { computeMatches, findMatches } from '../../src/renderer/editor/findReplace'

describe('findMatches', () => {
  it('finds case-insensitively by default option', () => {
    expect(findMatches('Aa aA', 'a', { caseSensitive: false })).toHaveLength(4)
  })
  it('respects caseSensitive', () => {
    expect(findMatches('Aa aA', 'a', { caseSensitive: true })).toHaveLength(2)
  })
  it('returns ranges with from/to offsets', () => {
    expect(findMatches('xx ab ab', 'ab', { caseSensitive: true })).toEqual([
      { from: 3, to: 5 },
      { from: 6, to: 8 }
    ])
  })
  it('returns nothing for an empty query', () => {
    expect(findMatches('abc', '', { caseSensitive: false })).toEqual([])
  })
  it('matches Korean text', () => {
    expect(findMatches('안녕 안녕', '안녕', { caseSensitive: false })).toHaveLength(2)
  })
  it('treats regex metacharacters literally', () => {
    expect(findMatches('a.b a*b axb', 'a.b', { caseSensitive: true })).toHaveLength(1)
    expect(findMatches('(x) [y] $z', '(x)', { caseSensitive: true })).toHaveLength(1)
    expect(findMatches('1+1=2', '1+1', { caseSensitive: true })).toHaveLength(1)
  })
  it('does not return overlapping matches', () => {
    expect(findMatches('aaa', 'aa', { caseSensitive: true })).toEqual([{ from: 0, to: 2 }])
  })
})

describe('computeMatches across formatting', () => {
  const schema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      paragraph: { group: 'block', content: 'inline*' },
      text: { group: 'inline' },
      br: { group: 'inline', inline: true }
    },
    marks: { bold: {} }
  })
  const bold = schema.marks.bold!.create()
  const doc = (...kids: Array<ReturnType<typeof schema.text> | ReturnType<typeof schema.node>>) =>
    schema.node('doc', null, [schema.node('paragraph', null, kids)])

  it('finds a word split by a bold change', () => {
    const d = doc(schema.text('안녕'), schema.text('하세', [bold]), schema.text('요 세상'))
    expect(computeMatches(d, '안녕하세요', false)).toEqual([{ from: 1, to: 6 }])
  })

  it('does not match across a line break or separate paragraphs', () => {
    const d = doc(schema.text('ab'), schema.node('br'), schema.text('cd'))
    expect(computeMatches(d, 'abcd', false)).toEqual([])
    const two = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('ab')]),
      schema.node('paragraph', null, [schema.text('cd')])
    ])
    expect(computeMatches(two, 'abcd', false)).toEqual([])
  })

  it('keeps positions right after an inline node', () => {
    const d = doc(schema.text('x'), schema.node('br'), schema.text('target'))
    expect(computeMatches(d, 'target', false)).toEqual([{ from: 3, to: 9 }])
  })
})
